import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascentra-mail-diag-"));
process.env.SQLITE_DB_PATH = path.join(tmpDir, "test-mail-diag.sqlite");
process.env.SEED_DEMO_DATA = "true";

// A deliberately unreachable local SMTP server. Nothing leaves this machine.
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "1";
process.env.SMTP_USER = "probe-user@example.local";
process.env.SMTP_PASS = "probe-secret-must-never-leak";
process.env.SMTP_SECURE = "starttls";
process.env.SMTP_FROM_EMAIL = "probe-from@example.local";

import { NextRequest } from "next/server";
import { GET as getHealth } from "@/app/health/route";
import * as publicHealthRoute from "@/app/api/v1/health/route";
import { GET as getMailDiagnostics } from "@/app/api/v1/admin/mail/diagnostics/route";
import {
  classifyMailError,
  mailApiProvider,
  sendMail,
  smtpHostLooksPlaceholder,
  smtpTransportCandidates
} from "@/server/services/mail.service";
import { getDb } from "@/server/db/connection";
import { signAccessToken } from "@/server/security/crypto";
import { createInvitation } from "@/server/services/user-onboarding.service";
import { ensureRbacConfig, type AuthenticatedUser } from "@/server/security/auth";

const admin: AuthenticatedUser = {
  id: "USR-MAIL-DIAG-ADMIN",
  email: "mail-diag-admin@example.local",
  name: "Mail Diagnostics Admin",
  role: "super_admin",
};

after(() => {
  // SQLite keeps the file handle open on Windows; best-effort cleanup only.
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Ignore — the OS removes temp directories eventually.
  }
});

describe("SMTP failure diagnostics", () => {
  it("classifies common SMTP failures into actionable hints", () => {
    assert.equal(classifyMailError("535 Invalid login: username and password").code, "smtp_auth_failed");
    assert.equal(classifyMailError("connect ECONNREFUSED 10.0.0.5:587").code, "smtp_unreachable");
    assert.equal(classifyMailError("self signed certificate").code, "smtp_tls_error");
    assert.equal(classifyMailError("wrong version number").code, "smtp_tls_error");
    assert.equal(classifyMailError("550 mailbox unavailable").code, "smtp_recipient_rejected");
    assert.equal(classifyMailError("").code, "smtp_unknown_error");
  });

  it("derives implicit TLS from port 465 and safely falls back to STARTTLS on 587", () => {
    const originalPort = process.env.SMTP_PORT;
    const originalSecure = process.env.SMTP_SECURE;
    try {
      process.env.SMTP_PORT = "465";
      delete process.env.SMTP_SECURE;
      const on465 = smtpTransportCandidates();
      assert.equal(on465[0]?.port, 465);
      assert.equal(on465[0]?.secure, true);
      assert.equal(on465[0]?.requireTLS, false);
      assert.ok(on465.some((c) => c.port === 587 && c.secure === false && c.requireTLS === true));

      // A mistaken starttls override on 465 is corrected rather than sent broken.
      process.env.SMTP_SECURE = "starttls";
      assert.equal(smtpTransportCandidates()[0]?.secure, true);

      process.env.SMTP_PORT = "587";
      process.env.SMTP_SECURE = "auto";
      const on587 = smtpTransportCandidates();
      assert.equal(on587[0]?.port, 587);
      assert.equal(on587[0]?.secure, false);
      assert.equal(on587[0]?.requireTLS, true);
      assert.ok(on587.some((c) => c.port === 465 && c.secure === true && c.requireTLS === false));
    } finally {
      if (originalPort === undefined) delete process.env.SMTP_PORT;
      else process.env.SMTP_PORT = originalPort;
      if (originalSecure === undefined) delete process.env.SMTP_SECURE;
      else process.env.SMTP_SECURE = originalSecure;
    }
  });

  it("never echoes raw SMTP text, hosts, usernames or passwords to clients", () => {
    const raw = "535 Invalid login for probe-user@example.local on secret-host.internal using probe-secret-must-never-leak";
    const failure = classifyMailError(raw);
    const serialized = JSON.stringify(failure);
    for (const secret of [
      "probe-user@example.local",
      "secret-host.internal",
      "probe-secret-must-never-leak",
      "535 Invalid login for",
    ]) {
      assert.equal(serialized.includes(secret), false, `leaked: ${secret}`);
    }
  });

  it("exposes only a presence flag for SMTP in the public health response", async () => {
    // The public /api/v1/health alias must stay dynamic or flags freeze at build time.
    assert.equal((publicHealthRoute as { dynamic?: string }).dynamic, "force-dynamic");
    const res = await getHealth();
    const body = (await res.json()) as { email?: { smtp_configured?: boolean } };
    assert.equal(res.status, 200);
    assert.equal(body.email?.smtp_configured, true);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("probe-user@example.local"), false);
    assert.equal(serialized.includes("probe-secret-must-never-leak"), false);
  });

  it("returns a sanitized failure reason from createInvitation when SMTP is down", async () => {
    ensureRbacConfig();
    const result = await createInvitation(admin, {
      name: "Diagnostics Invitee",
      email: `mail-diag-${Date.now()}@example.local`,
      roles: ["picker"],
      warehouse: "Milan Cold Hub",
    });

    assert.equal(result.email_delivery, "send_failed");
    assert.ok(result.email_error);
    assert.equal(result.email_error?.code, "smtp_unreachable");
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("probe-secret-must-never-leak"), false);
    assert.equal(serialized.includes("probe-user@example.local"), false);
  });

  it("normalizes smtp:// and host:port values before choosing a transport", () => {
    const originalHost = process.env.SMTP_HOST;
    const originalPort = process.env.SMTP_PORT;
    try {
      process.env.SMTP_HOST = "smtp://smtp.example.local:465/";
      delete process.env.SMTP_PORT;
      const candidates = smtpTransportCandidates();
      assert.equal(candidates[0]?.port, 465);
      assert.equal(candidates[0]?.secure, true);
      assert.equal(smtpHostLooksPlaceholder(), true);
    } finally {
      if (originalHost === undefined) delete process.env.SMTP_HOST;
      else process.env.SMTP_HOST = originalHost;
      if (originalPort === undefined) delete process.env.SMTP_PORT;
      else process.env.SMTP_PORT = originalPort;
    }
  });

  it("keeps admin mail diagnostics sanitized and permission-gated", async () => {
    const url = "http://localhost/api/v1/admin/mail/diagnostics";
    const unauth = await getMailDiagnostics(new NextRequest(url));
    assert.equal(unauth.status, 401);

    ensureRbacConfig();
    const row = getDb()
      .prepare("SELECT id, email, role FROM users WHERE role = 'super_admin' LIMIT 1")
      .get() as { id: string; email: string; role: string };
    assert.ok(row, "expected a seeded super_admin for the diagnostic route test");
    const token = await signAccessToken({ sub: row.id, role: row.role, email: row.email });
    const res = await getMailDiagnostics(
      new NextRequest(url, { headers: { Authorization: `Bearer ${token}` } })
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      smtp_configured?: boolean;
      api_provider?: string | null;
      host_looks_placeholder?: boolean;
      ok?: boolean;
      attempted?: number;
    };
    assert.equal(body.smtp_configured, true);
    assert.equal(body.api_provider, null);
    assert.equal(body.host_looks_placeholder, true);
    assert.equal(body.ok, false);
    assert.ok((body.attempted ?? 0) >= 1);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("probe-user@example.local"), false);
    assert.equal(serialized.includes("probe-secret-must-never-leak"), false);
    assert.equal(serialized.includes("127.0.0.1"), false);
  });

  it("delivers through an HTTP mail API when SMTP egress is blocked", async () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.RESEND_API_KEY;
    const calls: Array<{ url: string; auth: string }> = [];
    (globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), auth: headers.get("authorization") ?? "" });
      return new Response(null, { status: 200 });
    };
    process.env.RESEND_API_KEY = "probe-api-key-must-never-leak";
    try {
      assert.equal(mailApiProvider(), "resend");
      const result = await sendMail({
        to: "invitee@example.local",
        subject: "Invitation",
        text: "Use your invitation link",
      });
      assert.equal(result.sent, true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.url, "https://api.resend.com/emails");
      assert.ok(calls[0]?.auth.includes("probe-api-key-must-never-leak"));
      assert.equal(JSON.stringify(result).includes("probe-api-key-must-never-leak"), false);
    } finally {
      (globalThis as any).fetch = originalFetch;
      if (originalKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = originalKey;
    }
  });

  it("classifies HTTP mail API auth failures without leaking the key", async () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.SENDGRID_API_KEY;
    (globalThis as any).fetch = async () => new Response(null, { status: 401 });
    process.env.SENDGRID_API_KEY = "probe-api-key-must-never-leak";
    try {
      const result = await sendMail({
        to: "invitee@example.local",
        subject: "Invitation",
        text: "Use your invitation link",
      });
      assert.equal(result.sent, false);
      assert.equal(result.failure?.code, "smtp_auth_failed");
      assert.equal(JSON.stringify(result).includes("probe-api-key-must-never-leak"), false);
    } finally {
      (globalThis as any).fetch = originalFetch;
      if (originalKey === undefined) delete process.env.SENDGRID_API_KEY;
      else process.env.SENDGRID_API_KEY = originalKey;
    }
  });

  it("reports the primary API rejection instead of masking it with SMTP fallback failure", async () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.BREVO_API_KEY;
    (globalThis as any).fetch = async () => new Response(null, { status: 400 });
    process.env.BREVO_API_KEY = "probe-api-key-must-never-leak";
    try {
      const result = await sendMail({
        to: "invitee@example.local",
        subject: "Invitation",
        text: "Use your invitation link",
      });
      assert.equal(result.sent, false);
      assert.equal(result.failure?.code, "smtp_rejected");
      assert.match(result.failure?.message ?? "", /verified sender/);
      assert.equal(JSON.stringify(result).includes("probe-api-key-must-never-leak"), false);
    } finally {
      (globalThis as any).fetch = originalFetch;
      if (originalKey === undefined) delete process.env.BREVO_API_KEY;
      else process.env.BREVO_API_KEY = originalKey;
    }
  });
});
