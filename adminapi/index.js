import { Pool } from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";

const allowedOrigin = "https://mickeyas2411-cell.github.io";
const jwks = createRemoteJWKSet(new URL(process.env.NEON_AUTH_JWKS_URL));
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 10000 });

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": allowedOrigin,
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "vary": "Origin", "cache-control": "no-store"
  }});
}

async function authenticate(request) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) throw new Error("unauthorized");
  const { payload } = await jwtVerify(header.slice(7), jwks);
  if (!payload.sub || typeof payload.sub !== "string") throw new Error("unauthorized");
  const expected = process.env.NEON_AUTH_BASE_URL;
  if (payload.iss && expected) {
    const accepted = new Set([new URL(expected).origin, expected.replace(/\/$/, "")]);
    if (!accepted.has(payload.iss)) throw new Error("unauthorized");
  }
  const result = await pool.query(
    "SELECT id, auth_user_id, username, full_name, email, role, is_active, parent_admin_id, can_create_admins, permissions FROM admin_users WHERE auth_user_id = $1 LIMIT 1",
    [payload.sub]
  );
  const admin = result.rows[0];
  if (!admin || !admin.is_active) throw new Error("forbidden");
  return admin;
}

function hasPermission(admin, key) {
  if (admin.role === "master_admin") return true;
  const p = admin.permissions || {};
  return p.all === true || p[key] === true;
}

async function audit(admin, action, entityId, details) {
  await pool.query(
    "INSERT INTO audit_logs (actor_admin_id, action, entity_type, entity_id, details) VALUES ($1,$2,'equb_plan',$3,$4::jsonb)",
    [admin.id, action, entityId == null ? null : String(entityId), JSON.stringify(details || {})]
  );
}

function validAmount(v) {
  return v === null || v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= 0);
}
function validInteger(v) {
  return v === null || v === undefined || (Number.isInteger(v) && v >= 1);
}

export default {
  async fetch(request) {
    const origin = request.headers.get("origin");
    if (origin && origin !== allowedOrigin) return new Response("Forbidden origin", { status: 403 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: {
      "access-control-allow-origin": allowedOrigin,
      "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
      "access-control-allow-headers": "authorization, content-type", "vary": "Origin"
    }});

    const path = new URL(request.url).pathname.replace(/\/$/, "") || "/";
    if (path === "/health" && request.method === "GET") {
      try { await pool.query("SELECT 1"); return json({ status: "ok", service: "Tilla Equb Admin API", database: "connected" }); }
      catch { return json({ status: "error", service: "Tilla Equb Admin API", database: "unavailable" }, 503); }
    }
    if (!["GET", "POST", "PATCH", "DELETE"].includes(request.method)) return json({ error: "Method not allowed" }, 405);

    try {
      const admin = await authenticate(request);

      if (path === "/admin/me" && request.method === "GET") {
        return json({ admin: {
          id: admin.id, username: admin.username, full_name: admin.full_name, email: admin.email,
          role: admin.role, is_active: admin.is_active, can_create_admins: admin.can_create_admins,
          permissions: admin.role === "master_admin" ? { all: true } : admin.permissions
        }});
      }

      if (path === "/admin/overview" && request.method === "GET") {
        if (!hasPermission(admin, "overview")) return json({ error: "Permission denied" }, 403);
        const result = await pool.query(
          "SELECT " +
          "(SELECT COUNT(*)::int FROM members) AS members_total, " +
          "(SELECT COUNT(*)::int FROM members WHERE status = 'active') AS members_active, " +
          "(SELECT COUNT(*)::int FROM equb_plans) AS plans_total, " +
          "(SELECT COUNT(*)::int FROM equb_groups) AS groups_total, " +
          "(SELECT COUNT(*)::int FROM equb_memberships WHERE status = 'active') AS memberships_active, " +
          "(SELECT COUNT(*)::int FROM payment_records WHERE status = 'pending') AS payments_pending, " +
          "(SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text FROM payment_records WHERE status = 'verified') AS payments_verified_total, " +
          "(SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text FROM expenses) AS expenses_total, " +
          "(SELECT COUNT(*)::int FROM draws) AS draws_total"
        );
        return json({ admin: { username: admin.username, role: admin.role }, overview: result.rows[0] });
      }

      if (path === "/admin/plans" && request.method === "GET") {
        if (!hasPermission(admin, "plans")) return json({ error: "Permission denied" }, 403);
        const result = await pool.query("SELECT id,code,name,name_am,category,contribution_amount,interval_days,duration_days,payout_amount,description,is_active,created_at,updated_at FROM equb_plans ORDER BY category,created_at");
        return json({ plans: result.rows });
      }

      if (path === "/admin/plans" && request.method === "POST") {
        if (!hasPermission(admin, "plans")) return json({ error: "Permission denied" }, 403);
        const body = await request.json();
        const { code, name, name_am, category, contribution_amount, interval_days, duration_days, payout_amount, description } = body;
        if (![code,name,name_am].every(v => typeof v === "string" && v.trim()) ||
            !["regular","item","special"].includes(category) ||
            !validAmount(contribution_amount) || !validAmount(payout_amount) ||
            !validInteger(interval_days) || !validInteger(duration_days)) return json({ error: "Invalid plan fields" }, 400);
        const result = await pool.query(
          "INSERT INTO equb_plans (code,name,name_am,category,contribution_amount,interval_days,duration_days,payout_amount,description) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,code,name,name_am,category,contribution_amount,interval_days,duration_days,payout_amount,description,is_active,created_at,updated_at",
          [code.trim(),name.trim(),name_am.trim(),category,contribution_amount ?? null,interval_days ?? null,duration_days ?? null,payout_amount ?? null,typeof description === "string" ? description.trim() : null]
        );
        await audit(admin,"plan_created",result.rows[0].id,{code:result.rows[0].code,category});
        return json({ plan: result.rows[0] }, 201);
      }

      const match = path.match(/^\/admin\/plans\/([0-9a-f-]{36})$/i);
      if (match && request.method === "PATCH") {
        if (!hasPermission(admin, "plans")) return json({ error: "Permission denied" }, 403);
        const body = await request.json();
        const allowed = ["name","name_am","category","contribution_amount","interval_days","duration_days","payout_amount","description","is_active"];
        const keys = Object.keys(body).filter(k => allowed.includes(k));
        if (!keys.length || Object.keys(body).some(k => !allowed.includes(k))) return json({ error: "No valid plan fields supplied" }, 400);
        if (body.category !== undefined && !["regular","item","special"].includes(body.category)) return json({ error: "Invalid category" }, 400);
        for (const k of ["contribution_amount","payout_amount"]) if (body[k] !== undefined && !validAmount(body[k])) return json({ error: "Invalid amount" }, 400);
        for (const k of ["interval_days","duration_days"]) if (body[k] !== undefined && !validInteger(body[k])) return json({ error: "Invalid day value" }, 400);
        for (const k of ["name","name_am"]) if (body[k] !== undefined && (typeof body[k] !== "string" || !body[k].trim())) return json({ error: "Invalid name" }, 400);
        if (body.is_active !== undefined && typeof body.is_active !== "boolean") return json({ error: "Invalid active status" }, 400);
        const setters = keys.map((k,i) => '"' + k + '" = $' + (i+1));
        const values = keys.map(k => typeof body[k] === "string" ? body[k].trim() : body[k]);
        values.push(match[1]);
        const result = await pool.query(
          "UPDATE equb_plans SET " + setters.join(", ") + ", updated_at = now() WHERE id = $" + values.length +
          " RETURNING id,code,name,name_am,category,contribution_amount,interval_days,duration_days,payout_amount,description,is_active,created_at,updated_at",
          values
        );
        if (!result.rowCount) return json({ error: "Plan not found" }, 404);
        await audit(admin,"plan_updated",match[1],{fields:keys});
        return json({ plan: result.rows[0] });
      }

      if (match && request.method === "DELETE") {
        if (!hasPermission(admin, "plans")) return json({ error: "Permission denied" }, 403);
        const result = await pool.query("UPDATE equb_plans SET is_active=false,updated_at=now() WHERE id=$1 AND is_active=true RETURNING id,code",[match[1]]);
        if (!result.rowCount) return json({ error: "Active plan not found" }, 404);
        await audit(admin,"plan_deactivated",match[1],{code:result.rows[0].code});
        return json({ success: true, plan_id: match[1], is_active: false });
      }

      return json({ error: "Not found" }, 404);
    } catch (error) {
      if (error?.message === "unauthorized") return json({ error: "Unauthorized" }, 401);
      if (error?.message === "forbidden") return json({ error: "Admin access is disabled" }, 403);
      if (error?.code === "23505") return json({ error: "A plan with this code already exists" }, 409);
      return json({ error: "Internal server error" }, 500);
    }
  }
};