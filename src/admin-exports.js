import { Router } from "express";
import { moduleMap, can } from "./modules.js";
import { audit, fail } from "./db.js";
import { orderFilters } from "./order-workspace.js";
import {
  giftFilters,
  subscriptionFilters,
  statusSql,
} from "./sales-filters.js";
import { catalogFilters, catalogStock } from "./catalog-workspace.js";
import { exportQuery, sendTable } from "./table-export.js";

export const adminExports = Router();
const id = ["id", "ID", "text", 42],
  created = ["created_at", "Yaradılma tarixi", "date"],
  status = ["status", "Status", "status", 26],
  total = ["total_cents", "Ümumi məbləğ", "cents", 20, true],
  customer = [
    ["name", "Müştəri", "text", 29],
    ["email", "E-poçt", "text", 35],
  ],
  publicId = ["public_id", "İstifadəçi ID-si"],
  number = ["number", "Sifariş nömrəsi"],
  product = ["product", "Məhsul", "text", 42],
  prices = [
    ["subtotal_cents", "Ara cəm", "cents", 20, true],
    ["discount_cents", "Endirim", "cents", 20, true],
    ["bonus_spent", "Xərclənən bonus", "number", 20, true],
    total,
  ];
const items =
  "(SELECT string_agg(i.name||' × '||i.quantity, ', ' ORDER BY i.id) FROM order_items i WHERE i.order_id=o.id) product";
const text = (v) => String(v || "").slice(0, 200);
function entitySource(module, query) {
  const key = module.id,
    product = key === "products",
    catalog = ["categories", "subcategories", "products"].includes(key);
  const sort = new Map([
    ["position", "e.position,e.created_at"],
    ["newest", "e.created_at DESC"],
    ["oldest", "e.created_at"],
    ["name", "coalesce(e.data->>'name',e.data->>'title','')"],
    ["updated", "e.updated_at DESC"],
  ]);
  const { where, values, order } = catalog
    ? catalogFilters(key, query)
    : {
        where: `e.collection=$1 AND e.deleted_at IS NULL AND (e.data->>'name' ILIKE $2 OR e.data->>'title' ILIKE $2 OR e.data->>'question' ILIKE $2 OR e.data->>'text' ILIKE $2 OR e.data->>'subject' ILIKE $2 OR e.data->>'message' ILIKE $2 OR e.data->>'code' ILIKE $2 OR $2='%%') AND ($3='' OR e.data->>'status'=$3 OR e.data->>'active'=$3) AND ($4='' OR e.data->>'categoryId'=$4) AND ($5='' OR e.data->>'rating'=$5)`,
        values: [
          key,
          "%" + text(query.q) + "%",
          text(query.status),
          text(query.categoryId),
          /^[1-5]$/.test(query.rating || "") ? query.rating : "",
        ],
        order: (sort.get(query.sort) || sort.get("position")) + ",e.id",
      };
  const types = {
    boolean: "bool",
    integer: "number",
    money: "money",
    date: "date",
  };
  const fields = Array.from(
    new Map(module.fields.map((f) => [f.key, f])).values(),
  );
  const columns = fields.map((f) => [
    f.key,
    f.label,
    ["active", "status"].includes(f.key)
      ? "status"
      : f.key === "value"
        ? "discount"
        : types[f.type] || "text",
    ["text", "textarea", "rich", "image", "variants"].includes(f.type)
      ? 32
      : 20,
  ]);
  if (product)
    columns.splice(1, 0, [
      "available",
      "Satışa hazır stok",
      "number",
      22,
      true,
    ]);
  return {
    id: "e.id",
    columns: [
      id,
      ...columns,
      created,
      ["updated_at", "Yenilənmə tarixi", "date"],
    ],
    sql:
      "SELECT e.id,e.data,e.created_at,e.updated_at" +
      (product ? ", " + catalogStock + " available" : "") +
      " FROM entities e WHERE " +
      where,
    values,
    order,
    map: ({ data, ...row }) => ({ ...data, ...row }),
  };
}
function source(module, query, admin) {
  const q = "%" + text(query.q) + "%";
  switch (module.id) {
    case "orders": {
      const { where, values } = orderFilters(query);
      const sort = new Map([
        ["oldest", "o.created_at"],
        ["high", "o.total_cents DESC"],
        ["low", "o.total_cents"],
      ]);
      return {
        id: "o.id",
        columns: [
          number,
          status,
          created,
          ...customer,
          publicId,
          product,
          ["payment_status", "Ödəniş statusu", "status"],
          ["payment_method", "Ödəniş üsulu"],
          ...prices,
          id,
        ],
        sql: `SELECT o.id,'DGN-'||o.number number,o.status,o.created_at,c.name,c.email,c.public_id,${items},o.payment_status,o.payment_method,o.subtotal_cents,o.discount_cents,o.bonus_spent,o.total_cents FROM confirmed_orders o JOIN customers c ON c.id=o.customer_id WHERE ${where}`,
        values,
        order: (sort.get(query.sort) || "o.created_at DESC") + ",o.id",
      };
    }
    case "payments":
      return {
        id: "p.id",
        columns: [
          ["verified_at", "Təsdiq tarixi", "date"],
          number,
          ["provider", "Provayder"],
          ["reference", "İstinad", "text", 36],
          status,
          ["amount_cents", "Məbləğ", "cents"],
          ["fee_cents", "Komissiya", "cents", 20, true],
          ["net", "Xalis məbləğ", "cents", 20, true],
          id,
        ],
        sql: `SELECT p.id,p.verified_at,'DGN-'||o.number number,p.provider,p.reference,p.status,p.amount_cents,p.fee_cents,(CASE WHEN p.status='paid' THEN p.amount_cents ELSE -p.amount_cents END)-coalesce(p.fee_cents,0) net FROM payments p JOIN orders o ON o.id=p.order_id WHERE (p.reference ILIKE $1 OR p.provider ILIKE $1 OR o.number::text ILIKE $1) AND ($2='' OR p.status=$2)`,
        values: [q, text(query.status)],
        order: "p.verified_at DESC,p.id",
      };
    case "customers":
      return {
        id: "c.id",
        columns: [
          publicId,
          ...customer,
          ["phone", "Telefon"],
          ["active", "Status", "status"],
          ["order_count", "Sifariş sayı", "number", 20, true],
          ["spending", "Ödənilib", "cents", 20, true],
          ["bonus_balance", "Bonus qalığı", "number"],
          ["wallet", "Balans", "cents", 20, true],
          created,
          id,
        ],
        sql: `SELECT c.id,c.public_id,c.name,c.email,c.phone,c.active,c.created_at,(SELECT count(*) FROM confirmed_orders o WHERE o.customer_id=c.id) order_count,(SELECT coalesce(sum(o.total_cents),0) FROM confirmed_orders o WHERE o.customer_id=c.id AND o.payment_status='paid') spending,(SELECT coalesce(sum(amount),0) FROM bonus_ledger l WHERE l.customer_id=c.id) bonus_balance,(SELECT coalesce(sum(amount_cents),0) FROM customer_wallet_ledger l WHERE l.customer_id=c.id) wallet FROM current_customers c WHERE (c.name ILIKE $1 OR c.email ILIKE $1 OR c.public_id::text ILIKE $1)`,
        values: [q],
        order: "c.created_at DESC,c.id",
      };
    case "gifts": {
      const { where, values } = giftFilters(query);
      return {
        id: "g.id",
        columns: [
          number,
          created,
          status,
          ["mode", "Üsul"],
          ["sender", "Göndərən"],
          ["sender_id", "Göndərən ID-si"],
          ["sender_email", "Göndərənin e-poçtu", "text", 35],
          ["recipient", "Qəbul edən"],
          ["recipient_id", "Qəbul edənin ID-si"],
          ["recipient_email", "Qəbul edənin e-poçtu", "text", 35],
          product,
          total,
          ["ready_at", "Göndərilib", "date"],
          ["claimed_at", "Qəbul edilib", "date"],
          id,
        ],
        sql: `SELECT g.id,'DGN-'||o.number number,g.created_at,g.status,CASE WHEN g.mode='account' THEN 'Hesab' ELSE 'Keçid' END "mode",s.name sender,s.public_id sender_id,s.email sender_email,r.name recipient,r.public_id recipient_id,r.email recipient_email,${items},o.total_cents,g.ready_at,g.claimed_at FROM order_gifts g JOIN confirmed_orders o ON o.id=g.order_id JOIN customers s ON s.id=g.sender_id LEFT JOIN customers r ON r.id=g.recipient_id WHERE ${where}`,
        values,
        order: "g.created_at DESC,g.id",
      };
    }
    case "product-subscriptions": {
      const { where, values } = subscriptionFilters(query);
      return {
        id: "s.id",
        columns: [
          product,
          ["variant_name", "Variant"],
          status,
          ...customer,
          publicId,
          ["started_at", "Başlama tarixi", "date"],
          ["expires_at", "Bitmə tarixi", "date"],
          ["renewal_cents", "Yenilənmə qiyməti", "cents"],
          id,
        ],
        sql: `SELECT s.id,s.name product,s.variant_name,${statusSql} status,c.name,c.email,c.public_id,s.started_at,s.expires_at,s.renewal_cents FROM product_subscriptions s JOIN customers c ON c.id=s.customer_id WHERE ${where}`,
        values,
        order: "s.expires_at,s.id",
      };
    }
    case "audit":
      return {
        id: "a.id",
        columns: [
          created,
          ["actor_name", "Administrator"],
          ["action", "Əməliyyat"],
          ["resource", "Bölmə"],
          ["record_id", "Qeyd ID-si", "text", 42],
          id,
        ],
        sql: "SELECT a.id,a.created_at,a.actor_name,a.action,a.resource,a.record_id FROM audit_logs a WHERE (a.actor_name ILIKE $1 OR a.action ILIKE $1 OR a.resource ILIKE $1)",
        values: [q],
        order: "a.id DESC",
      };
    case "notifications":
      return {
        id: "n.id",
        columns: [
          created,
          ["title", "Başlıq", "text", 36],
          ["message", "Mətn", "text", 55],
          ["seen_at", "Oxunma tarixi", "date"],
          id,
        ],
        sql: "SELECT n.id,n.created_at,n.title,n.message,coalesce(n.read_at,r.read_at) seen_at FROM notifications n LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.admin_id=$1 WHERE n.customer_id IS NULL AND (n.admin_id IS NULL OR n.admin_id=$1) AND (n.title ILIKE $2 OR n.message ILIKE $2)",
        values: [admin.id, q],
        order: "n.created_at DESC,n.id",
      };
    case "demo-orders":
      return {
        id: "d.id",
        columns: [
          number,
          created,
          status,
          ...customer,
          product,
          ["quantity", "Miqdar", "number"],
          total,
          id,
        ],
        sql: `SELECT d.id,'DMO-'||d.number number,d.created_at,d.status,c.name,c.email,d.product_name product,d.quantity,d.total_cents FROM demo_orders d LEFT JOIN customers c ON c.id=d.customer_id WHERE (d.number::text ILIKE $1 OR d.product_name ILIKE $1 OR coalesce(d.game_account->>'playerId','') ILIKE $1 OR coalesce(c.name,'') ILIKE $1 OR coalesce(c.email,'') ILIKE $1)`,
        values: [q.replace(/^%DMO-/i, "%")],
        order: "d.created_at DESC,d.id",
      };
    case "sandbox-payments":
      return {
        id: "s.id",
        columns: [
          ["number", "Ödəniş nömrəsi"],
          created,
          status,
          ...customer,
          ...prices,
          id,
        ],
        sql: `SELECT s.id,'TST-'||s.number number,s.created_at,s.status,c.name,c.email,s.subtotal_cents,s.discount_cents,s.bonus_spent,s.total_cents FROM sandbox_payments s JOIN customers c ON c.id=s.customer_id WHERE (s.number::text ILIKE $1 OR c.name ILIKE $1 OR c.email ILIKE $1)`,
        values: [q.replace(/^%TST-/i, "%")],
        order: "s.created_at DESC,s.id",
      };
    default:
      if (!module.fields.length || module.singleton)
        fail(404, "Bu bölmə üçün ixrac yoxdur.");
      return entitySource(module, query);
  }
}
async function exportCollection(req, res) {
  const module = moduleMap.get(req.params.collection);
  if (!module) fail(404, "Bölmə tapılmadı.");
  if (!can(req.admin, module.id, "read"))
    fail(403, "İxrac səlahiyyəti yoxdur.");
  const options = exportQuery(
    req.method === "POST"
      ? { format: req.body?.format, scope: "selected", id: req.body?.id }
      : req.query,
  );
  const table = source(module, options.filters, req.admin);
  return sendTable(
    res,
    options,
    { ...table, file: module.id },
    (client, details) =>
      audit(client, req.admin, "exported", module.id, "", details),
  );
}
adminExports.get("/:collection", exportCollection);
adminExports.post("/:collection", exportCollection);
