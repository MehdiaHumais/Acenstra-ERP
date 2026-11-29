/**
 * Ascentra Food Distribution ERP - Live Grounded AI Assistant Service
 *
 * Combines real-time database grounding (customers, orders, inventory, products, recalls)
 * with comprehensive system architectural knowledge, powered by the centralized OmniRoute Gateway.
 */

import { getDb } from "@/server/db/connection";
import { listMultiLevelStockLots } from "@/server/services/stock-intelligence.service";
import {
  getCeoDashboardKpis,
  generateProductDemandForecasts,
  generateReplenishmentSuggestions,
} from "@/server/services/management-ai.service";
import type { DemandForecast, ReplenishmentSuggestion } from "@/lib/management-ai";
import { omniRouteChatCompletion, OmniRouteChatMessage, aiLogger, getOmniRouteConfig } from "@/lib/ai";

/** The public widget is operational; the Executive & AI tab is decision-focused. */
export type AssistantPersona = "operations" | "executive";

export interface LiveErpSnapshot {
  stats: {
    totalCustomers: number;
    totalOrders: number;
    totalProducts: number;
    totalLots: number;
    activeRecalls: number;
    timestamp: string;
  };
  recentCustomers: Array<{
    id: string;
    name: string;
    segment: string;
    city: string;
    creditLimitEur: number;
  }>;
  recentOrders: Array<{
    id: string;
    orderNumber: string;
    customerName: string;
    status: string;
    totalEur: number;
    createdAt: string;
  }>;
  topProducts: Array<{
    sku: string;
    name: string;
    category: string;
    storageTemp: string;
    isCatchWeight: boolean;
  }>;
  inventoryStatus: Array<{
    batchId: string;
    productName: string;
    status: string;
    expiryDate: string;
    currentQuantity: number;
    zone: string;
  }>;
  shelfLife: {
    checkedLots: number;
    all: Array<ShelfLifeLot>;
    expired: Array<ShelfLifeLot>;
    warning: Array<ShelfLifeLot>;
    nearest: ShelfLifeLot | null;
  };
}

interface ShelfLifeLot {
  batchId: string;
  sku: string;
  productName: string;
  expiryDate: string;
  daysRemaining: number;
  daysOverdue: number;
  physicalCases: number;
  availableCases: number;
  status: string;
  qualityStatus: string;
}

/**
 * Extracts a fresh, real-time snapshot of live ERP database state.
 * Always reflects the latest orders, customers, and inventory changes.
 */
export function getLiveErpSnapshot(): LiveErpSnapshot {
  const db = getDb();
  const timestamp = new Date().toISOString();

  // 1. Customers
  const totalCustomers = (db.prepare("SELECT COUNT(*) as c FROM customers").get() as any)?.c || 0;
  const rawCustomers = db
    .prepare("SELECT id, name, segment, city, credit_limit_cents FROM customers ORDER BY created_at DESC LIMIT 20")
    .all() as any[];

  const recentCustomers = rawCustomers.map((c) => ({
    id: c.id,
    name: c.name,
    segment: c.segment || "Standard",
    city: c.city || "Milan",
    creditLimitEur: Math.round((c.credit_limit_cents || 0) / 100),
  }));

  // 2. Orders
  const totalOrders = (db.prepare("SELECT COUNT(*) as c FROM sales_orders").get() as any)?.c || 0;
  const rawOrders = db
    .prepare(`
      SELECT so.id, so.order_number, so.customer_id, c.name as customer_name, so.status, so.total_cents, so.created_at
      FROM sales_orders so
      LEFT JOIN customers c ON so.customer_id = c.id
      ORDER BY so.created_at DESC
      LIMIT 20
    `)
    .all() as any[];

  const recentOrders = rawOrders.map((o) => ({
    id: o.id,
    orderNumber: o.order_number,
    customerName: o.customer_name || `Customer #${o.customer_id}`,
    status: o.status,
    totalEur: Math.round(((o.total_cents || 0) / 100) * 100) / 100,
    createdAt: o.created_at,
  }));

  // 3. Products
  const totalProducts = (db.prepare("SELECT COUNT(*) as c FROM products").get() as any)?.c || 0;
  const rawProducts = db
    .prepare("SELECT sku, name, category, temp_zone, catch_weight FROM products LIMIT 25")
    .all() as any[];

  const topProducts = rawProducts.map((p) => ({
    sku: p.sku,
    name: p.name,
    category: p.category || "General",
    storageTemp: p.temp_zone || "ambient",
    isCatchWeight: Boolean(p.catch_weight),
  }));

  // 4. Inventory Lots
  const totalLots = (db.prepare("SELECT COUNT(*) as c FROM inventory_lots").get() as any)?.c || 0;
  const rawLots = db
    .prepare(`
      SELECT batch_id, product_name, quality_status as status, expiry_date, quantity_cases as current_quantity, zone
      FROM inventory_lots
      ORDER BY expiry_date ASC
      LIMIT 15
    `)
    .all() as any[];

  const inventoryStatus = rawLots.map((l) => ({
    batchId: l.batch_id,
    productName: l.product_name || "Unknown Product",
    status: l.status || "released",
    expiryDate: l.expiry_date,
    currentQuantity: l.current_quantity,
    zone: l.zone || "Default Zone",
  }));

  // 5. Shelf-life intelligence. Use the same computed statuses as the
  // inventory module so expiry answers never treat held/quarantined or
  // expired stock as available.
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const stockLots = listMultiLevelStockLots().filter((lot) => lot.physical_cases > 0);
  const toShelfLifeLot = (lot: ReturnType<typeof listMultiLevelStockLots>[number]): ShelfLifeLot => {
    const expiryMs = Date.parse(`${lot.expiry_date}T00:00:00Z`);
    const diffDays = Number.isFinite(expiryMs) ? Math.round((expiryMs - today.getTime()) / 86_400_000) : 0;
    return {
      batchId: lot.internal_lot,
      sku: lot.sku,
      productName: lot.product_name,
      expiryDate: lot.expiry_date,
      daysRemaining: Math.max(0, diffDays),
      daysOverdue: Math.max(0, -diffDays),
      physicalCases: lot.physical_cases,
      availableCases: lot.available_cases,
      status: lot.primary_stock_status,
      qualityStatus: lot.quality_status
    };
  };
  const expiredLots = stockLots
    .filter((lot) => lot.shelf_life_alert === "expired")
    .map(toShelfLifeLot)
    .sort((a, b) => b.daysOverdue - a.daysOverdue);
  const warningLots = stockLots
    .filter((lot) => lot.shelf_life_alert === "warning" || lot.shelf_life_alert === "critical")
    .map(toShelfLifeLot)
    .sort((a, b) => a.daysRemaining - b.daysRemaining);
  const nearestLot = [...stockLots]
    .sort((a, b) => String(a.expiry_date).localeCompare(String(b.expiry_date)))[0];
  const shelfLife = {
    checkedLots: stockLots.length,
    all: stockLots.map(toShelfLifeLot),
    expired: expiredLots,
    warning: warningLots,
    nearest: nearestLot ? toShelfLifeLot(nearestLot) : null,
  };

  // 6. Active Recalls
  const activeRecalls = (db.prepare("SELECT COUNT(*) as c FROM recalls WHERE status != 'closed'").get() as any)?.c || 0;

  return {
    stats: {
      totalCustomers,
      totalOrders,
      totalProducts,
      totalLots,
      activeRecalls,
      timestamp,
    },
    recentCustomers,
    recentOrders,
    topProducts,
    inventoryStatus,
    shelfLife,
  };
}

/**
 * Builds the comprehensive system architecture documentation injected into the assistant.
 */
function getSystemWorkflowDocumentation(): string {
  return `
Ascentra Food Distribution ERP — Architecture & Workflow Knowledge:

1. Products & Procurement:
   - Manages food catalogue with shelf-life rules, GS1 GTINs, storage temperatures (ambient, chilled 0-4°C, frozen -18°C), and catch-weight configuration.
   - Sourcing & supplier management, price lists, purchase orders (PO), landed cost calculations.

2. Inbound & Quality Gate:
   - Shipment intake, temperature probe logs, seal verification, expiry date capture, HACCP compliance checks.
   - QA release vs. quarantine holding zone (QUAR-ZONE-01).

3. Warehouse & Inventory:
   - Dynamic bin locations across ambient, chiller, and freezer zones.
   - FEFO (First-Expired, First-Out) picking allocation algorithm.
   - Lot/batch tracking with minimum remaining shelf life enforcement.

4. Customer Orders & B2B Portal:
   - Multi-channel ordering: internal sales staff entry and dedicated B2B restaurant portal.
   - Credit limit verification, customer pricing tiers, real-time FEFO stock allocation.

5. Picking & Packing:
   - Guided warehouse picking using FEFO logic, barcode verification, catch-weight scale capture at pick, order carton packing, and dispatch staging.

6. Loading & Delivery:
   - Manifest loading into refrigerated vehicles, vehicle reefer temperature verification.
   - Driver route execution, digital Proof of Delivery (POD) with signature capture and delivery exception handling (e.g. refused items, temperature issues).

7. Finance & SdI (Sistema di Interscambio):
   - Invoicing from delivered quantities with catch-weight adjustments.
   - Italian FatturaPA XML (v1.2.2) transmission for SdI, VAT calculation, bank payment reconciliation, delivered gross margin analytics.

8. Traceability & Recall:
   - Bi-directional mass-balance traceability compliant with EC Reg. 178/2002.
   - Instant lot tracing from supplier to warehouse to customer. Mock and live recall workflows with automated quarantine.

9. Store Monitoring:
   - Multi-unit restaurant franchise visibility (e.g. fast-food chains, bistro groups).
   - Order history, cadence tracking, spending analytics, and estimated product consumption rates.

10. Executive & AI:
    - Real-time CEO dashboard (revenue, margins, collection rates, recalls).
    - Statistical demand forecasting, operational anomaly detection, automated replenishment suggestions.
    - Governed Maker-Checker AI safety rule: AI only proposes actions; human managers must approve purchase orders, lot quarantines, or credit holds.

11. Settings & Platform Governance:
    - Role-Based Access Control (RBAC), Multi-Factor Authentication (MFA), disaster recovery drills, data migration rehearsal.
    - Centralized OmniRoute AI Gateway integration with dynamic model routing.
`;
}

function isSimpleGreeting(text: string): boolean {
  const cleaned = text.trim().toLowerCase().replace(/[!?.,;:'"\-]/g, "");
  const greetings = [
    "hi",
    "hello",
    "hey",
    "hiya",
    "hola",
    "ciao",
    "salut",
    "salam",
    "good morning",
    "good afternoon",
    "good evening",
    "howdy",
    "sup",
    "yo",
  ];
  return greetings.includes(cleaned);
}

/* ------------------------------------------------------------------ */
/* READ-ONLY GUARD: the assistant can never create/modify ERP records. */
/* ------------------------------------------------------------------ */

const WRITE_VERBS =
  /\b(add|adding|create|creating|insert|place|placing|put|make|book|enter|register|delete|remove|cancel|update|edit|change|modify|approve|reject|release|quarantine|dispatch|refund|confirm|activate)\b/i;
const ERP_ENTITIES =
  /\b(orders?|customers?|clients?|products?|items?|skus?|lots?|batch(es)?|stock|inventory|po|purchase orders?|suppliers?|invoices?|payments?|prices?|credit|recalls?|deliver(y|ies)|capa|users?)\b/i;

const ENTITY_PAGES: Array<{ re: RegExp; label: string; path: string }> = [
  { re: /\border/i, label: "Customer Orders", path: "/orders" },
  { re: /\b(customer|client)/i, label: "Customer Orders (customer accounts)", path: "/orders" },
  { re: /\b(product|item|sku|price)/i, label: "Products", path: "/products" },
  { re: /\b(lot|batch|stock|inventory)/i, label: "Inventory", path: "/inventory" },
  { re: /\b(po|purchase|supplier)/i, label: "Suppliers & Purchasing", path: "/suppliers" },
  { re: /\b(invoice|payment|credit|refund)/i, label: "Finance", path: "/finance" },
  { re: /\b(recall|capa|quarantine)/i, label: "Exceptions & Recall", path: "/exceptions-recall" },
  { re: /\b(deliver|dispatch|ship)/i, label: "Deliveries", path: "/deliveries" },
];

/** True when the user asks the assistant to perform (or whether it can perform) a write action. */
export function isActionRequest(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!(WRITE_VERBS.test(t) && ERP_ENTITIES.test(t))) return false;
  // "How do I add an order?" / "how does dispatch work" are how-to questions, not commands to the bot.
  if (/\b(how (do|can|should|would) (i|we)|how to|how does|how do|what happens when|explain)\b/.test(t)) return false;
  const addressedToBot = /\b(you|u|ur|can|could|would|will|please|pls|plz|kindly|i want|i would like|i'd like|go ahead|do it|for me)\b/.test(t);
  const startsImperative = new RegExp(`^(yes|yeah|ok|okay|sure|now|then|just|${WRITE_VERBS.source.replace(/\\b/g, "")})\\b`).test(t);
  return addressedToBot || startsImperative;
}

function buildReadOnlyReply(text: string): string {
  const page = ENTITY_PAGES.find((p) => p.re.test(text));
  const where = page
    ? `You can do it yourself on the **${page.label}** page (${page.path}).`
    : "You can do it yourself from the matching module in the sidebar.";
  return (
    "I can't do that — I'm a **read-only** assistant. I can look up and explain data " +
    "(orders, customers, stock, lots, recalls), but I can't add, edit, delete or approve anything in the ERP.\n\n" +
    `${where} Once it's saved, ask me and I'll see it straight away.`
  );
}

/** Detects replies where the model falsely claims to have changed data. */
const FALSE_ACTION_CLAIM =
  /\b(i('ve| have)?|we('ve| have)?)\s+(just\s+|now\s+|successfully\s+)?(added|created|inserted|placed|updated|deleted|removed|cancel?led|changed|modified|saved|recorded|approved|booked)\b|\b(has|have) been (successfully )?(added|created|inserted|placed|updated|deleted|removed|saved)\b|\bupdated list\b|\bi can add\b/i;

function wantsOrderList(text: string): boolean {
  return /\border/i.test(text) && /\b(which|what|list|show|all|tell|see|view|display|how many|orders? (are|r) (in|there))\b/i.test(text);
}

function wantsCustomerList(text: string): boolean {
  return /\b(customer|client)/i.test(text) && !/\border/i.test(text) &&
    /\b(which|what|list|show|all|tell|see|view|display|how many|who)\b/i.test(text);
}

function formatOrderList(snapshot: LiveErpSnapshot): string {
  if (snapshot.recentOrders.length === 0) return "There are no customer orders in the system yet.";
  const lines = snapshot.recentOrders.map(
    (o, i) => `${i + 1}. **${o.orderNumber}** — ${o.customerName} — €${o.totalEur.toFixed(2)} (${o.status})`
  );
  const more = snapshot.stats.totalOrders > snapshot.recentOrders.length
    ? `\n\nShowing the latest ${snapshot.recentOrders.length} of ${snapshot.stats.totalOrders}.`
    : "";
  return `There are **${snapshot.stats.totalOrders}** orders in Customer Orders:\n\n${lines.join("\n")}${more}`;
}

function formatCustomerList(snapshot: LiveErpSnapshot): string {
  if (snapshot.recentCustomers.length === 0) return "There are no customers in the system yet.";
  const lines = snapshot.recentCustomers.map(
    (c, i) => `${i + 1}. **${c.name}** — ${c.city} (${c.segment})`
  );
  const more = snapshot.stats.totalCustomers > snapshot.recentCustomers.length
    ? `\n\nShowing the latest ${snapshot.recentCustomers.length} of ${snapshot.stats.totalCustomers}.`
    : "";
  return `There are **${snapshot.stats.totalCustomers}** customers:\n\n${lines.join("\n")}${more}`;
}

/** Questions about expiry, shelf life or "best before" dates need lot data, not a product list. */
export function wantsExpiryInfo(text: string): boolean {
  return (
    /\b(expir(e|ed|es|ing|y|ation)|shelf[- ]?life|best[- ]?before|use[- ]?by|due date)\b/i.test(text) ||
    /\b(nearest|shortest|oldest|soon).{0,24}\b(lot|batch|stock|product)\b/i.test(text)
  );
}

function formatShelfLifeLot(lot: ShelfLifeLot): string {
  const expiry = lot.daysOverdue > 0
    ? `expired ${lot.daysOverdue} day(s) ago on ${lot.expiryDate}`
    : `expires ${lot.expiryDate} (${lot.daysRemaining} day(s) left)`;
  const quality = lot.qualityStatus !== "released" ? `, quality ${lot.qualityStatus}` : "";
  return `• **${lot.batchId}** — ${lot.productName} (${lot.sku}): ${expiry}; ${lot.physicalCases} case(s) on hand, ${lot.availableCases} available, status ${lot.status}${quality}.`;
}

/** Answers from real lot expiry data and the same shelf-life alerts used by Inventory. */
function buildExpiryReply(text: string, snapshot: LiveErpSnapshot): string {
  const lower = text.toLowerCase();
  const mentioned = snapshot.shelfLife.all.filter(
    (lot) =>
      (lot.batchId.length >= 4 && lower.includes(lot.batchId.toLowerCase())) ||
      (lot.sku.length >= 4 && lower.includes(lot.sku.toLowerCase()))
  );
  const scope = mentioned.length > 0 ? mentioned : snapshot.shelfLife.all;
  const expired = scope.filter((lot) => snapshot.shelfLife.expired.some((e) => e.batchId === lot.batchId));
  const warning = scope.filter((lot) => snapshot.shelfLife.warning.some((w) => w.batchId === lot.batchId));
  const asOf = new Date().toISOString().slice(0, 10);
  const intro = mentioned.length > 0
    ? `**Expiry check for the lot(s) you mentioned (live stock, ${asOf}):**`
    : `**Expiry check (live stock, ${asOf}):**`;
  const parts = [intro];

  if (expired.length > 0) {
    parts.push(`\n**${expired.length} expired lot(s) with stock on hand:**\n${expired.slice(0, 10).map(formatShelfLifeLot).join("\n")}`);
  } else {
    parts.push(`\nNo expired lot with stock on hand was found${mentioned.length > 0 ? " for that lot/SKU" : ""}.`);
  }

  if (warning.length > 0) {
    parts.push(`\n**${warning.length} lot(s) inside the shelf-life warning window:**\n${warning.slice(0, 10).map(formatShelfLifeLot).join("\n")}`);
  }

  const nearest = scope.length > 0
    ? [...scope].sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))[0]
    : null;
  if (nearest) {
    parts.push(
      `\nChecked ${scope.length} lot(s) with physical stock. Nearest expiry: **${nearest.batchId}** (${nearest.productName}) on ${nearest.expiryDate}.`
    );
  } else {
    parts.push(`\nNo lots with physical stock are currently recorded${mentioned.length > 0 ? " for that lot/SKU" : ""}.`);
  }
  parts.push("\nExpired and held/quarantined cases are never counted as available to pick.");
  return parts.join("");
}

/** Picks the documented workflow section that actually matches the question. */
function getWorkflowSection(text: string): string | null {
  const sections = getSystemWorkflowDocumentation()
    .split(/\n\s*\n(?=\d+\.\s)/)
    .map((section) => section.trim())
    .filter(Boolean);
  const intents: Array<{ re: RegExp; index: number }> = [
    { re: /\b(supplier|suppliers|purchase|procurement|\bpo\b|vendor|price list|landed cost)\b/i, index: 0 },
    { re: /\b(inbound|receiv|quality|qa|haccp|quarantine|temperature probe|seal verification)\b/i, index: 1 },
    { re: /\b(warehouse|bin|fefo|storage|zone|lot tracking|inventory)\b/i, index: 2 },
    { re: /\b(order|orders|b2b|portal|credit limit|pricing tier|sales rep)\b/i, index: 3 },
    { re: /\b(pick|picking|pack|packing|carton|catch[- ]weight|scale)\b/i, index: 4 },
    { re: /\b(deliver|delivery|driver|route|pod|proof of delivery|manifest|reefer|dispatch|loading)\b/i, index: 5 },
    { re: /\b(invoice|invoicing|fattura|\bsdi\b|vat|payment|margin|finance)\b/i, index: 6 },
    { re: /\b(traceability|trace|recall|compliance|178\/2002|batch tracing)\b/i, index: 7 },
    { re: /\b(store|stores|franchise|chain|consumption|cadence)\b/i, index: 8 },
    { re: /\b(ceo|dashboard|forecast|forecasting|anomaly|anomalies|replenish|maker|checker|executive|\bai\b)\b/i, index: 9 },
    { re: /\b(rbac|role|permission|mfa|security|governance|settings|backup|migration|gateway)\b/i, index: 10 },
  ];
  const hit = intents.find((intent) => intent.re.test(text));
  return hit ? sections[hit.index] ?? null : null;
}

/** Useful, honest answer when the gateway is unavailable and no data shortcut applies. */
function buildGeneralFallbackReply(
  text: string,
  snapshot: LiveErpSnapshot,
  persona: AssistantPersona = "operations"
): string {
  if (/\b(how does (the )?(whole )?(system|erp) work|how does this system work|explain the architecture|overview of the system)\b/i.test(text)) {
    return getSystemWorkflowDocumentation().trim();
  }

  if (/\b(who are you|what can you do|what do you do|help|capabilit(y|ies))\b/i.test(text)) {
    if (persona === "executive") {
      return (
        "I'm the **Executive Copilot**. I turn live ERP data into decision briefs — KPIs, depletion risk, open anomalies and replenishment proposals — and I'm **read-only**. " +
        "I never approve or execute an action.\n\n" +
        "Try asking:\n" +
        "• 'Give me the executive KPI brief'\n" +
        "• 'Which SKUs have depletion risk?'\n" +
        "• 'What needs management review?'\n" +
        "• 'What should we reorder?'"
      );
    }
    return (
      "I'm the **Ascentra ERP Assistant**. I can read live ERP data and explain how the system works, but I'm **read-only** — " +
      "I can't add, edit, approve or delete anything.\n\n" +
      "Try asking:\n" +
      "• 'Which orders are latest?'\n" +
      "• 'Are any products expired or expiring soon?'\n" +
      "• 'How does FEFO picking work?'\n" +
      "• 'How does SdI invoicing work?'"
    );
  }

  const section = getWorkflowSection(text);
  if (section) {
    return `${section}\n\nAsk me about a specific step above if you want more detail.`;
  }

  return (
    "I don't have a live answer for that in Ascentra ERP, and I won't guess. I only answer from ERP data and documented workflows.\n\n" +
    `Right now the system has **${snapshot.stats.totalOrders} orders**, **${snapshot.stats.totalCustomers} customers**, **${snapshot.stats.totalProducts} products** and **${snapshot.stats.totalLots} lots**.\n\n` +
    "I can help with orders, customers, products, stock/expiry, deliveries, finance/SdI, traceability and how features work."
  );
}

/* ------------------------------------------------------------------ */
/* EXECUTIVE PERSONA: decision briefs from the Management & AI module.  */
/* ------------------------------------------------------------------ */

function wantsExecutiveBrief(text: string): boolean {
  return (
    /\b(kpis?|executive (brief|summary)|business performance|how are we doing|performance (brief|summary)|management (brief|summary|dashboard)|revenue and margin|collection rate)\b/i.test(text) ||
    /\b(give|show|summaris|summariz|brief).{0,30}\b(kpi|performance|dashboard)\b/i.test(text)
  );
}

function wantsForecastReview(text: string): boolean {
  return /\b(forecast|demand (risk|outlook)|depletion|stockout|stock[- ]?out|days of supply|at[- ]?risk sku)\b/i.test(text);
}

function wantsReplenishmentReview(text: string): boolean {
  return /\b(reorder|replenish|what should we (buy|order)|purchase suggestion|supplier order)\b/i.test(text);
}

function wantsAnomalyReview(text: string): boolean {
  return /\b(anomal(y|ies)|exception(s)? needing review|needs? (management |executive )?review|open (risk|issue)s?)\b/i.test(text);
}

function eur(cents: number): string {
  return `€${(Number(cents || 0) / 100).toLocaleString("en-IE", { maximumFractionDigits: 0 })}`;
}

interface ExecutiveContext {
  brief: string;
  forecast: string;
  replenishment: string;
  anomalies: string;
  forPrompt: string;
}

/**
 * Read-only executive grounding. The anomaly list is queried directly instead
 * of calling the detection engine, which deliberately upserts records.
 */
function buildExecutiveContext(): ExecutiveContext {
  const empty = (label: string) => `**${label}:**\nNo current records were available from the management module.`;
  try {
    const kpis = getCeoDashboardKpis();
    const brief = [
      `**Executive KPI brief (live ERP, ${kpis.period_days}-day period):**`,
      `• Revenue: ${eur(kpis.sales.total_revenue_cents)} across ${kpis.sales.total_orders_count} orders; average order ${eur(kpis.sales.average_order_value_cents)}.`,
      `• Gross margin: ${eur(kpis.finance.gross_margin_cents)} (${kpis.finance.gross_margin_pct}%); collection rate ${kpis.finance.collection_rate_pct}%.`,
      `• Overdue receivables: ${eur(kpis.finance.overdue_receivables_cents)}.`,
      `• On-time delivery: ${kpis.operations.on_time_delivery_rate_pct}%; order fill rate ${kpis.operations.order_fulfillment_fill_rate_pct}%.`,
      `• Stock at risk: ${kpis.inventory.expiring_within_7d_cases} case(s) expiring within 7 days; ${kpis.inventory.quarantined_cases} quarantined case(s).`,
      `• Quality: ${kpis.quality.open_quality_exceptions} open exception(s), ${kpis.quality.active_recalls_count} active recall(s).`,
      "Read-only brief — no ERP record was changed and no action has been approved.",
    ].join("\n");

    const forecasts = generateProductDemandForecasts() as DemandForecast[];
    const risks = forecasts
      .filter((f) => f.depletion_risk === "immediate" || f.depletion_risk === "high")
      .slice(0, 6);
    const forecast = [
      "**Depletion risk (live demand forecast):**",
      ...(risks.length
        ? risks.map(
            (f) =>
              `• ${f.sku} — ${f.product_name}: ${f.days_of_supply_remaining} day(s) of supply, risk ${f.depletion_risk}, stockout ${f.projected_stockout_date || "not projected"}, confidence ${f.data_coverage}.`
          )
        : ["No immediate or high depletion risks are currently detected."]),
      "Forecasts are estimates from recorded demand and available stock; low-history items are labelled explicitly.",
    ].join("\n");

    const suggestions = generateReplenishmentSuggestions() as ReplenishmentSuggestion[];
    const priorities = suggestions
      .filter((s) => s.priority === "urgent" || s.priority === "high" || s.recommended_order_cases > 0)
      .sort((a, b) => b.recommended_order_cases - a.recommended_order_cases)
      .slice(0, 6);
    const replenishment = [
      "**Replenishment suggestions (proposals only):**",
      ...(priorities.length
        ? priorities.map(
            (s) =>
              `• ${s.sku} — ${s.product_name}: ${s.priority} priority, ${s.current_available_cases} case(s) available, ${s.days_of_supply} day(s) supply; propose ${s.recommended_order_cases} case(s) (~${eur(s.estimated_order_value_cents)}), supplier ${s.preferred_supplier_name || "unassigned"}.`
          )
        : ["No replenishment priority is currently above threshold."]),
      "These are advisory only. Purchase orders require human approval in the Governance tab.",
    ].join("\n");

    const anomalies = getDb()
      .prepare(
        `SELECT anomaly_number, severity, title, review_status, suggested_investigation
         FROM operational_anomalies
         WHERE review_status NOT IN ('resolved', 'dismissed')
         ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END
         LIMIT 8`
      )
      .all() as any[];
    const anomalyText = [
      "**Open anomalies for management review:**",
      ...(anomalies.length
        ? anomalies.map(
            (a) =>
              `• ${String(a.severity || "info").toUpperCase()} ${a.anomaly_number}: ${a.title} (${a.review_status}) — ${a.suggested_investigation || "investigate supporting data."}`
          )
        : ["No open anomalies are waiting for management review."]),
    ].join("\n");

    return {
      brief,
      forecast,
      replenishment,
      anomalies: anomalyText,
      forPrompt: `${brief}\n\n${forecast}\n\n${replenishment}\n\n${anomalyText}`,
    };
  } catch {
    const fallback = empty("Executive data");
    return { brief: fallback, forecast: fallback, replenishment: fallback, anomalies: fallback, forPrompt: fallback };
  }
}

function buildExecutiveReadOnlyReply(text: string): string {
  const page = ENTITY_PAGES.find((p) => p.re.test(text));
  const where = page
    ? `The operational step is on **${page.label}** (${page.path}); consequential AI proposals are reviewed in **Executive & AI → Governance**.`
    : "Use the matching module in the sidebar; consequential AI proposals are reviewed in **Executive & AI → Governance**.";
  return (
    "I can brief you on that, but I can't execute or approve it. The Executive Copilot is read-only and every consequential action needs human Maker-Checker approval.\n\n" +
    where
  );
}

export interface AssistantChatResponse {
  reply: string;
  provider: string;
  model: string;
  liveStats: LiveErpSnapshot["stats"];
}

/**
 * Answers a user question about the system or live ERP data using OmniRoute.
 */
export async function askErpAssistant(
  conversationMessages: Array<{ role: "user" | "assistant"; content: string }>,
  persona: AssistantPersona = "operations"
): Promise<AssistantChatResponse> {
  const snapshot = getLiveErpSnapshot();
  const workflowsDoc = getSystemWorkflowDocumentation();
  const config = getOmniRouteConfig();
  const executive = persona === "executive" ? buildExecutiveContext() : null;

  const lastUserMsg = conversationMessages[conversationMessages.length - 1]?.content || "";

  // 1. FAST-PATH: Simple greetings (e.g. "hi", "hello") receive an instant, concise friendly reply.
  if (isSimpleGreeting(lastUserMsg)) {
    return {
      reply:
        persona === "executive"
          ? "Hello. I'm your **Executive Copilot**. I can brief you on KPIs, depletion risk, open anomalies and replenishment proposals. I stay read-only — consequential actions always need human approval."
          : "Hello! How can I help you with Ascentra ERP today? Feel free to ask about any customer, order, stock, or how any specific feature works.",
      provider: persona === "executive" ? "ascentra_executive" : "omniroute",
      model: persona === "executive" ? "executive_brief" : "GLM-5",
      liveStats: snapshot.stats,
    };
  }

  // 2. READ-ONLY GUARD: requests to add/edit/delete/approve are answered honestly, never "faked".
  if (isActionRequest(lastUserMsg)) {
    return {
      reply: persona === "executive" ? buildExecutiveReadOnlyReply(lastUserMsg) : buildReadOnlyReply(lastUserMsg),
      provider: "ascentra_guard",
      model: "read_only_policy",
      liveStats: snapshot.stats,
    };
  }

  // 3. EXPIRY: deterministic, computed from real lot data. A product catalogue
  // list would not answer this question, and an LLM may miss the lot records.
  if (wantsExpiryInfo(lastUserMsg)) {
    return {
      reply: buildExpiryReply(lastUserMsg, snapshot),
      provider: "ascentra_live_db",
      model: "shelf_life_intelligence",
      liveStats: snapshot.stats,
    };
  }

  // 4. DATA LISTS: answered straight from the database so nothing is invented or dropped.
  if (wantsOrderList(lastUserMsg)) {
    return { reply: formatOrderList(snapshot), provider: "ascentra_live_db", model: "sqlite", liveStats: snapshot.stats };
  }
  if (wantsCustomerList(lastUserMsg)) {
    return { reply: formatCustomerList(snapshot), provider: "ascentra_live_db", model: "sqlite", liveStats: snapshot.stats };
  }

  // 5. EXECUTIVE FAST-PATHS: management briefs come from Module 12 data, not
  // from a generic chat model. These answers cannot mutate any ERP record.
  if (executive) {
    if (wantsExecutiveBrief(lastUserMsg)) {
      return { reply: executive.brief, provider: "ascentra_executive_data", model: "ceo_dashboard", liveStats: snapshot.stats };
    }
    if (wantsForecastReview(lastUserMsg)) {
      return { reply: executive.forecast, provider: "ascentra_executive_data", model: "demand_forecasting", liveStats: snapshot.stats };
    }
    if (wantsReplenishmentReview(lastUserMsg)) {
      return { reply: executive.replenishment, provider: "ascentra_executive_data", model: "replenishment_engine", liveStats: snapshot.stats };
    }
    if (wantsAnomalyReview(lastUserMsg)) {
      return { reply: executive.anomalies, provider: "ascentra_executive_data", model: "anomaly_review_queue", liveStats: snapshot.stats };
    }
  }

  // 6. Strict system prompt forcing strict relevance and concise answers.
  const personaIntro =
    persona === "executive"
      ? `You are the Ascentra Executive Copilot, powered by OmniRoute. You serve CEOs and authorised managers.
Lead with the decision-relevant number, then the risk, then the next human review step. Prefer KPIs, forecasts, anomalies and replenishment proposals over operational trivia. Keep it brief and board-ready.`
      : `You are Ascentra Food Distribution ERP's Assistant, powered by OmniRoute. You help operational staff understand live records and workflows.`;

  const systemPrompt = `${personaIntro}

CRITICAL RULES:
0. You are STRICTLY READ-ONLY. You CANNOT add, create, edit, delete, approve or change ANY record (orders, customers, products, stock, prices, payments...). You have no tools to do so.
   - NEVER say "I've added", "I have created", "updated list", or show a list containing items that are not in the LIVE DATA below.
   - If asked to change data, say clearly that you can't, and tell the user which page to use (orders: /orders, products: /products, inventory: /inventory, finance: /finance).
   - Only list records exactly as they appear in the LIVE DATA. Never invent, merge or rename records.
   - Orders live in the "Customer Orders" page (/orders), not a "Customers tab".
1. Answer ONLY what the user specifically asked. Do not volunteer unsolicited information.
2. NEVER explain the entire architecture or list all 11 modules unless the user explicitly asks: "How does the whole system work?" or "Explain the architecture".
3. If the user asks about orders, answer ONLY about orders.
4. If the user asks about customers, answer ONLY about customers.
5. If the user asks about a specific feature (like "how does picking work?" or "what is FEFO?"), answer ONLY about that specific feature in 2-3 concise paragraphs.
6. Keep all answers direct, practical, and focused. Avoid unnecessary filler or preamble.
 7. For expiry/shelf-life questions, answer with LOT/BATCH records from LIVE SHELF-LIFE ALERTS (dates, days remaining/overdue, cases on hand). Never answer with only product SKUs, and never treat expired, held or quarantined cases as available.

LIVE DATABASE DATA (Reference this ONLY when the user asks about data):
- Total Customers: ${snapshot.stats.totalCustomers}
- Total Orders: ${snapshot.stats.totalOrders}
- Total Products: ${snapshot.stats.totalProducts}
- Total Lots: ${snapshot.stats.totalLots}
- Active Recalls: ${snapshot.stats.activeRecalls}

LIVE CUSTOMERS:
${snapshot.recentCustomers.map((c) => `• ${c.name} (${c.segment}, ${c.city}) - Credit limit: €${c.creditLimitEur.toLocaleString()}`).join("\n")}

LIVE RECENT ORDERS:
${snapshot.recentOrders.map((o) => `• ${o.orderNumber}: ${o.customerName} - €${o.totalEur.toFixed(2)} [Status: ${o.status}] (Date: ${o.createdAt.slice(0, 10)})`).join("\n")}

LIVE PRODUCTS:
${snapshot.topProducts.map((p) => `• ${p.sku}: ${p.name} (${p.category}, Temp: ${p.storageTemp}, Catch-weight: ${p.isCatchWeight ? "Yes" : "No"})`).join("\n")}

LIVE INVENTORY LOTS:
${snapshot.inventoryStatus.map((l) => `• Batch ${l.batchId}: ${l.productName} [Expires: ${l.expiryDate}] - Quantity: ${l.currentQuantity} (${l.zone})`).join("\n")}

LIVE SHELF-LIFE ALERTS (computed by the Inventory module; use these for expiry questions):
- Lots with physical stock checked: ${snapshot.shelfLife.checkedLots}
- Expired lots: ${snapshot.shelfLife.expired.length}
${snapshot.shelfLife.expired.map((l) => `• Batch ${l.batchId}: ${l.productName} [${l.expiryDate}] - ${l.physicalCases} case(s) on hand, ${l.availableCases} available, ${l.status}`).join("\n")}
- Warning/critical lots: ${snapshot.shelfLife.warning.length}
${snapshot.shelfLife.warning.map((l) => `• Batch ${l.batchId}: ${l.productName} [${l.expiryDate}] - ${l.daysRemaining} day(s) left, ${l.physicalCases} case(s) on hand, ${l.status}`).join("\n")}
- Nearest expiry: ${snapshot.shelfLife.nearest ? `Batch ${snapshot.shelfLife.nearest.batchId} on ${snapshot.shelfLife.nearest.expiryDate}` : "none"}

SYSTEM REFERENCE (Reference ONLY the specific section the user asks about):
${workflowsDoc}${executive ? `\n\nEXECUTIVE LIVE CONTEXT (use only for executive/management questions; never invent figures):\n${executive.forPrompt}` : ""}`;

  const messages: OmniRouteChatMessage[] = [
    { role: "system", content: systemPrompt },
    ...conversationMessages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
  ];

  if (config.enabled && config.apiKey) {
    try {
      const completion = await omniRouteChatCompletion(messages, {
        model: config.defaultModel || "GLM-5",
        temperature: 0.2,
        // Use the configured (short) timeout so an unreachable gateway hands
        // back to the local fallback quickly.
        timeoutMs: config.timeoutMs,
      });

      const reply = completion.choices?.[0]?.message?.content?.trim();
      if (reply) {
        // Post-filter: AI output is untrusted. Block any claim that data was changed.
        if (FALSE_ACTION_CLAIM.test(reply)) {
          aiLogger.warn("Assistant reply blocked: model claimed to perform a write action it cannot do");
          return {
            reply: persona === "executive" ? buildExecutiveReadOnlyReply(lastUserMsg) : buildReadOnlyReply(lastUserMsg),
            provider: "ascentra_guard",
            model: "read_only_policy",
            liveStats: snapshot.stats,
          };
        }
        return {
          reply,
          provider: "omniroute",
          model: completion.omniroute_metadata?.model_resolved || completion.model || "GLM-5",
          liveStats: snapshot.stats,
        };
      }
    } catch (err: unknown) {
      aiLogger.warn("OmniRoute assistant query encountered an error, falling back to local grounded synthesizer", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Targeted local fallback: answer ONLY what is asked
  const queryLower = lastUserMsg.toLowerCase();
  let localReply = "";

  if (queryLower.includes("order")) {
    localReply = `We currently have **${snapshot.stats.totalOrders} orders** in the system.\n\n` +
      `Here are the latest orders:\n` +
      snapshot.recentOrders.slice(0, 5).map((o) => `• **${o.orderNumber}** — ${o.customerName}: €${o.totalEur.toFixed(2)} (${o.status})`).join("\n");
  } else if (queryLower.includes("customer")) {
    localReply = `We currently have **${snapshot.stats.totalCustomers} registered customers**.\n\n` +
      `Recent accounts:\n` +
      snapshot.recentCustomers.slice(0, 5).map((c) => `• **${c.name}** (${c.city}, ${c.segment}) — Credit limit: €${c.creditLimitEur.toLocaleString()}`).join("\n");
  } else if (queryLower.includes("pick") || queryLower.includes("pack")) {
    localReply = `**Picking & Packing in Ascentra ERP:**\n\n` +
      `1. Warehouse pickers receive picking lists prioritized by **FEFO (First-Expired, First-Out)** to prevent food waste.\n` +
      `2. Items are verified by barcode scanning to confirm lot/batch numbers.\n` +
      `3. For meat, cheese, and seafood, actual weights are captured using calibrated scales (catch-weight pricing).\n` +
      `4. Picked items are packed into barcoded cartons and staged in the refrigerated dock for dispatch.`;
  } else if (queryLower.includes("fefo") || queryLower.includes("cold chain") || queryLower.includes("temperature")) {
    localReply = `**FEFO & Cold Chain:**\n\n` +
      `• **FEFO (First-Expired, First-Out):** The system automatically allocates batches with the nearest expiration date to orders first.\n` +
      `• **Cold Chain Monitoring:** Temperature probes track goods during receiving, storage zones (Ambient, Chilled 0–4°C, Frozen -18°C), and delivery trucks. Excursions automatically trigger quarantine holds.`;
  } else if (queryLower.includes("sdi") || queryLower.includes("invoic")) {
    localReply = `**Italian SdI Electronic Invoicing:**\n\n` +
      `• Upon confirmed delivery, the ERP automatically generates invoices reflecting actual delivered and catch-weighted quantities.\n` +
      `• Invoices are converted to official **FatturaPA v1.2.2 XML** and transmitted to the Italian tax agency's **Sistema di Interscambio (SdI)** with 10-year statutory archiving.`;
  } else if (queryLower.includes("product") || queryLower.includes("sku")) {
    localReply = `We currently have **${snapshot.stats.totalProducts} products** in the catalogue.\n\n` +
      `Sample SKUs:\n` +
      snapshot.topProducts.slice(0, 5).map((p) => `• **${p.sku}** — ${p.name} (${p.category}, ${p.storageTemp})`).join("\n");
  } else if (queryLower.includes("lot") || queryLower.includes("stock") || queryLower.includes("inventory")) {
    localReply = `We currently track **${snapshot.stats.totalLots} inventory lots**.\n\n` +
      `Recent batches:\n` +
      snapshot.inventoryStatus.slice(0, 5).map((l) => `• **${l.batchId}** — ${l.productName}: ${l.currentQuantity} case(s) on hand (expires ${l.expiryDate})`).join("\n");
  } else if (queryLower.includes("how it works") || queryLower.includes("system") || queryLower.includes("architecture")) {
    localReply = `Ascentra ERP connects the entire food distribution chain across 10 stages:\n\n` +
      `1. **Products & Procurement** (Catalogue, catch-weight, supplier POs)\n` +
      `2. **Inbound & Quality Gate** (HACCP temperature check, lot intake)\n` +
      `3. **Warehouse & Inventory** (Bin locations, FEFO rotation)\n` +
      `4. **Customer Orders** (B2B portal, credit checks)\n` +
      `5. **Picking & Packing** (FEFO allocation, catch-weight scales)\n` +
      `6. **Loading & Delivery** (Driver route app, reefer temperature, POD)\n` +
      `7. **Finance & SdI** (FatturaPA XML, bank reconciliation, margins)\n` +
      `8. **Traceability & Recall** (EC 178/2002 batch tracing)\n` +
      `9. **Store Monitoring** (Restaurant chain consumption & orders)\n` +
      `10. **Executive & AI** (CEO KPIs, demand forecasts, Maker-Checker AI approvals)`;
  } else {
    localReply = buildGeneralFallbackReply(lastUserMsg, snapshot, persona);
  }

  return {
    reply: localReply,
    provider: "local_grounded_synthesizer",
    model: "ascentra_live_data_engine",
    liveStats: snapshot.stats,
  };
}
