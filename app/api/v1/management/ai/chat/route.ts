import { NextRequest, NextResponse } from "next/server";
import { authorizeRequest, handleApiError } from "@/server/core/http";
import { askErpAssistant, getLiveErpSnapshot } from "@/server/services/ai-assistant.service";

/**
 * Executive-copilot chat. This reuses the same grounded assistant as the global
 * widget, but sits behind the executive AI permission instead of exposing a
 * second public endpoint.
 */
function requireExecutiveAi(req: NextRequest) {
  return authorizeRequest(req, "ai.recommendations.read");
}

export async function GET(req: NextRequest) {
  try {
    requireExecutiveAi(req);
    const snapshot = getLiveErpSnapshot();
    return NextResponse.json({ stats: snapshot.stats });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    requireExecutiveAi(req);
    const body = await req.json().catch(() => ({}));
    const rawMessages = Array.isArray(body?.messages) ? body.messages : [];

    if (rawMessages.length === 0 && typeof body?.prompt === "string" && body.prompt.trim()) {
      rawMessages.push({ role: "user", content: body.prompt.trim() });
    }

    if (rawMessages.length === 0) {
      return NextResponse.json(
        { error: { code: "INVALID_REQUEST", message: "Missing 'messages' or 'prompt' in request body." } },
        { status: 400 }
      );
    }

    const messages = rawMessages
      .filter((m: any) => m && typeof m.content === "string" && m.content.trim())
      .slice(-10)
      .map((m: any) => ({
        role: (m.role === "assistant" ? "assistant" : "user") as "user" | "assistant",
        content: String(m.content).trim(),
      }));

    if (messages.length === 0) {
      return NextResponse.json(
        { error: { code: "INVALID_REQUEST", message: "No valid chat messages were supplied." } },
        { status: 400 }
      );
    }

    return NextResponse.json(await askErpAssistant(messages, "executive"));
  } catch (err) {
    return handleApiError(err);
  }
}
