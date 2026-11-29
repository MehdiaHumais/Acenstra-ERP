import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascentra-finance-sdi-test-"));
const tmpDbPath = path.join(tmpDir, "test-finance-sdi.sqlite");
process.env.SQLITE_DB_PATH = tmpDbPath;
process.env.SEED_DEMO_DATA = "true";

import { getDb } from "@/server/db/connection";
import type { AuthenticatedUser } from "@/server/security/auth";
import {
  generateFatturaPaXml,
  generateInvoiceXml,
  resubmitInvoiceToSdi,
  validateInvoiceForSdi,
} from "@/server/services/sdi-einvoice.service";

describe("Finance SDI hydration and validation", () => {
  let actor: AuthenticatedUser;

  before(async () => {
    (global as any).__ascentraDbInstance = undefined;
    getDb();
    actor = {
      id: "USR-FIN-01",
      email: "marco.finance@ascentra.it",
      name: "Marco Ferrari",
      role: "finance",
      roles: ["finance"],
      store_id: null,
      warehouse: "Milan Cold Hub",
      mfa_enabled: false,
    } as AuthenticatedUser;
  });

  after(() => {
    try {
      if (fs.existsSync(tmpDbPath)) fs.unlinkSync(tmpDbPath);
      if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  it("hydrates a header-only invoice from the customer master and derives one matching line", () => {
    const validation = validateInvoiceForSdi("INV-2026-8401");
    assert.deepEqual(
      validation.errors.map((e) => e.code),
      [],
      "STR-MIL-01 has real fiscal data; the legacy invoice should validate"
    );

    const xml = generateFatturaPaXml("INV-2026-8401");
    assert.match(xml, /<DettaglioLinee>/);
    assert.match(xml, /07812900963/);
    assert.match(xml, /Via Fiori Chiari 14, 20121 Milano MI/);
    assert.doesNotMatch(xml, /00000000000/);
    assert.doesNotMatch(xml, /Via Roma 1/);
    assert.match(xml, /<AliquotaIVA>5\.81<\/AliquotaIVA>/);
    assert.match(xml, /<ImportoTotaleDocumento>2804\.00<\/ImportoTotaleDocumento>/);
  });

  it("persists hydrated fiscal fields and the derived line when XML is generated", () => {
    const db = getDb();
    const result = generateInvoiceXml(actor, "INV-2026-8415");
    assert.equal(result.validation.isValid, true);

    const invoice = db.prepare("SELECT * FROM invoices WHERE id = ?").get("INV-2026-8415") as any;
    assert.equal(invoice.customer_piva, "07812900963");
    assert.equal(invoice.customer_fiscal_code, "07812900963");
    assert.equal(invoice.customer_sdi_code, "SUBM70N");
    assert.ok(invoice.xml_content);

    const lines = db
      .prepare("SELECT * FROM invoice_lines WHERE invoice_id = ?")
      .all("INV-2026-8415") as any[];
    assert.equal(lines.length, 1);
    assert.equal(Number(lines[0].subtotal_cents), Number(invoice.subtotal_cents));
    assert.equal(Number(lines[0].tax_cents), Number(invoice.tax_cents));
    assert.equal(Number(lines[0].total_cents), Number(invoice.amount_cents));
  });

  it("still fails 00404 when no fiscal identifier exists anywhere, without inventing one", () => {
    const validation = validateInvoiceForSdi("INV-2026-8405");
    assert.deepEqual(
      validation.errors.map((e) => e.code),
      ["00404"]
    );

    const xml = generateFatturaPaXml("INV-2026-8405");
    assert.match(xml, /<DettaglioLinee>/);
    assert.doesNotMatch(xml, /00000000000/);
  });

  it("resubmits a corrected invoice with real fiscal data and succeeds", async () => {
    const result = await resubmitInvoiceToSdi("INV-2026-8405", actor, {
      customer_piva: "01255720169",
      customer_fiscal_code: "01255720169",
      customer_sdi_code: "M5UXCR1",
      customer_pec: "bottega.navigli@pec.it",
    });
    assert.equal(result.status, "delivered");

    const db = getDb();
    const tx = db.prepare("SELECT * FROM sdi_transmissions WHERE id = ?").get(result.transmission_id) as any;
    assert.equal(tx.sdi_notification_type, "RC_RicevutaConsegna");
    const invoice = db.prepare("SELECT * FROM invoices WHERE id = ?").get("INV-2026-8405") as any;
    assert.equal(invoice.customer_piva, "01255720169");
    assert.equal(Number(invoice.sdi_version), 2);
  });
});
