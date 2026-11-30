import { NextRequest, NextResponse } from "next/server";
import { handleApiError } from "@/server/core/http";
import { requirePermission } from "@/server/security/auth";
import {
  mailApiProvider,
  mailDeliveryConfigured,
  smtpConfigured,
  smtpHostLooksPlaceholder,
  smtpTransportCandidates,
  verifyMailTransport
} from "@/server/services/mail.service";

export const dynamic = "force-dynamic";

/**
 * Admin-only SMTP diagnostic. Returns codes and presence flags only — never
 * the SMTP host, user, password, raw error text, or recipient addresses.
 */
export async function GET(req: NextRequest) {
  try {
    requirePermission(req, "settings.manage");

    const common = {
      smtp_configured: smtpConfigured(),
      api_provider: mailApiProvider(),
      delivery_configured: mailDeliveryConfigured(),
      host_looks_placeholder: smtpHostLooksPlaceholder()
    };

    if (!smtpConfigured()) {
      return NextResponse.json({
        ...common,
        ok: false,
        attempted: 0,
        failure: { code: "smtp_not_configured", message: "SMTP is not configured on the server" }
      });
    }

    const result = await verifyMailTransport();
    return NextResponse.json({
      ...common,
      ok: result.ok,
      attempted: result.attempted,
      candidates: smtpTransportCandidates().length,
      failure: result.failure ?? null
    });
  } catch (err) {
    return handleApiError(err);
  }
}
