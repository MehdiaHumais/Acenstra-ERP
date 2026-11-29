import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// This suite mutates orders and their warehouse dependencies. Use an isolated
// seeded SQLite database instead of the configured/live database.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascentra-order-delete-"));
process.env.SQLITE_DB_PATH = path.join(tmpDir, "test-order-delete.sqlite");
process.env.SEED_DEMO_DATA = "true";

import test from "node:test";
import assert from "node:assert/strict";
import type { AuthenticatedUser } from "@/server/security/auth";
import { getDb } from "@/server/db/connection";
import { createOrder, deleteOrder, listOrders } from "@/server/services/orders-warehouse.service";

const admin: AuthenticatedUser = {
  id: "USR-ADMIN-DELETE",
  email: "admin@ascentra.it",
  name: "Test Admin",
  role: "super_admin",
  roles: ["super_admin"],
  warehouse: "Milan Cold Hub",
  store_id: null,
  mfa_enabled: true
};

function count(table: string, column: string, value: string): number {
  const db = getDb();
  return (db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${column} = ?`).get(value) as { c: number }).c;
}

test("deleting an order removes NO ACTION pick/packing dependencies without a 500", () => {
  const db = getDb();
  const first = createOrder(admin, {
    customer: "Delete Dependency Probe A",
    customer_type: "restaurant",
    sku: "SKU-SAL-001",
    cases: 1,
    quantity_kg: 5,
    total_cents: 1000
  });
  const second = createOrder(admin, {
    customer: "Delete Dependency Probe B",
    customer_type: "restaurant",
    sku: "SKU-SAL-001",
    cases: 1,
    quantity_kg: 5,
    total_cents: 1000
  });

  const firstRow = db.prepare(`SELECT id, customer_id FROM sales_orders WHERE order_number = ?`).get(first.number) as { id: string; customer_id: string };
  const secondRow = db.prepare(`SELECT id, customer_id FROM sales_orders WHERE order_number = ?`).get(second.number) as { id: string; customer_id: string };

  const waveId = "WAVE-DELETE-PROBE";
  db.prepare(`
    INSERT INTO pick_waves (id, wave_number, warehouse, created_by)
    VALUES (?, 'WAVE-DELETE-PROBE', ?, ?)
  `).run(waveId, "Milan Cold Hub", admin.id);

  for (const [order, row] of [[first, firstRow], [second, secondRow]] as const) {
    db.prepare(`
      INSERT INTO pick_wave_orders (id, wave_id, order_id, order_number, customer_id, customer_name)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(`PWO-${order.number}`, waveId, row.id, order.number, row.customer_id, order.customer_name);
  }

  const taskId = `TASK-${first.number}`;
  db.prepare(`
    INSERT INTO pick_tasks (
      id, task_number, wave_id, wave_number, order_id, order_number, customer_id, customer_name,
      sku, product_name, requested_cases, allocated_lot, expiry_date, warehouse, zone, bin_code,
      barcode_sku, barcode_bin, barcode_lot
    ) VALUES (?, ?, ?, 'WAVE-DELETE-PROBE', ?, ?, ?, ?, 'SKU-SAL-001', 'Test salmon', 1,
      'LOT-DELETE-PROBE', '2030-01-01', ?, 'Chilled', 'A-01', 'SKU-SAL-001', 'A-01', 'LOT-DELETE-PROBE')
  `).run(taskId, taskId, waveId, firstRow.id, first.number, firstRow.customer_id, first.customer_name, "Milan Cold Hub");

  const packingId = `PACK-${first.number}`;
  db.prepare(`
    INSERT INTO packing_records (
      id, pack_number, wave_id, order_id, order_number, customer_id, customer_name, sscc_barcode, container_id, packed_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(packingId, packingId, waveId, firstRow.id, first.number, firstRow.customer_id, first.customer_name, `SSCC-${first.number}`, "CONT-1", admin.id);

  db.prepare(`
    INSERT INTO packing_record_items (id, packing_id, pick_task_id, sku, product_name, lot_batch, expiry_date, cases_packed, weight_kg)
    VALUES (?, ?, ?, 'SKU-SAL-001', 'Test salmon', 'LOT-DELETE-PROBE', '2030-01-01', 1, 5)
  `).run(`ITEM-${first.number}`, packingId, taskId);

  assert.doesNotThrow(() => deleteOrder(admin, first.number));

  assert.equal(count("sales_orders", "order_number", first.number), 0);
  assert.equal(count("pick_wave_orders", "order_number", first.number), 0);
  assert.equal(count("pick_tasks", "order_number", first.number), 0);
  assert.equal(count("packing_records", "order_number", first.number), 0);
  assert.equal(count("packing_record_items", "pick_task_id", taskId), 0);
  // The wave still has the second order, so it must survive.
  assert.equal(count("pick_waves", "id", waveId), 1);
  assert.ok(listOrders(admin).some((o) => o.number === second.number));

  assert.doesNotThrow(() => deleteOrder(admin, second.number));
  // No orders/tasks remain in the wave, so the empty wave is cleaned up too.
  assert.equal(count("pick_waves", "id", waveId), 0);
});
