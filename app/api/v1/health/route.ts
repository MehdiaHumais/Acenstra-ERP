export { GET } from "@/app/health/route";

// Re-exported route handlers do not inherit the source route's segment config.
// Keep runtime presence flags live instead of freezing them at build time.
export const dynamic = "force-dynamic";
