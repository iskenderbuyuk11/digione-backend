export const statusSql =
  "CASE WHEN s.status<>'active' THEN s.status WHEN s.expires_at<=now() THEN 'expired' WHEN s.expires_at<=now()+interval '7 days' THEN 'expiring' ELSE 'active' END";
function search(query) {
  return (
    "%" +
    String(query.q || "")
      .trim()
      .slice(0, 200)
      .replace(/[\\%_]/g, "\\$&") +
    "%"
  );
}
export function subscriptionFilters(query) {
  const values = [search(query)];
  let where = `(s.name ILIKE $1 OR s.variant_name ILIKE $1 OR s.id::text ILIKE $1 OR c.name ILIKE $1 OR c.email ILIKE $1 OR c.public_id::text ILIKE $1)`;
  if (query.status)
    where += ` AND (${statusSql})=$${values.push(String(query.status))}`;
  return { where, values };
}
export function giftFilters(query) {
  const values = [search(query)];
  let where = `(o.number::text ILIKE $1 OR ('DGN-'||o.number) ILIKE $1 OR g.id::text ILIKE $1 OR s.name ILIKE $1 OR s.email ILIKE $1 OR s.public_id::text ILIKE $1 OR r.name ILIKE $1 OR r.email ILIKE $1 OR r.public_id::text ILIKE $1 OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.name ILIKE $1))`;
  if (query.status)
    where += ` AND g.status=$${values.push(String(query.status))}`;
  if (query.mode) where += ` AND g.mode=$${values.push(String(query.mode))}`;
  if (query.direction === "sent") where += " AND g.ready_at IS NOT NULL";
  if (query.direction === "received") where += " AND g.claimed_at IS NOT NULL";
  return { where, values };
}
