# Ascentra Food Distribution ERP

**Project report — 30 November 2026**  
**Version:** 1.0.0

## Links

| What | Link |
| --- | --- |
| Repository | <https://github.com/MehdiaHumais/Acenstra-ERP.git> |
| Live app | <https://ascentra-erp.britsyncai.com> |
| Health check | <https://ascentra-erp.britsyncai.com/api/v1/health> |
| Build version | <https://ascentra-erp.britsyncai.com/api/version> |

Never commit `.env` files, API keys, database credentials, or the Supabase host.

## What this project is

Ascentra is a food distribution ERP for Ascentra Global Ltd. It handles the whole operation in one app: orders, warehouse work, stock, traceability, deliveries, finance, stores, and management reporting.

The UI and API live in the same Next.js project. There is no separate backend service to deploy. The old FastAPI prototype in `backend/` is kept only for reference.

## What it does

- Takes customer orders, checks credit, and applies contract prices.
- Receives goods, logs temperatures, runs quality checks, and handles quarantine or rejection.
- Stores stock by lot and uses real shelf-life data for FEFO allocation.
- Tracks lots from supplier to customer, including recalls and mass balance.
- Manages picking, packing, routes, vehicle checks, proof of delivery, and returns.
- Handles invoices, payments, margins, and the Italian SdI/FatturaPA adapter.
- Gives store vendors a restricted view of their own purchases and waste.
- Sends invitations, access-request notices, contact replies, and password resets.
- Provides a grounded AI assistant and a separate Executive Copilot for management.

## How it works

1. A user signs in at `/login`. The app sets HttpOnly session cookies.
2. Middleware checks the session before allowing access to protected pages and APIs.
3. Pages call `/api/v1/*` routes. Those routes pass work to services in `server/services`.
4. Services apply RBAC, run the business rules, and write to the database.
5. The database layer can use SQLite or Supabase/PostgreSQL without changing app code.
6. Mail goes through SMTP or an HTTP provider, with Resend as the current local provider.
7. AI answers are grounded in ERP data and never run consequential actions by themselves.

## Stack

| Layer | Used |
| --- | --- |
| App | Next.js 14, React 18, TypeScript |
| Styling | Tailwind CSS |
| API | `/api/v1/*`, plus `/health` and `/api/version` |
| Database | SQLite by default; Supabase/PostgreSQL in local `.env` and production |
| Auth | HttpOnly cookies, MFA, RBAC |
| Mail | SMTP with Resend/SendGrid/Brevo/Postmark HTTP fallback |
| Barcode | `jsqr`, `@zxing/library` |
| Tests | `node:test`, `tsx`, plus an end-to-end suite |

## Access control

User management lives only in `/admin`. That is where invitations, roles, and permissions are handled. Settings does not show Users, Roles, or Permissions.

Roles include super admin, warehouse manager, picker, driver, finance, sales, QA, store vendor, and CEO. Permissions are checked on the server, not only in the interface.

## Mail delivery

The app tries the configured HTTP mail provider first. Resend is now the local provider. SMTP remains as a fallback, but the app no longer hides a real API rejection behind a later SMTP failure.

A sender address must be on a domain verified in the provider account. Locally, mail now uses the verified Resend domain. Diagnostics are available to admins at `/api/v1/admin/mail/diagnostics` and return only sanitized codes.

## AI

There are two separate AI surfaces:

- `/api/v1/ai/assistant` is the general product assistant.
- `/api/v1/management/ai/chat` is the Executive Copilot.

The Copilot is read-only, conversation-aware, grounded in ERP data, and gated by `ai.recommendations.read`. It does not invent numbers or take actions.

## Main screens

| Route | Screen |
| --- | --- |
| `/` | Overview |
| `/orders` | Customer orders |
| `/portal` | B2B customer portal |
| `/stores` | Store monitoring |
| `/inventory` | Stock and lots |
| `/warehouse` | Picking and packing |
| `/deliveries` | Routes and delivery |
| `/inbound` | Receiving and quality gate |
| `/products` | Products and procurement |
| `/traceability` | Lot history and recall |
| `/finance` | Invoices and SdI |
| `/management` | Executive and AI |
| `/admin` | Administration |
| `/settings` | Settings and architecture |

## Run it locally

Requirements: Node.js 24+ and npm 11+.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

For a production-style local run:

```bash
npm run build
npm start -- -p 3001
```

`next start` does not hot-reload `.env` or code. After changing either, restart the process. In `next dev`, the first click on a new route can pause while Next.js compiles it; the next click is fast.

Demo accounts are listed in `README.md`.

## Checks

```bash
npm run typecheck
npm test
npm run test:e2e
npm run verify
```

Work completed so far:

- TypeScript typecheck passed.
- Full test suite passed.
- Production build passed.
- Mail diagnostics tests passed.
- Local invitation delivery was tested through the running app and reached Resend.
- Local health reported `email.api_configured: true`.
- Mobile password toggle was checked at 390px with a 44×44 button and no overflow.

## Deployment

Production runs on Supabase/PostgreSQL at <https://ascentra-erp.britsyncai.com>.

To deploy:

1. Set `DB_ENGINE=postgres` and the pooled database URL in the environment.
2. Set `RESEND_API_KEY` and `SMTP_FROM_EMAIL` using a verified Resend sender.
3. Run `npm run build`.
4. Start with `npm start`.
5. Redeploy whenever environment variables change.

Current production health still reports `email.api_configured: false`. The deployed environment needs the two mail variables above, then a redeploy. After that, `/api/v1/health` should show `api_configured: true`.

If mail needs debugging, use the admin diagnostics endpoint and share only the sanitized code. Do not paste keys into chat.
