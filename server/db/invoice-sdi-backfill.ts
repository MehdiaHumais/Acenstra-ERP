/**
 * Shared hydration rules for legacy invoices that were seeded with header
 * amounts only. The rules are deliberately conservative: they copy fiscal
 * identifiers from the customer master when the invoice has none, and derive
 * a single line item from the existing header amounts so the document totals
 * stay unchanged. No fiscal identifier is invented.
 */

export interface SdiBackfillDb {
  prepare(sql: string): {
    all(...params: any[]): any[];
    get(...params: any[]): any;
    run(...params: any[]): any;
  };
}

export interface DerivedInvoiceHeaderLine {
  id: string;
  invoice_id: string;
  sku: string;
  product_name: string;
  cases_delivered: number;
  catch_weight_kg: number;
  unit_price_cents: number;
  discount_pct: number;
  tax_rate_pct: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  lot_batch: string | null;
}

export interface HydratedInvoiceFiscalFields {
  customer_piva: string | null;
  customer_fiscal_code: string | null;
  customer_sdi_code: string | null;
  customer_pec: string | null;
  customer_address: string | null;
}

function toNumber(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function firstNonEmpty(...values: unknown[]): string | null {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return null;
}

/**
 * 'SUBM70N' is the schema default, not explicit recipient data. Prefer a
 * different, real code from the customer master when the invoice only has the
 * default. A manually supplied non-default invoice code always wins.
 */
function chooseSdiCode(invoiceCode: unknown, customerCode: unknown): string | null {
  const invoiceValue = firstNonEmpty(invoiceCode);
  const customerValue = firstNonEmpty(customerCode);
  if (!invoiceValue) return customerValue;
  if (invoiceValue === "SUBM70N" && customerValue && customerValue !== "SUBM70N") {
    return customerValue;
  }
  return invoiceValue;
}

export function hydrateInvoiceFiscalFields(row: Record<string, any>): HydratedInvoiceFiscalFields {
  return {
    customer_piva: firstNonEmpty(row.inv_customer_piva, row.cust_piva),
    customer_fiscal_code: firstNonEmpty(row.inv_customer_fiscal_code, row.cust_fiscal_code),
    customer_sdi_code: chooseSdiCode(row.inv_customer_sdi_code, row.cust_sdi_recipient_code),
    customer_pec: firstNonEmpty(row.inv_customer_pec, row.cust_pec_email),
    customer_address: firstNonEmpty(row.inv_customer_address, row.cust_delivery_address),
  };
}

export function deriveInvoiceHeaderLine(row: Record<string, any>): DerivedInvoiceHeaderLine {
  const amountCents = toNumber(row.amount_cents);
  const taxCents = toNumber(row.tax_cents);
  const subtotalCents = toNumber(row.subtotal_cents) || Math.max(0, amountCents - taxCents);
  const totalCents = amountCents || subtotalCents + taxCents;
  const taxRatePct = subtotalCents > 0
    ? Number(((taxCents * 100) / subtotalCents).toFixed(2))
    : 0;

  return {
    id: `INVL-${row.id}-HEADER`,
    invoice_id: String(row.id),
    sku: "",
    product_name: String(firstNonEmpty(row.notes) || `Invoice ${row.invoice_number || row.id}`).slice(0, 200),
    cases_delivered: 1,
    catch_weight_kg: 0,
    unit_price_cents: subtotalCents,
    discount_pct: 0,
    tax_rate_pct: taxRatePct,
    subtotal_cents: subtotalCents,
    tax_cents: taxCents,
    total_cents: totalCents,
    lot_batch: null,
  };
}

/**
 * Idempotent data repair for SQLite and Postgres. Only invoices with zero
 * stored lines receive a derived line; fiscal fields are copied, never guessed.
 */
export function backfillInvoiceSdiData(db: SdiBackfillDb): void {
  const rows = db.prepare(`
    SELECT i.id, i.invoice_number, i.subtotal_cents, i.tax_cents, i.amount_cents, i.notes,
           i.customer_piva AS inv_customer_piva,
           i.customer_fiscal_code AS inv_customer_fiscal_code,
           i.customer_sdi_code AS inv_customer_sdi_code,
           i.customer_pec AS inv_customer_pec,
           i.customer_address AS inv_customer_address,
           c.piva AS cust_piva,
           c.fiscal_code AS cust_fiscal_code,
           c.sdi_recipient_code AS cust_sdi_recipient_code,
           c.pec_email AS cust_pec_email,
           c.delivery_address AS cust_delivery_address
    FROM invoices i
    LEFT JOIN customers c ON c.id = i.customer_id
  `).all() as Array<Record<string, any>>;

  const insertLine = db.prepare(`
    INSERT OR IGNORE INTO invoice_lines (
      id, invoice_id, sku, product_name, cases_delivered, catch_weight_kg,
      unit_price_cents, discount_pct, tax_rate_pct, subtotal_cents, tax_cents,
      total_cents, lot_batch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateInvoice = db.prepare(`
    UPDATE invoices
    SET customer_piva = ?, customer_fiscal_code = ?, customer_sdi_code = ?,
        customer_pec = ?, customer_address = ?
    WHERE id = ?
  `);

  for (const row of rows) {
    const lineCount = Number(
      db.prepare("SELECT COUNT(*) AS c FROM invoice_lines WHERE invoice_id = ?").get(row.id)?.c ?? 0
    );
    if (lineCount === 0) {
      const line = deriveInvoiceHeaderLine(row);
      insertLine.run(
        line.id,
        line.invoice_id,
        line.sku,
        line.product_name,
        line.cases_delivered,
        line.catch_weight_kg,
        line.unit_price_cents,
        line.discount_pct,
        line.tax_rate_pct,
        line.subtotal_cents,
        line.tax_cents,
        line.total_cents,
        line.lot_batch
      );
    }

    const fiscal = hydrateInvoiceFiscalFields(row);
    updateInvoice.run(
      fiscal.customer_piva,
      fiscal.customer_fiscal_code,
      fiscal.customer_sdi_code,
      fiscal.customer_pec,
      fiscal.customer_address,
      row.id
    );
  }
}
