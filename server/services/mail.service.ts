/**
 * SMTP mail delivery for Ascentra ERP.
 *
 * PROVIDER: smtp config comes from environment variables only — nothing is hard-coded.
 *   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS,
 *   SMTP_SECURE                    "auto" (default: 465 => implicit TLS, 587 => STARTTLS) |
 *                                  "ssl" (implicit TLS) | "starttls" | "none" (no TLS)
 *   SMTP_FROM_NAME                 e.g. Ascentra Global Ltd
 *   SMTP_FROM_EMAIL                e.g. support@britsyncai.com
 *   SMTP_TLS_BYPASS_INVALID_CERT   "1" to skip certificate verification (last-resort accommodation for
 *                                  an internal host with an expired cert; renegotiate by fixing the cert!)
 */
import nodemailer, { type Transporter } from "nodemailer";

const DEFAULT_SMTP_PORT = 587;
const IMPLICIT_TLS_PORT = 465;

export interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
}

type SecureMode = "auto" | "ssl" | "starttls" | "none";

let verifiedTransport: { key: string; transporter: Transporter } | null = null;

export function smtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS);
}

/** Accept a bare hostname, smtp:// URL, or host:port without leaking it in logs. */
function splitSmtpHostPort(rawHost?: string): { host: string; port: number | null } {
  let value = (rawHost ?? "").trim();
  value = value.replace(/^smtps?:\/\//i, "").replace(/[/?#].*$/, "");
  let embeddedPort: number | null = null;

  const ipv6 = value.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (ipv6) {
    value = ipv6[1];
    embeddedPort = ipv6[2] ? Number(ipv6[2]) : null;
  } else {
    const lastColon = value.lastIndexOf(":");
    if (lastColon > 0 && /^\d+$/.test(value.slice(lastColon + 1))) {
      embeddedPort = Number(value.slice(lastColon + 1));
      value = value.slice(0, lastColon);
    }
  }

  return {
    host: value.replace(/\.$/, ""),
    port: embeddedPort && embeddedPort > 0 && embeddedPort <= 65535 ? embeddedPort : null,
  };
}

function parseSmtpPort(raw?: string, embedded?: number | null): number {
  const fromEnv = Number((raw ?? "").trim());
  if (Number.isInteger(fromEnv) && fromEnv > 0 && fromEnv <= 65535) return fromEnv;
  if (embedded && embedded > 0 && embedded <= 65535) return embedded;
  return DEFAULT_SMTP_PORT;
}

/** Presence-only flag: detects a placeholder host without revealing the value. */
export function smtpHostLooksPlaceholder(): boolean {
  const { host } = splitSmtpHostPort(process.env.SMTP_HOST);
  return (
    !host ||
    /example\.(com|net|org|local|test)|localhost|127\.0\.0\.1|0\.0\.0\.0|smtp-host|your[-_]?smtp|changeme|placeholder|replace[-_]?me/i.test(
      host
    )
  );
}

function parseSecureMode(raw?: string): SecureMode {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value || value === "auto") return "auto";
  if (["ssl", "tls", "true", "1", "implicit", "implicittls"].includes(value)) return "ssl";
  if (["none", "plain", "false", "0", "off", "disabled"].includes(value)) return "none";
  return "starttls";
}

function transportOptions(host: string, port: number, mode: SecureMode): SmtpTransportOptions {
  // Port 465 is implicit TLS by definition. STARTTLS on 465 is a broken
  // combination seen in several deployment setups, so correct it here.
  const secure = port === IMPLICIT_TLS_PORT || mode === "ssl";
  return {
    host,
    port,
    secure,
    requireTLS: !secure && mode !== "none",
  };
}

function transportKey(options: SmtpTransportOptions): string {
  // Internal cache key only — never logged or returned to a client.
  return `${options.host}:${options.port}:${options.secure ? "ssl" : options.requireTLS ? "starttls" : "plain"}`;
}

/**
 * Candidate transports in priority order. The configured mode is tried first;
 * the other standard submission mode is used only as a verified fallback.
 * Verification happens before sendMail, so a fallback can never duplicate an
 * invitation that was already accepted by the mail server.
 */
export function smtpTransportCandidates(): SmtpTransportOptions[] {
  if (!smtpConfigured()) return [];
  const endpoint = splitSmtpHostPort(process.env.SMTP_HOST);
  const host = endpoint.host;
  const port = parseSmtpPort(process.env.SMTP_PORT, endpoint.port);
  const mode = parseSecureMode(process.env.SMTP_SECURE);
  const configured = transportOptions(host, port, mode);

  if (mode === "none") return [configured];

  const fallbacks =
    port === IMPLICIT_TLS_PORT
      ? [transportOptions(host, DEFAULT_SMTP_PORT, "starttls")]
      : [
          transportOptions(host, IMPLICIT_TLS_PORT, "ssl"),
          ...(port === DEFAULT_SMTP_PORT ? [] : [transportOptions(host, DEFAULT_SMTP_PORT, "starttls")]),
        ];

  const seen = new Set<string>();
  return [configured, ...fallbacks].filter((candidate) => {
    const key = transportKey(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function createTransport(options: SmtpTransportOptions): Transporter {
  const bypass = process.env.SMTP_TLS_BYPASS_INVALID_CERT === "1";
  return nodemailer.createTransport({
    host: options.host,
    port: options.port,
    secure: options.secure,
    ...(options.requireTLS ? { requireTLS: true } : {}),
    auth: {
      user: process.env.SMTP_USER!.trim(),
      pass: process.env.SMTP_PASS!,
    },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 20000,
    tls: { rejectUnauthorized: !bypass },
  });
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err ?? "");
}

async function findWorkingTransport(): Promise<{
  transporter: Transporter | null;
  failures: MailFailure[];
  attempted: number;
}> {
  const candidates = smtpTransportCandidates();
  if (candidates.length === 0) {
    return { transporter: null, failures: [classifyMailError("SMTP not configured")], attempted: 0 };
  }
  const key = candidates.map(transportKey).join("|");
  if (verifiedTransport?.key === key) {
    return { transporter: verifiedTransport.transporter, failures: [], attempted: 0 };
  }

  const failures: MailFailure[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const transporter = createTransport(candidates[i]);
    try {
      await transporter.verify();
      verifiedTransport = { key, transporter };
      return { transporter, failures, attempted: i + 1 };
    } catch (err) {
      const failure = classifyMailError(errorMessage(err));
      failures.push(failure);
      // Never log the host, user, password or raw provider error here.
      console.warn(`[mail] SMTP transport verification failed (${failure.code}); trying next transport mode.`);
    }
  }
  verifiedTransport = null;
  return { transporter: null, failures, attempted: candidates.length };
}

const FAILURE_PRIORITY = [
  "smtp_auth_failed",
  "smtp_tls_error",
  "smtp_unreachable",
  "smtp_recipient_rejected",
  "smtp_rejected",
  "smtp_not_configured",
  "smtp_unknown_error",
];

function pickFailure(failures: MailFailure[]): MailFailure {
  for (const code of FAILURE_PRIORITY) {
    const match = failures.find((failure) => failure.code === code);
    if (match) return match;
  }
  return failures[0] ?? classifyMailError("");
}

/** Verifies SMTP connectivity/auth without sending a message. Sanitized output only. */
export async function verifyMailTransport(): Promise<{ ok: boolean; failure?: MailFailure; attempted: number }> {
  const { transporter, failures, attempted } = await findWorkingTransport();
  return transporter
    ? { ok: true, attempted }
    : { ok: false, failure: pickFailure(failures), attempted };
}

export type MailApiProvider = "resend" | "sendgrid" | "brevo" | "postmark";

interface MailApiConfig {
  provider: MailApiProvider;
  key: string;
}

/**
 * HTTP API delivery is the reliable path on platforms that block outbound SMTP.
 * Explicit provider keys win; otherwise the SMTP password is reused only for
 * providers where it is the API key (Resend, SendGrid, Postmark).
 */
export function resolveMailApi(): MailApiConfig | null {
  const explicit: Array<[MailApiProvider, string | undefined]> = [
    ["resend", process.env.RESEND_API_KEY],
    ["sendgrid", process.env.SENDGRID_API_KEY],
    ["brevo", process.env.BREVO_API_KEY],
    ["postmark", process.env.POSTMARK_SERVER_TOKEN],
  ];
  for (const [provider, raw] of explicit) {
    const key = (raw ?? "").trim();
    if (key) return { provider, key };
  }

  if (!smtpConfigured()) return null;
  const host = splitSmtpHostPort(process.env.SMTP_HOST).host.toLowerCase();
  const key = process.env.SMTP_PASS!;
  if (host.includes("resend")) return { provider: "resend", key };
  if (host.includes("sendgrid")) return { provider: "sendgrid", key };
  if (host.includes("postmark")) return { provider: "postmark", key };
  return null;
}

export function mailApiProvider(): MailApiProvider | null {
  return resolveMailApi()?.provider ?? null;
}

export function mailDeliveryConfigured(): boolean {
  return smtpConfigured() || resolveMailApi() !== null;
}

function mailFrom(): { email: string; name: string } {
  return {
    email: (process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER || "").trim(),
    name: (process.env.SMTP_FROM_NAME || "Ascentra Global Ltd").trim(),
  };
}

async function sendViaHttpApi(api: MailApiConfig, message: MailMessage): Promise<void> {
  const from = mailFrom();
  if (!from.email) throw new Error("MAIL_FROM_MISSING");

  let url: string;
  let headers: Record<string, string>;
  let body: unknown;

  switch (api.provider) {
    case "resend":
      url = "https://api.resend.com/emails";
      headers = { Authorization: `Bearer ${api.key}`, "Content-Type": "application/json" };
      body = { from: `${from.name} <${from.email}>`, to: [message.to], subject: message.subject, text: message.text, ...(message.html ? { html: message.html } : {}) };
      break;
    case "sendgrid":
      url = "https://api.sendgrid.com/v3/mail/send";
      headers = { Authorization: `Bearer ${api.key}`, "Content-Type": "application/json" };
      body = {
        personalizations: [{ to: [{ email: message.to }] }],
        from: { email: from.email, name: from.name },
        subject: message.subject,
        content: [
          { type: "text/plain", value: message.text },
          ...(message.html ? [{ type: "text/html", value: message.html }] : []),
        ],
      };
      break;
    case "brevo":
      url = "https://api.brevo.com/v3/smtp/email";
      headers = { "api-key": api.key, "Content-Type": "application/json" };
      body = {
        sender: { name: from.name, email: from.email },
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        ...(message.html ? { htmlContent: message.html } : {}),
      };
      break;
    case "postmark":
      url = "https://api.postmarkapp.com/email";
      headers = { "X-Postmark-Server-Token": api.key, "Content-Type": "application/json" };
      body = {
        From: `${from.name} <${from.email}>`,
        To: message.to,
        Subject: message.subject,
        TextBody: message.text,
        ...(message.html ? { HtmlBody: message.html } : {}),
        MessageStream: "outbound",
      };
      break;
  }

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`MAIL_API_HTTP_${res.status}`);
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Safe, client-facing explanation of a mail failure. Never contains credentials. */
export interface MailFailure {
  code: string;
  message: string;
}

/**
 * Map a raw SMTP/nodemailer error to a short hint an administrator can act on.
 * The raw message is deliberately NOT returned: it can contain the mail host,
 * username, recipient or provider-specific details that should stay server-side.
 */
export function classifyMailError(raw?: string): MailFailure {
  const text = (raw ?? "").toLowerCase();
  if (!text) {
    return { code: "smtp_unknown_error", message: "the mail provider rejected the message" };
  }
  const rules: Array<[RegExp, string, string]> = [
    [/mail_api_http_401|mail_api_http_403|unauthorized|invalid api key|forbidden|535|534|invalid login|authentication failed|authentication unsuccessful|invalid credentials|bad credentials|username and password|password authentication/, "smtp_auth_failed", "the mail account login was rejected — check the mail API key or SMTP_USER/SMTP_PASS"],
    [/mail_api_http_5[0-9]{2}|fetch failed|aborted|mail_from_missing|mail_api_network/, "smtp_unreachable", "the mail API could not be reached — check network access and SMTP_FROM_EMAIL"],
    [/mail_api_http_4[0-9]{2}|mail_api_rejected/, "smtp_rejected", "the mail provider rejected the message — check the verified sender and recipient"],
    [/certificate|self.signed|self signed|tlsv1|tls|ssl_error|ssl|wrong version number|wrong version|alert handshake failure/, "smtp_tls_error", "the mail server's TLS setup was rejected — check SMTP_SECURE"],
    [/enotfound|eai_again|getaddrinfo|econn|etimedout|timeout|socket hang up|network is unreachable|bad gateway/, "smtp_unreachable", "the mail server could not be reached — check SMTP_HOST/SMTP_PORT and network access"],
    [/55[0134]|mailbox|recipient|user unknown|no such user|invalid address/, "smtp_recipient_rejected", "the recipient address was rejected by the mail provider"],
    [/smtp not configured/, "smtp_not_configured", "SMTP is not configured on the server"],
    [/quota|sender|from address|5[0-9]{2}|4[0-9]{2}/, "smtp_rejected", "the mail provider rejected the message — check the verified sender and recipient"],
  ];
  for (const [pattern, code, message] of rules) {
    if (pattern.test(text)) return { code, message };
  }
  return { code: "smtp_unknown_error", message: "the mail provider rejected the message" };
}

export async function sendMail(message: MailMessage): Promise<{ sent: boolean; error?: string; failure?: MailFailure }> {
  let apiFailure: MailFailure | undefined;
  const api = resolveMailApi();
  if (api) {
    try {
      await sendViaHttpApi(api, message);
      console.log(`[mail] delivered via ${api.provider} API.`);
      return { sent: true };
    } catch (err) {
      apiFailure = classifyMailError(errorMessage(err));
      // Never log the API key or raw provider response here.
      console.warn(`[mail] ${api.provider} API delivery failed (${apiFailure.code}); trying SMTP.`);
    }
  }

  if (!smtpConfigured()) {
    const failure = apiFailure ?? classifyMailError("SMTP not configured");
    console.error(`[mail] no mail transport configured (${failure.code}); message not sent.`);
    return { sent: false, error: failure.message, failure };
  }

  const { transporter, failures } = await findWorkingTransport();
  if (!transporter) {
    // The API is the primary path. If it rejected the message, report that
    // reason rather than masking it with a later SMTP fallback failure.
    const failure = apiFailure ?? pickFailure(failures);
    console.error(`[mail] no usable mail transport (${failure.code}); message not sent.`);
    return { sent: false, error: failure.message, failure };
  }

  const from = `${process.env.SMTP_FROM_NAME ?? "Ascentra Global Ltd"} <${process.env.SMTP_FROM_EMAIL ?? process.env.SMTP_USER}>`;
  try {
    await transporter.sendMail({
      from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      replyTo: process.env.SMTP_FROM_EMAIL ?? process.env.SMTP_USER,
    });
    console.log("[mail] delivered via verified SMTP transport.");
    return { sent: true };
  } catch (err) {
    // A verified transport can still fail during DATA. Do not retry with a
    // different transport here — the message may already have been accepted.
    verifiedTransport = null;
    const failure = classifyMailError(errorMessage(err));
    // Only the sanitized code is logged; raw provider errors can contain secrets.
    console.error(`[mail] SMTP delivery failed (${failure.code}); message not sent.`);
    return { sent: false, error: failure.message, failure };
  }
}

// ---------------------------------------------------------------------------
// Branded invitation email
// ---------------------------------------------------------------------------
export function buildInvitationEmail(input: {
  name: string;
  email: string;
  inviteUrl: string;
  subject?: string;
  intro?: string;
}): MailMessage {
  const { name, email, inviteUrl, subject, intro } = input;
  const pretty = name.trim() || email.split("@")[0];
  const safe = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const text = [
    `Hi ${pretty},`,
    "",
    intro ?? "You have been invited to Ascentra ERP — the AI-powered food distribution platform used by Ascentra Global Ltd (Milan Cold Hub & Bologna Freezer DC).",
    "",
    "Create your account and set your password using this single-use link:",
    inviteUrl,
    "",
    "The link expires in 72 hours and works one time only. After setting your password you will sign in with your email and password.",
    "",
    "If you were not expecting this invitation, you can safely ignore this email.",
    "",
    "— Ascentra ERP Administration",
  ].join("\n");

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#eef3f7;font-family:Arial,Helvetica,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#eef3f7;padding:28px 12px;">
      <tr>
        <td align="center">
          <table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #dbe4ec;">
            <tr>
              <td style="background:#061222;padding:22px 32px;text-align:left;">
                <div style="color:#7cc3c8;font-size:11px;font-weight:800;letter-spacing:3px;">ASCENTRA</div>
                <div style="color:#ffffff;font-size:19px;font-weight:800;margin-top:6px;">You’re invited to Ascentra ERP</div>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 32px;color:#0f2537;font-size:14px;line-height:1.6;">
                <p style="margin:0 0 14px 0;">Hi <strong>${safe(pretty)}</strong>,</p>
                <p style="margin:0 0 14px 0;">${intro ? safe(intro) : "You have been invited to <strong>Ascentra ERP</strong>, the AI-powered food distribution platform used by Ascentra Global Ltd."}</p>
                <p style="margin:0 0 8px 0;">To create your account and set your password, use the button below. This link is <strong>single-use</strong> and expires in <strong>72 hours</strong>.</p>
                <p style="margin:22px 0 20px 0;text-align:center;">
                  <a href="${safe(inviteUrl)}" style="background:#447794;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;border-radius:8px;padding:12px 28px;display:inline-block;">Accept invitation</a>
                </p>
                <p style="margin:0 0 14px 0;font-size:12px;color:#52677a;">If the button doesn’t work, paste this link into your browser:<br><span style="word-break:break-all;">${safe(inviteUrl)}</span></p>
                <p style="margin:0;font-size:12px;color:#52677a;">If you were not expecting this invitation, you can safely ignore this email.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 32px;border-top:1px solid #e4eaef;font-size:11px;color:#7b8fa0;text-align:left;">
                Ascentra ERP — AI-powered food distribution · Milan Cold Hub · Bologna Freezer DC · Ascentra Global Ltd<br>
                Sent by Ascentra ERP Administration. This is a one-time transactional email.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    to: email,
    subject: subject ?? "You’re invited to Ascentra ERP",
    text,
    html,
  };
}

// ---------------------------------------------------------------------------
// Access request approved — account created (includes credentials + sign-in link)
// ---------------------------------------------------------------------------
export function buildAccessApprovedEmail(input: {
  name: string;
  email: string;
  reference: string;
  role: string;
  temporaryPassword: string;
  loginUrl: string;
}): MailMessage {
  const { name, email, reference, role, temporaryPassword, loginUrl } = input;
  const pretty = name.trim() || email.split("@")[0];
  const safe = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const text = [
    `Hi ${pretty},`,
    "",
    `YOUR ACCESS REQUEST WAS APPROVED — reference ${reference}.`,
    `An administrator created your Ascentra ERP account.`,
    "",
    `Sign in:  ${loginUrl}`,
    `Email:    ${email}`,
    `Role:     ${role}`,
    `Temporary password: ${temporaryPassword}`,
    "",
    "For your security, you must set your own password on first sign-in.",
    "",
    "— Ascentra ERP Administration",
  ].join("\n");

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#eef3f7;font-family:Arial,Helvetica,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#eef3f7;padding:28px 12px;">
      <tr>
        <td align="center">
          <table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #dbe4ec;">
            <tr>
              <td style="background:#061222;padding:22px 32px;text-align:left;">
                <div style="color:#7cc3c8;font-size:11px;font-weight:800;letter-spacing:3px;">ASCENTRA</div>
                <div style="color:#ffffff;font-size:19px;font-weight:800;margin-top:6px;">Access request approved</div>
              </td>
            </tr>
            <tr>
              <td style="padding:22px 32px;text-align:center;background:#e8f6ee;border-bottom:2px solid #2f8f5b;">
                <div style="width:54px;height:54px;border-radius:999px;background:#2f8f5b;display:inline-flex;align-items:center;justify-content:center;font-size:28px;color:#ffffff;font-weight:800;">✓</div>
                <div style="margin-top:10px;font-size:15px;font-weight:800;color:#1f6b43;">Your access request was approved</div>
                <div style="margin-top:2px;font-size:11px;color:#3f7d55;">Reference: ${safe(reference)}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 32px;color:#0f2537;font-size:13px;line-height:1.6;">
                <p style="margin:0 0 12px 0;">Hi <strong>${safe(pretty)}</strong>,</p>
                <p style="margin:0 0 14px 0;">An administrator reviewed and approved your request. Your Ascentra ERP account is ready.</p>
                <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #dbe4ec;border-radius:10px;overflow:hidden;margin:0 0 16px 0;">
                  <tr>
                    <td style="background:#f2f6fa;padding:10px 14px;font-size:11px;font-weight:700;color:#52677a;width:30%;">Email</td>
                    <td style="padding:10px 14px;font-size:13px;color:#0f2537;">${safe(email)}</td>
                  </tr>
                  <tr>
                    <td style="background:#f2f6fa;padding:10px 14px;font-size:11px;font-weight:700;color:#52677a;">Role</td>
                    <td style="padding:10px 14px;font-size:13px;color:#0f2537;">${safe(role)}</td>
                  </tr>
                  <tr>
                    <td style="background:#f2f6fa;padding:10px 14px;font-size:11px;font-weight:700;color:#52677a;">Temporary password</td>
                    <td style="padding:10px 14px;font-family:monospace;font-size:13px;color:#0f2537;">${safe(temporaryPassword)}</td>
                  </tr>
                </table>
                <p style="margin:0 0 16px 0;text-align:center;">
                  <a href="${safe(loginUrl)}" style="background:#447794;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;border-radius:8px;padding:12px 30px;display:inline-block;">Sign in to Ascentra ERP</a>
                </p>
                <p style="margin:0;font-size:11px;color:#52677a;">For your security, you will be asked to set your own password on first sign-in. If you did not request this account, contact your administrator.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 32px;border-top:1px solid #e4eaef;font-size:11px;color:#7b8fa0;text-align:left;">
                Ascentra ERP — AI-powered food distribution · Milan Cold Hub · Bologna Freezer DC · Ascentra Global Ltd<br>
                Sent by Ascentra ERP Administration. This is a one-time transactional email.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { to: email, subject: "Your Ascentra ERP access request was approved", text, html };
}

// ---------------------------------------------------------------------------
// Access changed by an administrator — notify the user of what changed
// ---------------------------------------------------------------------------
export interface AccessChangeEntry {
  label: string;
  before: string;
  after: string;
}

export function buildAccessChangedEmail(input: {
  name: string;
  email: string;
  changes: AccessChangeEntry[];
  loginUrl: string;
  changedBy: string;
}): MailMessage {
  const { name, email, changes, loginUrl, changedBy } = input;
  const pretty = name.trim() || email.split("@")[0];
  const safe = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const text = [
    `Hi ${pretty},`,
    "",
    "Your Ascentra ERP access was changed by an administrator.",
    "",
    ...changes.map((c) => `- ${c.label}: ${c.before} -> ${c.after}`),
    "",
    `Sign in: ${loginUrl}`,
    "",
    "If you did not expect this change, contact your administrator immediately.",
    "",
    "— Ascentra ERP Administration",
  ].join("\n");

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#eef3f7;font-family:Arial,Helvetica,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#eef3f7;padding:28px 12px;">
      <tr>
        <td align="center">
          <table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #dbe4ec;">
            <tr>
              <td style="background:#061222;padding:22px 32px;text-align:left;">
                <div style="color:#7cc3c8;font-size:11px;font-weight:800;letter-spacing:3px;">ASCENTRA</div>
                <div style="color:#ffffff;font-size:19px;font-weight:800;margin-top:6px;">Your access was updated</div>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 32px;color:#0f2537;font-size:13px;line-height:1.6;">
                <p style="margin:0 0 12px 0;">Hi <strong>${safe(pretty)}</strong>,</p>
                <p style="margin:0 0 14px 0;">An administrator (${safe(changedBy)}) changed your Ascentra ERP access:</p>
                <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #dbe4ec;border-radius:10px;overflow:hidden;margin:0 0 16px 0;">
                  <tr>
                    <th style="background:#f2f6fa;padding:10px 14px;font-size:11px;font-weight:700;color:#52677a;text-align:left;">What</th>
                    <th style="background:#f2f6fa;padding:10px 14px;font-size:11px;font-weight:700;color:#52677a;text-align:left;">Before</th>
                    <th style="background:#f2f6fa;padding:10px 14px;font-size:11px;font-weight:700;color:#52677a;text-align:left;">After</th>
                  </tr>
                  ${changes
                    .map(
                      (c) => `<tr>
                    <td style="padding:10px 14px;font-size:12px;font-weight:700;color:#0f2537;border-top:1px solid #e4eaef;">${safe(c.label)}</td>
                    <td style="padding:10px 14px;font-size:12px;color:#52677a;border-top:1px solid #e4eaef;">${safe(c.before)}</td>
                    <td style="padding:10px 14px;font-size:12px;color:#0f2537;font-weight:700;border-top:1px solid #e4eaef;">${safe(c.after)}</td>
                  </tr>`
                    )
                    .join("")}
                </table>
                <p style="margin:0 0 16px 0;text-align:center;">
                  <a href="${safe(loginUrl)}" style="background:#447794;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;border-radius:8px;padding:12px 30px;display:inline-block;">Open Ascentra ERP</a>
                </p>
                <p style="margin:0;font-size:11px;color:#52677a;">You have been signed out of existing sessions. If you don't recognize this change, contact your administrator immediately.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 32px;border-top:1px solid #e4eaef;font-size:11px;color:#7b8fa0;text-align:left;">
                Ascentra ERP — AI-powered food distribution · Milan Cold Hub · Bologna Freezer DC · Ascentra Global Ltd<br>
                Sent by Ascentra ERP Administration. This is a one-time transactional email.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { to: email, subject: "Your Ascentra ERP access was updated", text, html };
}
