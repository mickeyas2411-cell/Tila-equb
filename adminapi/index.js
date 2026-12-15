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

    if (path === "/auth/lookup" && request.method === "POST") {
      try {
        const body = await request.json();
        const username = typeof body.username === "string" ? body.username.trim() : "";
        if (!username) return json({ error: "Invalid login" }, 400);
        const result = await pool.query("SELECT email FROM admin_users WHERE lower(username)=lower($1) AND is_active=true LIMIT 1", [username]);
        if (!result.rowCount) return json({ error: "Invalid login" }, 404);
        return json({ email: result.rows[0].email });
      } catch { return json({ error: "Invalid login" }, 400); }
    }

    try {
      const admin = await authenticate(request);

      if (path === "/admin/me" && request.method === "GET") {
        return json({ admin: {
          id: admin.id, username: admin.username, full_name: admin.full_name, email: admin.email,
          role: admin.role, is_active: admin.is_active, can_create_admins: admin.can_create_admins,
          permissions: admin.role === "master_admin" ? { all: true } : admin.permissions
        }});
      }

      if (path === "/admin/admins" && request.method === "GET") {
        if (admin.role !== "master_admin" && !(admin.role === "main_admin" && admin.can_create_admins && hasPermission(admin, "admins"))) return json({ error: "Permission denied" }, 403);
        const params = admin.role === "master_admin" ? [] : [admin.id];
        const where = admin.role === "master_admin" ? "" : "WHERE parent_admin_id=$1";
        const result = await pool.query(
          "SELECT id,username,full_name,email,role,is_active,parent_admin_id,can_create_admins,permissions,created_at FROM admin_users " + where + " ORDER BY created_at DESC",
          params
        );
        return json({ admins: result.rows });
      }

      if (path === "/admin/admins" && request.method === "POST") {
        const body = await request.json();
        const canManage = admin.role === "master_admin" || (admin.role === "main_admin" && admin.can_create_admins && hasPermission(admin, "admins"));
        if (!canManage) return json({ error: "Permission denied" }, 403);
        const { auth_user_id, username, full_name, email, role, permissions, can_create_admins } = body;
        if (![auth_user_id,username,full_name,email].every(v => typeof v === "string" && v.trim()) ||
            !["main_admin","sub_admin"].includes(role)) return json({ error: "Invalid admin fields" }, 400);
        if (admin.role === "main_admin" && role !== "sub_admin") return json({ error: "Main Admin can only create Sub Admin" }, 403);
        const authRecord = await pool.query('SELECT id FROM neon_auth."user" WHERE id=$1 AND lower(email)=lower($2) AND COALESCE(banned,false)=false LIMIT 1',[auth_user_id.trim(),email.trim()]);
        if (!authRecord.rowCount) return json({ error: "Auth user and email do not match" }, 400);
        const existingAdmin = await pool.query("SELECT 1 FROM admin_users WHERE lower(username)=lower($1) OR lower(email)=lower($2) OR auth_user_id=$3 LIMIT 1",[username.trim(),email.trim(),auth_user_id.trim()]);
        if (existingAdmin.rowCount) return json({ error: "Username or email is already assigned to an admin" }, 409);
        let parentId = null;
        if (role === "main_admin") {
          if (admin.role !== "master_admin") return json({ error: "Only Master Admin can create Main Admin" }, 403);
          parentId = admin.id;
        } else if (admin.role === "main_admin") {
          parentId = admin.id;
        } else if (body.parent_admin_id) {
          const parent = await pool.query("SELECT id,role FROM admin_users WHERE id=$1 AND is_active=true",[body.parent_admin_id]);
          if (!parent.rowCount || parent.rows[0].role !== "main_admin") return json({ error: "Choose an active Main Admin" }, 400);
          parentId = parent.rows[0].id;
        }
        const allowedKeys = ["overview","plans","members","payments","draws","reports","admins","settings"];
        const requested = permissions && typeof permissions === "object" && !Array.isArray(permissions) ? permissions : {};
        const cleanPermissions = {};
        for (const key of allowedKeys) cleanPermissions[key] = requested[key] === true;
        if (admin.role === "main_admin") {
          for (const key of allowedKeys) if (cleanPermissions[key] && !hasPermission(admin,key)) return json({ error: "Cannot grant a permission you do not have" }, 403);
          cleanPermissions.admins = false;
        }
        const result = await pool.query(
          "INSERT INTO admin_users (auth_user_id,username,full_name,email,role,is_active,parent_admin_id,can_create_admins,permissions) VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8::jsonb) RETURNING id,username,full_name,email,role,is_active,parent_admin_id,can_create_admins,permissions,created_at",
          [auth_user_id.trim(),username.trim(),full_name.trim(),email.trim().toLowerCase(),role,parentId,admin.role==="master_admin" && role==="main_admin" && can_create_admins===true,JSON.stringify(cleanPermissions)]
        );
        await pool.query("INSERT INTO audit_logs (actor_admin_id,action,entity_type,entity_id,details) VALUES ($1,'admin_created','admin_user',$2,$3::jsonb)",[admin.id,result.rows[0].id,JSON.stringify({username:username.trim(),role})]);
        return json({ admin: result.rows[0] }, 201);
      }

      const adminMatch = path.match(/^\/admin\/admins\/([0-9a-f-]{36})$/i);
      if (adminMatch && request.method === "PATCH") {
        const target = await pool.query("SELECT id,role,parent_admin_id FROM admin_users WHERE id=$1",[adminMatch[1]]);
        if (!target.rowCount) return json({ error: "Admin not found" }, 404);
        const row = target.rows[0];
        const isMaster = admin.role === "master_admin";
        const managesChild = admin.role === "main_admin" && admin.can_create_admins && hasPermission(admin,"admins") && row.role === "sub_admin" && row.parent_admin_id === admin.id;
        if (!isMaster && !managesChild) return json({ error: "Permission denied" }, 403);
        if (row.role === "master_admin") return json({ error: "Master Admin cannot be changed here" }, 403);
        const body = await request.json();
        const sets = [], vals = [];
        if (typeof body.is_active === "boolean") { vals.push(body.is_active); sets.push("is_active=$"+vals.length); }
        if (isMaster && typeof body.can_create_admins === "boolean" && row.role === "main_admin") { vals.push(body.can_create_admins); sets.push("can_create_admins=$"+vals.length); }
        if (isMaster && body.permissions && typeof body.permissions === "object" && !Array.isArray(body.permissions)) {
          const keys=["overview","plans","members","payments","draws","reports","admins","settings"];
          const clean={}; for (const key of keys) clean[key]=body.permissions[key]===true;
          vals.push(JSON.stringify(clean)); sets.push("permissions=$"+vals.length+"::jsonb");
        }
        if (!sets.length) return json({ error: "No permitted changes supplied" }, 400);
        vals.push(adminMatch[1]);
        const updated=await pool.query("UPDATE admin_users SET "+sets.join(", ")+",updated_at=now() WHERE id=$"+vals.length+" RETURNING id,username,full_name,email,role,is_active,parent_admin_id,can_create_admins,permissions",vals);
        await pool.query("INSERT INTO audit_logs (actor_admin_id,action,entity_type,entity_id,details) VALUES ($1,'admin_updated','admin_user',$2,$3::jsonb)",[admin.id,adminMatch[1],JSON.stringify({fields:Object.keys(body)})]);
        return json({ admin: updated.rows[0] });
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


      // Members management — authenticated and permission-scoped.
      if (path === "/admin/members" && request.method === "GET") {
        if (!hasPermission(admin,"members")) return json({error:"Permission denied"},403);
        const params = new URL(request.url).searchParams;
        const q=(params.get("q")||"").trim().slice(0,120);
        const status=params.get("status")||"";
        if(status && !["pending","active","suspended","closed"].includes(status)) return json({error:"Invalid status"},400);
        const page=Math.max(1,Math.min(100000,parseInt(params.get("page")||"1",10)||1));
        const limit=25;
        const values=[q,status];
        const where=" WHERE ($1='' OR strpos(lower(full_name),lower($1))>0 OR strpos(lower(member_no),lower($1))>0 OR strpos(phone,$1)>0) AND ($2='' OR status=$2)";
        const count=await pool.query("SELECT count(*)::int AS total FROM members"+where,values);
        const rows=await pool.query("SELECT id,member_no,full_name,phone,email,status,created_at,updated_at FROM members"+where+" ORDER BY created_at DESC,id LIMIT $3 OFFSET $4",[...values,limit,(page-1)*limit]);
        return json({members:rows.rows,total:count.rows[0].total,page,limit});
      }
      const memberMatch=path.match(/^\/admin\/members\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
      if(memberMatch && request.method==="PATCH"){
        if(!hasPermission(admin,"members")) return json({error:"Permission denied"},403);
        const body=await request.json();
        if(!body || Object.keys(body).length!==1 || !["active","suspended","pending"].includes(body.status)) return json({error:"Invalid member status"},400);
        const result=await pool.query(
          "WITH previous AS (SELECT id,status FROM members WHERE id=$1 AND status<>'closed' FOR UPDATE), changed AS (UPDATE members m SET status=$2,updated_at=now() FROM previous p WHERE m.id=p.id RETURNING m.id,m.member_no,m.status,p.status AS old_status), logged AS (INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) SELECT $3,'member_status_updated','member',id::text,jsonb_build_object('previous_status',old_status,'status',status) FROM changed RETURNING id) SELECT id,member_no,status FROM changed",
          [memberMatch[1],body.status,admin.id]);
        if(!result.rowCount) return json({error:"Member not found or closed"},404);
        return json({member:result.rows[0]});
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