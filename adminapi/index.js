import { Pool } from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";

const allowedOrigin = "https://mickeyas2411-cell.github.io";
const jwks = createRemoteJWKSet(new URL(process.env.NEON_AUTH_JWKS_URL));
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 10000 });

function json(data, status = 200, origin = allowedOrigin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "authorization, content-type",
      "vary": "Origin",
      "cache-control": "no-store"
    }
  });
}

async function authenticate(request) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) throw new Error("unauthorized");
  const token = header.slice(7);
  const { payload } = await jwtVerify(token, jwks);
  if (!payload.sub || typeof payload.sub !== "string") throw new Error("unauthorized");
  const issuer = payload.iss;
  const expected = process.env.NEON_AUTH_BASE_URL;
  if (issuer && expected) {
    const accepted = new Set([new URL(expected).origin, expected.replace(/\/$/, "")]);
    if (!accepted.has(issuer)) throw new Error("unauthorized");
  }
  const result = await pool.query(
    "SELECT id, auth_user_id, username, full_name, email, role, is_active, parent_admin_id, can_create_admins, permissions FROM admin_users WHERE auth_user_id = $1 LIMIT 1",
    [payload.sub]
  );
  const admin = result.rows[0];
  if (!admin || !admin.is_active) throw new Error("forbidden");
  return admin;
}

function canViewOverview(admin) {
  if (admin.role === "master_admin") return true;
  const p = admin.permissions || {};
  return p.all === true || p.overview === true;
}

export default {
  async fetch(request) {
    const origin = request.headers.get("origin");
    if (origin && origin !== allowedOrigin) return new Response("Forbidden origin", { status: 403 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": allowedOrigin, "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "authorization, content-type", "vary": "Origin" } });
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    const path = new URL(request.url).pathname.replace(/\/$/, "") || "/";
    if (path === "/health") {
      try {
        await pool.query("SELECT 1");
        return json({ status: "ok", service: "Tilla Equb Admin API", database: "connected" });
      } catch (_error) {
        return json({ status: "error", service: "Tilla Equb Admin API", database: "unavailable" }, 503);
      }
    }
    try {
      const admin = await authenticate(request);
      if (path === "/admin/me") {
        return json({
          id: admin.id,
          username: admin.username,
          full_name: admin.full_name,
          email: admin.email,
          role: admin.role,
          is_active: admin.is_active,
          can_create_admins: admin.can_create_admins,
          permissions: admin.role === "master_admin" ? { all: true } : admin.permissions
        });
      }
      if (path === "/admin/overview") {
        if (!canViewOverview(admin)) return json({ error: "Permission denied" }, 403);
        const result = await pool.query(`
          SELECT
            (SELECT COUNT(*)::int FROM members) AS members_total,
            (SELECT COUNT(*)::int FROM members WHERE status = 'active') AS members_active,
            (SELECT COUNT(*)::int FROM equb_plans) AS plans_total,
            (SELECT COUNT(*)::int FROM equb_groups) AS groups_total,
            (SELECT COUNT(*)::int FROM equb_memberships WHERE status = 'active') AS memberships_active,
            (SELECT COUNT(*)::int FROM payment_records WHERE status = 'pending') AS payments_pending,
            (SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text FROM payment_records WHERE status = 'verified') AS payments_verified_total,
            (SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text FROM expenses) AS expenses_total,
            (SELECT COUNT(*)::int FROM draws) AS draws_total
        `);
        return json({ admin: { username: admin.username, role: admin.role }, overview: result.rows[0] });
      }
      return json({ error: "Not found" }, 404);
    } catch (error) {
      const message = error?.message === "forbidden" ? "Admin access is disabled" : "Unauthorized";
      const status = error?.message === "forbidden" ? 403 : 401;
      return json({ error: message }, status);
    }
  }
};
