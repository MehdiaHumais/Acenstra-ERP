# Ascentra Food Distribution ERP — Project Report

**Prepared:** 30 November 2026  
**Version:** 1.0.0  
**Status:** Deployed and operational; invitation email delivery is working locally via Resend and is pending deployed-environment configuration.

## 1. Important links

| Item | Link |
| --- | --- |
| Repository | <https://github.com/MehdiaHumais/Acenstra-ERP.git> |
| Deployed application | <https://ascentra-erp.britsyncai.com> |
| Public health probe | <https://ascentra-erp.britsyncai.com/api/v1/health> |
| Version probe | <https://ascentra-erp.britsyncai.com/api/version> |

Do not commit or share `.env`, API keys, database credentials, or the Supabase hostname.

## 2. What the project is

Ascentra is an AI-powered food distribution ERP for Ascentra Global Ltd. It covers the full operating chain:

- customer orders and credit control,
- B2B customer portal and store monitoring,
- warehouse receiving, put-away, picking and dispatch,
- FEFO stock intelligence, shelf-life control and traceability,
- HACCP/CAPA quality gates and recall readiness,
- refrigerated delivery management,
- invoicing and the Italian SdI/FatturaPA adapter,
- management analytics and governed AI.

It is a **single Next.js full-stack application**: the React UI and the versioned REST API (`/api/v1/*`) run in the same process, so there is no separate backend service to deploy.

The original FastAPI prototype under `backend/` is kept only as historical reference. The live backend is `app/api/v1`.

## 3. Technology stack

| Layer | Technology |
| --- | --- |
| UI and server | Next.js 14 App Router, React 18, TypeScript |
| Styling | Tailwind CSS |
| API | Versioned REST API under `/api/v1`, plus `/health` and `/api/version` |
| Database | SQLite via Node 24 `node:sqlite` by default; Supabase/PostgreSQL through a sync bridge |
| Auth | HttpOnly session cookies, JWT-style access/session tokens, MFA, RBAC |
| Mail | SMTP with HTTP API fallback: Resend, SendGrid, Brevo or Postmark |
| Barcode | `jsqr` and `@zxing/library` for image/photo scanning |
| AI | Grounded, permission-gated assistant and Executive Copilot |
| Tests | `node:test` + `tsx`, plus an end-to-end API/render suite |
| Runtime | Node.js 24 LTS or newer |

## 4. How it works

### 4.1 Request flow

```mermaid
flowchart LR
  A[Browser / mobile browser] --> B[Next.js App Router pages]
  B --> C[Client components and React state]
  C --> D[/api/v1 REST routes]
  D --> E[Middleware: session and route guard]
  E --> F[Services: domain logic and RBAC]
  F --> G[(SQLite or Supabase PostgreSQL)]
  F --> H[Mail: SMTP or Resend/HTTP API]
  F --> I[AI: grounded ERP assistant]
```

1. A user signs in through `/login`.
2. Middleware checks the session cookies and redirects unauthenticated users to `/login`.
3. Server components and API routes resolve the current user and permissions from the database.
4. API routes delegate business rules to services under `server/services`.
5. Services write/read through one synchronous database abstraction.
6. Sensitive actions are permission-gated and written to the audit trail.

### 4.2 Persistence

The code default is **SQLite**, using `node:sqlite` with WAL mode, foreign keys and `BEGIN IMMEDIATE` transactions. The local `.env` uses `DB_ENGINE="postgres"` against Supabase.

Both engines sit behind the same synchronous database API:

- `server/db/connection.ts` — schema, seeding and SQLite operations,
- `server/db/postgres-driver.ts` — PostgreSQL worker-thread bridge,
- `server/db/postgres-worker.cjs` — worker process,
- `server/db/sql-translate.cjs` — SQLite-to-Postgres SQL translation.

`npm run db:migrate:postgres` copies the 109-table schema and demo/data rows into Postgres. It is safe to re-run.

### 4.3 Authentication, RBAC and account control

- Sessions are stored in HttpOnly cookies (`ascentra_session`, `ascentra_access`).
- Roles include `super_admin`, `warehouse_manager`, `picker`, `driver`, `finance`, `sales`, `qa`, `store_vendor` and `ceo`.
- Permissions are resolved from RBAC configuration, not from client-side state alone.
- `/admin` is the single access-control hub: user creation, invitations, roles and permissions.
- Settings does **not** expose Users, Roles or Permissions.
- “Switch Account” UI was removed; server-side role switching is dev/super-admin only.
- MFA and forced password change are supported.

### 4.4 Email delivery

Invitation, access-request, contact and password-reset emails use one mail service.

Delivery order:

1. Resolve an explicit HTTP provider key: `RESEND_API_KEY`, `SENDGRID_API_KEY`, `BREVO_API_KEY` or `POSTMARK_SERVER_TOKEN`.
2. If no explicit key exists, reuse `SMTP_PASS` as the API key only when `SMTP_HOST` clearly identifies Resend, SendGrid or Postmark.
3. Send through the HTTP API first when available; otherwise use SMTP.
4. Verify the SMTP transport before sending; fallback modes cannot duplicate an email.
5. Return sanitized failure codes only. Raw provider responses, keys and credentials are never sent to the client.

TLS is derived from the port: `465` means implicit TLS, `587` means STARTTLS. A conflicting `starttls` override on `465` is corrected.

The sender must be on a domain verified in the mail provider account. For Resend, `SMTP_FROM_EMAIL` must use the verified domain.

Admin-only diagnostics are available at `/api/v1/admin/mail/diagnostics`; they return only presence flags and sanitized codes.

### 4.5 Governed AI

There are two distinct AI surfaces:

| Surface | Audience | Behavior |
| --- | --- | --- |
| Global assistant `/api/v1/ai/assistant` | Public/demo help | General product guidance; not the Executive Copilot |
| Executive Copilot `/api/v1/management/ai/chat` | Management | Grounded in real ERP data, read-only, conversation-aware, permission-gated with `ai.recommendations.read` |

The Copilot does not invent operational facts or execute consequential actions. It reuses `askErpAssistant` behind a distinct management route/persona.

### 4.6 Barcode, shelf life and fiscal data

- Barcode photo/scan paths use real decoding; a clear barcode must be detected.
- Lot expiry defaults to the product's real `shelf_life_days`. Historical `inventory_lots.expiry_date` values are never invented or backfilled.
- FatturaPA/SdI validation is strict: real fiscal data is required and missing data fails honestly.

## 5. Main modules

| Module | Route | Purpose |
| --- | --- | --- |
| Overview | `/` | Command centre and live KPIs |
| Customer Orders | `/orders` | Contract pricing, credit control, order workflow |
| B2B Portal | `/portal` | Customer-facing order view |
| Stores | `/stores` | Store vendor accounts and consumption/waste trends |
| Warehouse & Inventory | `/inventory` | Stock, lots, reservations, cycle counts |
| Picking & Packing | `/warehouse` | Pick tasks and pack verification |
| Loading & Delivery | `/deliveries` | Routes, vehicle checks, POD and exceptions |
| Inbound & Quality Gate | `/inbound` | ASN, receiving, temperature logs, HACCP/CAPA |
| Products & Procurement | `/products` | Products, suppliers, RFQ and landed cost |
| Traceability & Recall | `/traceability` | Lot genealogy, mass balance, quarantine |
| Finance & SdI | `/finance` | Invoices, payments, margin and SdI adapter |
| Executive & AI | `/management` | Approval queue and Executive Copilot |
| Administration | `/admin` | Users, invitations, roles and permissions |
| Contact Administration | `/contact` | Contact messages |
| Settings & Architecture | `/settings` | Platform settings, CRM/workforce and architecture |

## 6. Local development

Requirements: Node.js 24+, npm 11+.

```bash
npm install
npm run dev
```

Open <http://localhost:3000>. A fresh production-style local server can be run with:

```bash
npm run build
npm start -- -p 3001
```

Important: `next start` does not hot-reload `.env` or code. After changing `.env`, rebuilding, or committing code changes, restart the process. In `next dev`, the first click on an uncompiled route can take several seconds while Next.js compiles it; subsequent clicks are fast.

Seeded demo accounts are documented in `README.md`. All seeded accounts share the demo password documented there.

Useful commands:

```bash
npm run typecheck   # TypeScript, no emit
npm test            # unit, security and domain tests
npm run test:e2e    # end-to-end API and page-render tests
npm run verify      # typecheck + tests + production build
```

## 7. Deployment

The deployed environment runs Supabase/PostgreSQL and is available at:

<https://ascentra-erp.britsyncai.com>

Deployment requirements:

1. Set `DB_ENGINE=postgres` and a pooled PostgreSQL connection string in the environment.
2. Run `npm run build`.
3. Start with `npm start` (or the provided Windows launcher scripts).
4. Set `RESEND_API_KEY` and `SMTP_FROM_EMAIL` in the deployed environment for reliable invitation delivery.
5. Use a `SMTP_FROM_EMAIL` address on a domain verified in Resend.
6. Redeploy after environment changes.

Verification endpoints:

```text
GET /api/v1/health   -> status, database engine, live mail presence flags
GET /api/version     -> current build id
```

Public health flags are dynamic, so mail configuration changes are visible immediately after restart/redeploy.

## 8. Verification and current status

Latest pushed commit:

```text
c4e7763 fix: report primary mail API failure before SMTP fallback
```

Repository is clean.

Checks completed during the email-delivery work:

- TypeScript typecheck passed.
- Full test suite passed.
- Production build passed.
- Mail diagnostics suite passed.
- Local invitation delivery verified through the running app: server reported `delivered via resend API`.
- Local health reported `email.api_configured: true`.
- Mobile password toggle verified at 390px: `44×44` button, centered, no horizontal overflow.

Deployed health at report time:

```json
{
  "status": "ok",
  "database": { "engine": "supabase-postgres", "active_skus": 23 },
  "email": { "smtp_configured": true, "api_configured": false }
}
```

### Outstanding production item

Production still reports `email.api_configured: false`. Add `RESEND_API_KEY` and a verified `SMTP_FROM_EMAIL` to the deployed environment, then redeploy. After that, `/api/v1/health` should report:

```json
"email": {
  "smtp_configured": true,
  "api_configured": true
}
```

If an admin needs to diagnose mail after deployment, use `/api/v1/admin/mail/diagnostics` and share only the sanitized code. Never paste raw keys or provider responses into chat.

## 9. Design principles

- Invitation delivery is the priority and fails honestly with sanitized reasons.
- RBAC is enforced server-side; `/admin` is the only access-control hub.
- Global assistant and Executive Copilot remain distinct.
- AI answers stay grounded, read-only, conversation-aware and permission-gated.
- Product expiry uses real shelf-life data only.
- Barcode scans must detect real barcodes.
- Mobile controls remain tappable and layouts avoid horizontal overflow.
- Secrets are never printed, committed or echoed to clients.
