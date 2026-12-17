import {handlePublicCustom,handleAdminCustom} from "./special-custom.js";
import {handlePaymentMember,handlePaymentAdmin,verifyUnusedReference} from "./payment-requests.js";
import {handleSpecialMember,handleSpecialAdmin,enqueueSpecialNotifications} from "./special.js";
import {authenticateLocal,localTokenPattern,createLocalMain,localLogin,localLogout,changeLocalPassword,resetLocalPassword} from "./admin-local-auth.js";
import {handleNotifications,enqueueNotifications,deliverPush} from "./notifications.js";
import {handleFayda,faydaConfigured} from "./fayda.js";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID, randomInt } from "node:crypto";
const mediaBucket="tilla-equb-product-media";
let mediaClient;
function storageClient(){return mediaClient ||= new S3Client({endpoint:process.env.AWS_ENDPOINT_URL_S3,region:process.env.AWS_REGION,forcePathStyle:true,requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"})}
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function productMedia(row){
 const sign=key=>key?getSignedUrl(storageClient(),new GetObjectCommand({Bucket:mediaBucket,Key:key}),{expiresIn:900}):null;
 const {photo_key,video_key,...publicFields}=row;
 return {...publicFields,photo_url:await sign(photo_key),video_url:await sign(video_key)};
}
async function readMedia(request,max){
 const length=Number(request.headers.get("content-length")||0);
 if(length>max||!request.body)return null;
 const reader=request.body.getReader();let count=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;if(count>max){await reader.cancel();return null}chunks.push(Buffer.from(value))}}
 finally{reader.releaseLock()}
 return Buffer.concat(chunks,count);
}
function validMedia(buffer,type){
 if(type==="image/jpeg")return buffer.length>3&&buffer[0]===255&&buffer[1]===216&&buffer[2]===255;
 if(type==="image/png")return buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 if(type==="image/webp")return buffer.toString("ascii",0,4)==="RIFF"&&buffer.toString("ascii",8,12)==="WEBP";
 if(type==="video/mp4"||type==="video/quicktime")return buffer.toString("ascii",4,8)==="ftyp";
 return false;
}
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
  const token=header.slice(7);
  if(localTokenPattern.test(token)){
    const local=await authenticateLocal(pool,token);
    if(!local)throw new Error("unauthorized");
    if(!local.is_active)throw new Error("forbidden");
    return local;
  }
  const { payload } = await jwtVerify(token, jwks);
  if (!payload.sub || typeof payload.sub !== "string") throw new Error("unauthorized");
  const expected = process.env.NEON_AUTH_BASE_URL;
  if (payload.iss && expected) {
    const accepted = new Set([new URL(expected).origin, expected.replace(/\/$/, "")]);
    if (!accepted.has(payload.iss)) throw new Error("unauthorized");
  }
  const result = await pool.query(
    "SELECT id, auth_user_id, username, full_name, email, role, is_active, parent_admin_id, can_create_admins, permissions FROM admin_users WHERE auth_user_id = $1 AND deleted_at IS NULL LIMIT 1",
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


async function memberIdentity(request){
 const header=request.headers.get("authorization")||"";
 const expected=process.env.NEON_AUTH_BASE_URL;
 if(!header.startsWith("Bearer ")||!expected)return null;
 let claims;try{({payload:claims}=await jwtVerify(header.slice(7),jwks,{issuer:[new URL(expected).origin,expected.replace(/\/$/,"")],requiredClaims:["sub","iss","exp"]}));}catch{return null;}
 if(typeof claims.sub!=="string"||!uuidPattern.test(claims.sub))return null;
 const r=await pool.query('SELECT id::text AS id,name,email FROM neon_auth."user" WHERE id=$1::uuid AND "emailVerified"=true AND COALESCE(banned,false)=false',[claims.sub]);
 return r.rows[0]||null;
}
async function authenticatedMember(request,activeOnly=true){
 const identity=await memberIdentity(request);
 if(!identity)return null;
 const r=await pool.query("SELECT id,member_no,full_name,phone,email,status FROM members WHERE auth_user_id=$1 AND status IN ('pending','active') AND ($2::boolean=false OR status='active')",[identity.id,activeOnly]);
 return r.rows[0]||null;
}
async function authenticateDrawMember(request){return authenticatedMember(request,true);}

// One authoritative, transactional draw per round. No payout transfer occurs here.
async function finalizeRegularDraw(id,adminId=null){
 const db=await pool.connect();
 try{
  await db.query("BEGIN");
  const group=await db.query("SELECT g.id FROM draws d JOIN equb_groups g ON g.id=d.group_id WHERE d.id=$1 FOR UPDATE OF g",[id]);
  if(!group.rowCount){await db.query("ROLLBACK");return {code:404,error:"Draw not found"}}
  const q=await db.query("SELECT d.*,g.status AS group_status,p.category FROM draws d JOIN equb_groups g ON g.id=d.group_id JOIN equb_plans p ON p.id=g.plan_id WHERE d.id=$1 FOR UPDATE OF d",[id]);
  const d=q.rows[0];
  if(d.status==="completed"){await db.query("COMMIT");return {code:200,draw:{id:d.id,status:d.status,winner_membership_id:d.winner_membership_id,completed_at:d.completed_at}}}
  if(d.status!=="scheduled"||d.group_status!=="active"||d.category!=="regular"||!d.payment_window_start||!d.payment_deadline||Number(d.required_contribution)<=0||!d.required_contribution||Date.parse(d.draw_date)>Date.now()){await db.query("ROLLBACK");return {code:409,error:"Draw not due or not configured"}}
  const prior=await db.query("SELECT 1 FROM draws WHERE group_id=$1 AND ((round_no<$2 AND status='scheduled') OR (round_no>$2 AND status='completed')) LIMIT 1",[d.group_id,d.round_no]);
  if(prior.rowCount){await db.query("ROLLBACK");return {code:409,error:"Earlier rounds must be resolved first"}}
  await db.query("SELECT em.id FROM equb_memberships em JOIN members m ON m.id=em.member_id WHERE em.group_id=$1 ORDER BY em.id FOR UPDATE OF em,m",[d.group_id]);
  const eligible=await db.query("SELECT em.id, (m.status='active' AND em.joined_at<=$3::timestamptz AND NOT EXISTS (SELECT 1 FROM draws prev WHERE prev.group_id=em.group_id AND prev.status='completed' AND prev.winner_membership_id=em.id) AND COALESCE((SELECT SUM(pr.amount) FROM payment_records pr WHERE pr.membership_id=em.id AND pr.member_id=em.member_id AND pr.status='approved' AND trim(pr.currency)='ETB' AND pr.payment_date BETWEEN $2::timestamptz AND $3::timestamptz AND pr.verified_at<=$4::timestamptz),0)>=$5::numeric) AS eligible FROM equb_memberships em JOIN members m ON m.id=em.member_id WHERE em.group_id=$1 AND em.status='active' ORDER BY em.share_no",[d.group_id,d.payment_window_start,d.payment_deadline,d.draw_date,d.required_contribution]);
  const slots=eligible.rows.map(x=>({id:x.id,eligible:x.eligible===true}));
  const candidates=slots.filter(x=>x.eligible);
  if(!candidates.length){await db.query("ROLLBACK");return {code:409,error:"No eligible members; draw remains scheduled"}}
  const winner=candidates[randomInt(candidates.length)].id;
  const result=await db.query("UPDATE draws SET status='completed',winner_membership_id=$2,conducted_by=$3,completed_at=now(),eligibility_snapshot=$4::jsonb WHERE id=$1 AND status='scheduled' RETURNING id,status,winner_membership_id,completed_at",[id,winner,adminId,JSON.stringify(slots)]);
  if(!result.rowCount)throw Error("Draw already finalized");
  await db.query("UPDATE equb_groups g SET status='completed',updated_at=now() WHERE g.id=$1 AND g.status='active' AND NOT EXISTS (SELECT 1 FROM equb_memberships em WHERE em.group_id=g.id AND em.status IN ('active','suspended') AND NOT EXISTS (SELECT 1 FROM draws d WHERE d.group_id=g.id AND d.status='completed' AND d.winner_membership_id=em.id))",[d.group_id]);
  if(adminId)await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'draw_completed','draw',$2,jsonb_build_object('winner_membership_id',$3::text,'eligible_count',$4::int))",[adminId,id,winner,candidates.length]);
  await db.query("COMMIT");return {code:200,draw:result.rows[0]};
 }catch(e){await db.query("ROLLBACK").catch(()=>{});console.error("draw finalize",e?.code||e?.name);return {code:503,error:"Draw completion unavailable"}}finally{db.release()}
}
async function runScheduledDraws(request){
 // Neon strips externally supplied x-neon-* headers. Match the trusted delivery envelope.
 const invocation=request.headers.get("x-neon-trigger-invocation-id");
 if(!invocation)return json({error:"Unauthorized"},401);
 let b;try{b=await request.json()}catch{return json({error:"Invalid invocation"},400)}
 if(b?.version!==1||b.invocation_id!==invocation||b.trigger?.type!=="schedule"||b.trigger?.name!=="tilla-regular-draws"||!Number.isFinite(Date.parse(b.data?.scheduled_at)))return json({error:"Invalid invocation"},401);
 try{
  await pool.query("UPDATE equb_groups g SET status='active',started_at=now(),updated_at=now() WHERE g.status='open' AND g.member_limit>=2 AND g.start_date<=(now() AT TIME ZONE 'Africa/Addis_Ababa')::date AND g.end_date>=(now() AT TIME ZONE 'Africa/Addis_Ababa')::date AND (SELECT count(*) FROM equb_memberships em JOIN members m ON m.id=em.member_id WHERE em.group_id=g.id AND em.status='active' AND m.status='active')=g.member_limit");
  const r=await pool.query("SELECT d.id FROM draws d JOIN equb_groups g ON g.id=d.group_id JOIN equb_plans p ON p.id=g.plan_id WHERE d.status='scheduled' AND d.draw_date<=now() AND g.status='active' AND p.category='regular' AND d.required_contribution>0 ORDER BY d.draw_date,d.round_no LIMIT 100");
  let completed=0,blocked=0,failed=0;
  for(const d of r.rows){const result=await finalizeRegularDraw(d.id);if(result.code===200)completed++;else if(result.code===409)blocked++;else failed++}
  let notifications="ok",pushSent=0;try{await enqueueNotifications(pool);try{await enqueueSpecialNotifications(pool)}catch{console.error('special notification enqueue failed')};pushSent=await deliverPush(pool)}catch{notifications="unavailable"}
  return json({completed,blocked,failed,notifications,pushSent},failed?503:200);
 }catch{return json({error:"Scheduled draws unavailable"},503)}
}

async function handleMemberDraw(request,path){
 if(request.method!=="GET")return json({error:"Method not allowed"},405);
 try{
 const member=await authenticateDrawMember(request);
 if(!member)return json({error:"Member authentication required"},401);
 if(path==="/member/draw-groups"){
 const r=await pool.query("SELECT DISTINCT g.id,g.group_name,COALESCE(NULLIF(p.name_am,''),p.name) AS plan_name,p.interval_days,p.category,g.member_limit,(SELECT count(*)::int FROM equb_memberships x WHERE x.group_id=g.id AND x.status='active') AS member_count FROM equb_memberships em JOIN equb_groups g ON g.id=em.group_id JOIN equb_plans p ON p.id=g.plan_id WHERE em.member_id=$1 AND em.status='active' AND g.status IN ('open','active','completed') AND p.category='regular' ORDER BY g.group_name",[member.id]);return json({groups:r.rows});
 }
 const gm=path.match(/^\/member\/draw-groups\/([0-9a-f-]{36})\/rounds$/i);
 if(gm&&uuidPattern.test(gm[1])){
 const access=await pool.query("SELECT 1 FROM equb_memberships em JOIN equb_groups g ON g.id=em.group_id JOIN equb_plans p ON p.id=g.plan_id WHERE em.member_id=$1 AND em.group_id=$2 AND em.status='active' AND g.status IN ('open','active','completed') AND p.category='regular'",[member.id,gm[1]]);if(!access.rowCount)return json({error:"Group not found"},404);
 const r=await pool.query("SELECT id,round_no,draw_date,status,to_jsonb(d)->>'payment_deadline' AS payment_deadline FROM draws d WHERE group_id=$1 AND status IN ('scheduled','completed') ORDER BY draw_date DESC,round_no DESC LIMIT 200",[gm[1]]);return json({rounds:r.rows});
 }
 const dm=path.match(/^\/member\/draw-rounds\/([0-9a-f-]{36})$/i);
 if(dm&&uuidPattern.test(dm[1])){
 const r=await pool.query("SELECT d.id,d.group_id,d.draw_date,d.status,d.winner_membership_id,d.completed_at,d.eligibility_snapshot,d.prize_amount,p.category,g.status AS group_status,d.required_contribution::text AS amount,to_jsonb(d)->>'payment_window_start' AS payment_window_start,to_jsonb(d)->>'payment_deadline' AS payment_deadline FROM draws d JOIN equb_groups g ON g.id=d.group_id JOIN equb_plans p ON p.id=g.plan_id JOIN equb_memberships em ON em.group_id=g.id AND em.member_id=$2 AND em.status='active' WHERE d.id=$1 AND d.status IN ('scheduled','completed') AND g.status IN ('open','active','completed') AND p.category='regular'",[dm[1],member.id]);if(!r.rowCount)return json({error:"Draw not found"},404);
 const completed=r.rows[0];if(completed.status==="completed"){const m=await pool.query("SELECT em.id,em.share_no,(SELECT w.full_name FROM equb_memberships wm JOIN members w ON w.id=wm.member_id WHERE wm.id=$3) AS winner_name FROM equb_memberships em WHERE em.group_id=$1 AND em.member_id=$2",[completed.group_id,member.id,completed.winner_membership_id]);const mine=new Map(m.rows.map(s=>[s.id,s.share_no]));const snap=Array.isArray(completed.eligibility_snapshot)?completed.eligibility_snapshot:[];const names=await pool.query("SELECT em.id,m.full_name FROM equb_memberships em JOIN members m ON m.id=em.member_id WHERE em.group_id=$1 AND em.id=ANY($2::uuid[])",[completed.group_id,snap.filter(s=>s.eligible===true).map(s=>s.id)]);const byId=new Map(names.rows.map(s=>[s.id,s.full_name]));return json({category:completed.category,status:"completed",configured:true,won:mine.has(completed.winner_membership_id),winner_name:m.rows[0]?.winner_name||null,prize_amount:completed.prize_amount,completed_at:completed.completed_at,slots:snap.map(s=>({mine:mine.has(s.id),eligible:s.eligible,winner:s.id===completed.winner_membership_id,...(mine.has(s.id)?{name:member.full_name,share_no:mine.get(s.id)}:s.eligible===true&&byId.get(s.id)?{name:byId.get(s.id)}:{})}))});}
 const d=r.rows[0],start=Date.parse(d.payment_window_start),deadline=Date.parse(d.payment_deadline),drawAt=Date.parse(d.draw_date);
 const configured=d.group_status==='active'&&!!d.amount&&Number(d.amount)>0&&Number.isFinite(start)&&Number.isFinite(deadline)&&start<=deadline&&deadline<=drawAt;
 const q=await pool.query("SELECT em.id,em.share_no,m.full_name AS draw_name,em.member_id=$2 AS mine,CASE WHEN $3::boolean THEN (m.status='active' AND em.joined_at<=$5::timestamptz AND NOT EXISTS (SELECT 1 FROM draws prev WHERE prev.group_id=em.group_id AND prev.status='completed' AND prev.winner_membership_id=em.id) AND COALESCE((SELECT SUM(pr.amount) FROM payment_records pr WHERE pr.membership_id=em.id AND pr.member_id=em.member_id AND pr.status='approved' AND trim(pr.currency)='ETB' AND pr.payment_date>=$4::timestamptz AND pr.payment_date<=$5::timestamptz AND pr.payment_date<=now() AND pr.verified_at<=$7::timestamptz),0)>=$6::numeric) ELSE false END AS eligible FROM equb_memberships em JOIN members m ON m.id=em.member_id WHERE em.group_id=$1 AND em.status='active' ORDER BY em.share_no",[d.group_id,member.id,configured,configured?d.payment_window_start:null,configured?d.payment_deadline:null,configured?d.amount:null,d.draw_date]);return json({category:d.category,status:d.status,configured,slots:q.rows.map(s=>({mine:s.mine,eligible:s.eligible,...(s.mine?{name:member.full_name,share_no:s.share_no}:s.eligible===true&&s.draw_name?{name:s.draw_name}:{})}))});
 }
 return json({error:"Not found"},404);
 }catch{return json({error:"Draw information unavailable"},503);}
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
    if(path==="/member/payment-accounts"||path==="/member/payment-requests")return handlePaymentMember(request,path,{pool,json,authenticatedMember});
     if(path.startsWith("/member/notifications")||path.startsWith("/member/push-"))return handleNotifications(request,path,{pool,json,authenticatedMember});
    if(path==="/member/special"||path.startsWith("/member/special/"))return handleSpecialMember(request,path,{pool,json,authenticatedMember,faydaConfigured});
    if(path.startsWith("/member/fayda/"))return handleFayda(request,path,{pool,json,authenticatedMember});
    if(path==="/public/special-custom")return handlePublicCustom(request,{pool,json});
    if (path === "/public/catalog" && request.method === "GET") {
      try {
        const plans = await pool.query("SELECT id,code,name,name_am,category,contribution_amount,interval_days,duration_days,payout_amount,description FROM equb_plans WHERE is_active=true ORDER BY category,contribution_amount NULLS LAST,code");
        const groups = await pool.query("SELECT g.id,g.group_code,g.group_name,g.start_date,g.end_date,g.member_limit,g.max_shares_per_member,p.id AS plan_id,p.category,p.contribution_amount,p.interval_days,(SELECT count(*)::int FROM equb_memberships em WHERE em.group_id=g.id AND em.status IN ('pending','active','suspended')) AS member_count FROM equb_groups g JOIN equb_plans p ON p.id=g.plan_id WHERE g.status='open' AND p.is_active=true ORDER BY g.start_date,g.group_code LIMIT 500");
        return json({plans:plans.rows,groups:groups.rows});
      } catch { return json({error:"Catalog unavailable"},503); }
    }
    if(path==="/member/register" && request.method==="POST"){
      try{
        const identity=await memberIdentity(request);
        if(!identity)return json({error:"Verified account required"},401);
        const existing=await pool.query("SELECT id,member_no,full_name,phone,email,status FROM members WHERE auth_user_id=$1",[identity.id]);
        if(existing.rowCount){if(!["active","pending"].includes(existing.rows[0].status))return json({error:"Member access disabled"},403);return json({member:existing.rows[0]});}
        const body=await request.json();
        const phone=typeof body.phone==="string"?body.phone.trim():"";
        const name=String(identity.name||"").trim();
        if(!/^\+251[79]\d{8}$/.test(phone)||name.length<2||name.length>160)return json({error:"Invalid name or phone"},400);
        const admin=await pool.query("SELECT 1 FROM admin_users WHERE auth_user_id=$1",[identity.id]);
        if(admin.rowCount)return json({error:"Use a separate member account"},403);
        const result=await pool.query("INSERT INTO members(member_no,full_name,phone,email,auth_user_id,status) VALUES($1,$2,$3,$4,$5,'pending') RETURNING id,member_no,full_name,phone,email,status",["TE-"+randomUUID().replace(/-/g,"").slice(0,16).toUpperCase(),name,phone,identity.email,identity.id]);
        return json({member:result.rows[0]},201);
      }catch(e){if(e?.code==="23505")return json({error:"Registration already exists; contact administration"},409);return json({error:"Registration unavailable"},503);}
    }
    if(path==="/member/join" && request.method==="POST"){
      const client=await pool.connect().catch(()=>null);
      if(!client)return json({error:"Service unavailable"},503);
      try{
        const member=await authenticatedMember(request,false);
        if(!member)return json({error:"Member required"},403);
        if(faydaConfigured()){const verified=await pool.query("SELECT 1 FROM member_fayda_verifications WHERE member_id=$1",[member.id]);if(!verified.rowCount)return json({error:"Fayda verification required"},428);}
        const body=await request.json(), target=body?.target_shares??1;
        if(!uuidPattern.test(body?.group_id||"")||!Number.isInteger(target)||target<1||target>10000)return json({error:"Invalid share request"},400);
        await client.query("BEGIN");
        const g=await client.query("SELECT g.id,g.member_limit,g.max_shares_per_member,g.status FROM equb_groups g JOIN equb_plans p ON p.id=g.plan_id WHERE g.id=$1 AND p.is_active=true AND p.category<>'special' FOR UPDATE OF g",[body.group_id]);
        if(!g.rowCount){await client.query("ROLLBACK");return json({error:"Group not available"},409);}
        const group=g.rows[0];
        const locked=await client.query("SELECT status FROM members WHERE id=$1 FOR UPDATE",[member.id]);
        if(!["pending","active"].includes(locked.rows[0]?.status)){await client.query("ROLLBACK");return json({error:"Member not eligible"},403);}
        const prior=await client.query("SELECT id,status,share_no FROM equb_memberships WHERE group_id=$1 AND member_id=$2 AND status IN ('pending','active','suspended') ORDER BY share_no",[body.group_id,member.id]);
        const current=prior.rowCount;
        // A target total makes retried requests idempotent and does not remove existing shares.
        if(target<=current){await client.query("COMMIT");return json({memberships:prior.rows,membership:prior.rows[0],share_count:current,added:0});}
        if(group.status!=="open"||target>group.max_shares_per_member){await client.query("ROLLBACK");return json({error:"Group closed or share limit exceeded"},409);}
        const count=await client.query("SELECT count(*) FILTER (WHERE status IN ('pending','active','suspended'))::int AS n,COALESCE(MAX(share_no),0)::bigint AS last FROM equb_memberships WHERE group_id=$1",[body.group_id]);
        const additional=target-current;
        if(group.member_limit!=null&&count.rows[0].n+additional>group.member_limit){await client.query("ROLLBACK");return json({error:"Insufficient shares available"},409);}
        const r=await client.query("INSERT INTO equb_memberships(member_id,group_id,status,share_no) SELECT $1,$2,'pending',$3::bigint + n FROM generate_series(1,$4::integer) AS n RETURNING id,status,share_no",[member.id,body.group_id,count.rows[0].last,additional]);
        await client.query("COMMIT");return json({memberships:[...prior.rows,...r.rows],membership:r.rows[0],share_count:target,added:additional},201);
      }catch{await client.query("ROLLBACK").catch(()=>{});return json({error:"Join unavailable"},503);}finally{client.release();}
    }
    if (["/member/me","/member/memberships","/member/payments"].includes(path)) {
      if (request.method !== "GET") return json({error:"Method not allowed"},405);
      try {
        const member=await authenticatedMember(request,path==="/member/payments");
        if(!member) return json({error:"Member authentication required"},401);
        if(path==="/member/me"){
          const r=await pool.query("SELECT id,member_no,full_name,phone,email,status FROM members WHERE id=$1",[member.id]);
          return json({member:r.rows[0]});
        }
        if(path==="/member/memberships"){
          const r=await pool.query("SELECT em.id,em.joined_at,em.status,em.share_no,g.id AS group_id,g.group_name,g.group_code,g.status AS group_status,g.started_at,g.start_date,g.end_date,g.member_limit,g.max_shares_per_member,p.name_am,p.category,p.contribution_amount,p.interval_days,p.payout_amount FROM equb_memberships em JOIN equb_groups g ON g.id=em.group_id JOIN equb_plans p ON p.id=g.plan_id WHERE em.member_id=$1 ORDER BY em.joined_at DESC,em.share_no",[member.id]);
          return json({memberships:r.rows});
        }
        const r=await pool.query("SELECT pr.id,pr.membership_id,pr.amount,pr.currency,pr.payment_date,pr.payment_method,pr.reference_no,pr.status,pr.verified_at,em.share_no,g.group_name FROM payment_records pr LEFT JOIN equb_memberships em ON em.id=pr.membership_id LEFT JOIN equb_groups g ON g.id=em.group_id WHERE pr.member_id=$1 ORDER BY pr.payment_date DESC,pr.id DESC LIMIT 200",[member.id]);
        return json({payments:r.rows});
      }catch{return json({error:"Member service unavailable"},503);}
    }
    if(path==="/internal/regular-draws"&&request.method==="POST")return runScheduledDraws(request);
    if (path.startsWith("/member/draw-")) return handleMemberDraw(request,path);
    if (path === "/health" && request.method === "GET") {
      try { await pool.query("SELECT 1"); return json({ status: "ok", service: "Tilla Equb Admin API", database: "connected" }); }
      catch { return json({ status: "error", service: "Tilla Equb Admin API", database: "unavailable" }, 503); }
    }
    if (!["GET", "POST", "PATCH", "DELETE"].includes(request.method)) return json({ error: "Method not allowed" }, 405);

    if (path === "/auth/admin-login" && request.method === "POST") return localLogin(pool,json,request);
    if (path === "/auth/lookup" && request.method === "POST") {
      try {
        const body = await request.json();
        const username = typeof body.username === "string" ? body.username.trim() : "";
        if (!username) return json({ error: "Invalid login" }, 400);
        const result = await pool.query("SELECT email FROM admin_users WHERE lower(username)=lower($1) AND is_active=true AND deleted_at IS NULL LIMIT 1", [username]);
        if (!result.rowCount) return json({ error: "Invalid login" }, 404);
        return json(result.rows[0].email===null?{login:"username"}:{email:result.rows[0].email});
      } catch { return json({ error: "Invalid login" }, 400); }
    }

    try {
      const admin = await authenticate(request);
      if(path==="/admin/local/logout" && request.method==="POST")return await localLogout(pool,json,request,admin);
      if(path==="/admin/local/password" && request.method==="POST")return await changeLocalPassword(pool,json,request,admin);
      const resetLocalMatch=path.match(/^\/admin\/admins\/([0-9a-f-]{36})\/local-password$/i);
      if(resetLocalMatch&&uuidPattern.test(resetLocalMatch[1])&&request.method==="POST")return await resetLocalPassword(pool,json,request,admin,resetLocalMatch[1]);
      if(path.startsWith("/admin/payment-accounts")||path.startsWith("/admin/payment-requests"))return handlePaymentAdmin(request,path,{pool,json,admin,hasPermission,allowedOrigin});
      if(path==="/admin/special-custom")return handleAdminCustom(request,{pool,json,admin,hasPermission});
      if(path==="/admin/special"||path.startsWith("/admin/special/"))return handleSpecialAdmin(request,path,{pool,json,admin,hasPermission,allowedOrigin});

      const finalizeMatch=path.match(/^\/admin\/draws\/([0-9a-f-]{36})\/complete$/i);
      if(finalizeMatch&&uuidPattern.test(finalizeMatch[1])&&request.method==="POST"){
        if(!hasPermission(admin,"draws"))return json({error:"Permission denied"},403);
        const result=await finalizeRegularDraw(finalizeMatch[1],admin.id);
        return json(result.draw?{draw:result.draw}:{error:result.error},result.code);
      }
      if(path==="/admin/draws/groups"&&request.method==="GET"){
        if(!hasPermission(admin,"draws"))return json({error:"Permission denied"},403);
        const r=await pool.query("SELECT g.id,g.group_name,g.status,g.start_date,g.end_date,p.name_am,p.contribution_amount FROM equb_groups g JOIN equb_plans p ON p.id=g.plan_id WHERE p.category='regular' AND g.status IN ('open','active') ORDER BY g.group_name LIMIT 200");
        return json({groups:r.rows});
      }
      if(path==="/admin/draws"&&request.method==="GET"){
        if(!hasPermission(admin,"draws"))return json({error:"Permission denied"},403);
        const r=await pool.query("SELECT d.id,d.group_id,d.round_no,d.draw_date,d.status,d.prize_amount,d.completed_at,d.required_contribution,(SELECT m.full_name FROM equb_memberships em JOIN members m ON m.id=em.member_id WHERE em.id=d.winner_membership_id) AS winner_name,to_jsonb(d)->>'payment_window_start' AS payment_window_start,to_jsonb(d)->>'payment_deadline' AS payment_deadline,g.group_name FROM draws d JOIN equb_groups g ON g.id=d.group_id JOIN equb_plans p ON p.id=g.plan_id WHERE p.category='regular' ORDER BY d.draw_date DESC LIMIT 200");
        return json({draws:r.rows});
      }
      if(path==="/admin/draws"&&request.method==="POST"){
        if(!hasPermission(admin,"draws"))return json({error:"Permission denied"},403);
        const b=await request.json();
        const parse=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)?Date.parse(v):NaN;
        const start=parse(b?.payment_window_start),deadline=parse(b?.payment_deadline),draw=parse(b?.draw_date);
        if(!uuidPattern.test(b?.group_id||"")||!Number.isInteger(b?.round_no)||b.round_no<1||b.round_no>10000||![start,deadline,draw].every(Number.isFinite)||start>deadline||deadline>draw||draw<=Date.now())return json({error:"Invalid draw schedule"},400);
        const db=await pool.connect();
        try{
          await db.query("BEGIN");
          const g=await db.query("SELECT g.id FROM equb_groups g JOIN equb_plans p ON p.id=g.plan_id WHERE g.id=$1 AND g.status IN ('open','active') AND p.category='regular' AND p.contribution_amount>0 AND ($2::timestamptz AT TIME ZONE 'Africa/Addis_Ababa')::date>=g.start_date AND ($3::timestamptz AT TIME ZONE 'Africa/Addis_Ababa')::date<=g.end_date FOR UPDATE OF g",[b.group_id,new Date(start).toISOString(),new Date(draw).toISOString()]);
          if(!g.rowCount){await db.query("ROLLBACK");return json({error:"Regular group or date range invalid"},409);}
          const overlap=await db.query("SELECT 1 FROM draws WHERE group_id=$1 AND status<>'cancelled' AND (payment_window_start IS NULL OR payment_deadline IS NULL OR (payment_window_start<=$3::timestamptz AND payment_deadline>=$2::timestamptz)) LIMIT 1",[b.group_id,new Date(start).toISOString(),new Date(deadline).toISOString()]);
          if(overlap.rowCount){await db.query("ROLLBACK");return json({error:"Payment window overlaps another round or prior round is not configured"},409);}
          const r=await db.query("INSERT INTO draws(group_id,round_no,draw_date,payment_window_start,payment_deadline,status,required_contribution,prize_amount) SELECT $1,$2,$3,$4,$5,'scheduled',p.contribution_amount,p.payout_amount FROM equb_groups g JOIN equb_plans p ON p.id=g.plan_id WHERE g.id=$1 RETURNING id,round_no,status,draw_date",[b.group_id,b.round_no,new Date(draw).toISOString(),new Date(start).toISOString(),new Date(deadline).toISOString()]);
          await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'draw_scheduled','draw',$2,jsonb_build_object('round',$3::integer))",[admin.id,r.rows[0].id,b.round_no]);
          await db.query("COMMIT");return json({draw:r.rows[0]},201);
        }catch(e){await db.query("ROLLBACK").catch(()=>{});if(e?.code==="23505")return json({error:"Round already exists"},409);return json({error:"Schedule unavailable; database migration may be required"},503);}finally{db.release();}
      }

      // Manual payment reconciliation. No money movement or self-approval by members.
      if(path==="/admin/payments/memberships" && request.method==="GET"){
        if(!hasPermission(admin,"payments"))return json({error:"Permission denied"},403);
        const q=(new URL(request.url).searchParams.get("q")||"").trim().slice(0,100);
        const r=await pool.query("SELECT em.id,em.share_no,m.member_no,m.full_name,g.group_name,p.contribution_amount FROM equb_memberships em JOIN members m ON m.id=em.member_id JOIN equb_groups g ON g.id=em.group_id JOIN equb_plans p ON p.id=g.plan_id WHERE em.status='active' AND m.status='active' AND g.status='active' AND g.started_at IS NOT NULL AND ($1='' OR m.member_no ILIKE '%'||$1||'%' OR m.full_name ILIKE '%'||$1||'%') ORDER BY m.full_name,g.group_name LIMIT 100",[q]);
        return json({memberships:r.rows});
      }
      if(path==="/admin/payments" && request.method==="GET"){
        if(!hasPermission(admin,"payments"))return json({error:"Permission denied"},403);
        const url=new URL(request.url);const status=url.searchParams.get("status")||"";
        if(status&&!["pending","approved","rejected","reversed"].includes(status))return json({error:"Invalid status"},400);
        const page=Math.min(10000,Math.max(1,parseInt(url.searchParams.get("page")||"1",10)||1));
        const r=await pool.query("SELECT pr.id,pr.amount::text,pr.currency,pr.payment_date,pr.payment_method,pr.reference_no,pr.status,pr.verified_at,m.member_no,m.full_name,g.group_name,em.share_no FROM payment_records pr JOIN members m ON m.id=pr.member_id LEFT JOIN equb_memberships em ON em.id=pr.membership_id LEFT JOIN equb_groups g ON g.id=em.group_id WHERE ($1='' OR pr.status=$1) ORDER BY pr.created_at DESC,pr.id DESC LIMIT 51 OFFSET $2",[status,(page-1)*50]);
        const totals=await pool.query("SELECT status,count(*)::int AS count,coalesce(sum(amount),0)::text AS amount FROM payment_records WHERE trim(currency)='ETB' GROUP BY status");
        return json({payments:r.rows.slice(0,50),has_more:r.rows.length>50,page,totals:totals.rows});
      }
      if(path==="/admin/payments" && request.method==="POST"){
        if(!hasPermission(admin,"payments"))return json({error:"Permission denied"},403);
        const b=await request.json();
        const amount=String(b?.amount??"");const ref=typeof b?.reference_no==="string"?b.reference_no.trim().toUpperCase():"";
        const notes=typeof b?.notes==="string"?b.notes.trim():"";
        const when=typeof b?.payment_date==="string"?Date.parse(b.payment_date):NaN;
        if(!uuidPattern.test(b?.membership_id||"")||!/^\d{1,12}(\.\d{1,2})?$/.test(amount)||Number(amount)<=0||!["cash","bank_transfer","mobile_money","other"].includes(b?.payment_method)||ref.length<3||ref.length>120||notes.length>1000||!Number.isFinite(when)||when>Date.now())return json({error:"Invalid payment details"},400);
        const db=await pool.connect();
        try{
          await db.query("BEGIN");
          await verifyUnusedReference(db,ref);
          const access=await db.query("SELECT em.member_id FROM equb_memberships em JOIN members m ON m.id=em.member_id JOIN equb_groups g ON g.id=em.group_id WHERE em.id=$1 AND em.status='active' AND m.status='active' AND g.status='active' AND g.started_at IS NOT NULL AND $2::timestamptz>=g.started_at FOR UPDATE OF g,em,m",[b.membership_id,new Date(when).toISOString()]);
          if(!access.rowCount){await db.query("ROLLBACK");return json({error:"Payment opens only after the Equb has started"},409);}
          const result=await db.query("INSERT INTO payment_records(member_id,membership_id,amount,currency,payment_date,payment_method,reference_no,status,notes) VALUES($1,$2,$3::numeric,'ETB',$4,$5,$6,'pending',$7) RETURNING id,status,amount::text",[access.rows[0].member_id,b.membership_id,amount,new Date(when).toISOString(),b.payment_method,ref,notes]);
          await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'payment_recorded','payment',$2,jsonb_build_object('reference',$3::text,'amount',$4::numeric))",[admin.id,result.rows[0].id,ref,amount]);
          await db.query("COMMIT");return json({payment:result.rows[0]},201);
        }catch(e){await db.query("ROLLBACK").catch(()=>{});if(e?.code==="23505"||e?.httpStatus===409)return json({error:"Payment reference already exists"},409);return json({error:"Payment recording failed"},503);}finally{db.release();}
      }
      const paymentMatch=path.match(/^\/admin\/payments\/([0-9a-f-]{36})$/i);
      if(paymentMatch&&uuidPattern.test(paymentMatch[1])&&request.method==="PATCH"){
        if(!hasPermission(admin,"payments"))return json({error:"Permission denied"},403);
        const b=await request.json();if(!["approved","rejected"].includes(b?.status))return json({error:"Invalid status"},400);
        const db=await pool.connect();
        try{
          await db.query("BEGIN");
          const group=await db.query("SELECT g.id FROM payment_records pr JOIN equb_memberships em ON em.id=pr.membership_id JOIN equb_groups g ON g.id=em.group_id WHERE pr.id=$1 FOR UPDATE OF g",[paymentMatch[1]]);
          if(!group.rowCount){await db.query("ROLLBACK");return json({error:"Payment not found"},404);}
          const p=await db.query("SELECT pr.status,pr.payment_date,pr.member_id,em.member_id AS membership_member_id,em.status AS membership_status,m.status AS member_status FROM payment_records pr JOIN equb_memberships em ON em.id=pr.membership_id JOIN members m ON m.id=pr.member_id WHERE pr.id=$1 FOR UPDATE OF pr,em,m",[paymentMatch[1]]);
          if(!p.rowCount||p.rows[0].status!=="pending"){await db.query("ROLLBACK");return json({error:"Payment already processed"},409);}
          if(b.status==="approved"&&(p.rows[0].member_id!==p.rows[0].membership_member_id||p.rows[0].membership_status!=="active"||p.rows[0].member_status!=="active"||Date.parse(p.rows[0].payment_date)>Date.now())){await db.query("ROLLBACK");return json({error:"Payment is not eligible"},409);}
          const r=await db.query("UPDATE payment_records SET status=$2,verified_by=$3,verified_at=now() WHERE id=$1 AND status='pending' RETURNING id,status",[paymentMatch[1],b.status,admin.id]);
          await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'payment_reviewed','payment',$2,jsonb_build_object('status',$3::text))",[admin.id,paymentMatch[1],b.status]);
          await db.query("COMMIT");return json({payment:r.rows[0]});
        }catch{await db.query("ROLLBACK").catch(()=>{});return json({error:"Payment review failed"},503);}finally{db.release();}
      }

      if(path==="/admin/groups" && request.method==="GET"){
        if(!hasPermission(admin,"plans")&&!hasPermission(admin,"members"))return json({error:"Permission denied"},403);
        const r=await pool.query("SELECT g.*,p.name_am AS plan_name,(SELECT count(*)::int FROM equb_memberships m WHERE m.group_id=g.id AND m.status='active') AS active_count,(SELECT count(*)::int FROM equb_memberships m WHERE m.group_id=g.id AND m.status='pending') AS pending_count FROM equb_groups g JOIN equb_plans p ON p.id=g.plan_id ORDER BY g.created_at DESC LIMIT 200");
        return json({groups:r.rows});
      }
      if(path==="/admin/groups" && request.method==="POST"){
        if(!hasPermission(admin,"plans"))return json({error:"Permission denied"},403);
        const body=await request.json();
        const code=typeof body.group_code==="string"?body.group_code.trim():"",name=typeof body.group_name==="string"?body.group_name.trim():"";
        const limit=body.member_limit, maxShares=body.max_shares_per_member??1;
        const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
        if(!uuidPattern.test(body.plan_id||"")||!code||code.length>80||!name||name.length>160||!Number.isInteger(limit)||limit<2||limit>10000||!Number.isInteger(maxShares)||maxShares<1||maxShares>limit||!date(body.start_date)||!date(body.end_date)||body.end_date<body.start_date||!["draft","open"].includes(body.status))return json({error:"Invalid group details"},400);
        const r=await pool.query("WITH created AS (INSERT INTO equb_groups(plan_id,group_code,group_name,start_date,end_date,member_limit,status,max_shares_per_member) SELECT id,$2,$3,$4::date,$5::date,$6,$7,$9 FROM equb_plans WHERE id=$1 AND is_active=true AND category<>'special' RETURNING *), logged AS (INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) SELECT $8,'group_created','equb_group',id::text,jsonb_build_object('status',status) FROM created RETURNING id) SELECT * FROM created",[body.plan_id,code,name,body.start_date,body.end_date,limit,body.status,admin.id,maxShares]);
        if(!r.rowCount)return json({error:"Active plan required"},400);return json({group:r.rows[0]},201);
      }
      const groupSettings=path.match(/^\/admin\/groups\/([0-9a-f-]{36})\/shares$/i);
      if(groupSettings&&uuidPattern.test(groupSettings[1])&&request.method==="PATCH"){
        if(!hasPermission(admin,"plans"))return json({error:"Permission denied"},403);
        const body=await request.json(), n=body?.max_shares_per_member;if(!Number.isInteger(n)||n<1||n>10000)return json({error:"Invalid share limit"},400);
        const db=await pool.connect();try{await db.query("BEGIN");const g=await db.query("SELECT id,member_limit,status FROM equb_groups WHERE id=$1 FOR UPDATE",[groupSettings[1]]);if(!g.rowCount||!["draft","open"].includes(g.rows[0].status)||n>g.rows[0].member_limit){await db.query("ROLLBACK");return json({error:"Group locked or limit invalid"},409)}
        const r=await db.query("SELECT max(c)::int AS max FROM (SELECT count(*) AS c FROM equb_memberships WHERE group_id=$1 AND status IN ('pending','active','suspended') GROUP BY member_id) t",[groupSettings[1]]);if(n<(r.rows[0].max||0)){await db.query("ROLLBACK");return json({error:"Limit below existing shares"},409)}
        const updated=await db.query("UPDATE equb_groups SET max_shares_per_member=$2,updated_at=now() WHERE id=$1 RETURNING id,max_shares_per_member",[groupSettings[1],n]);await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'group_share_limit_updated','equb_group',$2,jsonb_build_object('max_shares',$3::integer))",[admin.id,groupSettings[1],n]);await db.query("COMMIT");return json({group:updated.rows[0]})}catch{await db.query("ROLLBACK").catch(()=>{});return json({error:"Share settings unavailable"},503)}finally{db.release()}
      }
      if(path==="/admin/memberships" && request.method==="GET"){
        if(!hasPermission(admin,"members"))return json({error:"Permission denied"},403);
        const r=await pool.query("SELECT em.id,em.share_no,em.status,em.joined_at,m.member_no,m.full_name,m.status AS member_status,g.group_name FROM equb_memberships em JOIN members m ON m.id=em.member_id JOIN equb_groups g ON g.id=em.group_id ORDER BY CASE WHEN em.status='pending' THEN 0 ELSE 1 END,em.joined_at DESC LIMIT 200");
        return json({memberships:r.rows});
      }
      const membershipMatch=path.match(/^\/admin\/memberships\/([0-9a-f-]{36})$/i);
      if(membershipMatch&&uuidPattern.test(membershipMatch[1])&&request.method==="PATCH"){
        if(!hasPermission(admin,"members"))return json({error:"Permission denied"},403);
        const body=await request.json();if(!["active","withdrawn"].includes(body.status))return json({error:"Invalid status"},400);
        const db=await pool.connect();
        try{
          await db.query("BEGIN");
          const g=await db.query("SELECT g.id,g.member_limit,g.status FROM equb_groups g JOIN equb_memberships em ON em.group_id=g.id WHERE em.id=$1 FOR UPDATE OF g",[membershipMatch[1]]);
          if(!g.rowCount){await db.query("ROLLBACK");return json({error:"Membership not found"},404);}
          const m=await db.query("SELECT em.id,em.status,m.status AS member_status FROM equb_memberships em JOIN members m ON m.id=em.member_id WHERE em.id=$1 FOR UPDATE OF em,m",[membershipMatch[1]]);
          if(m.rows[0]?.status!=="pending"){await db.query("ROLLBACK");return json({error:"Membership already processed"},409);}
          if(body.status==="active"){
            const n=await db.query("SELECT count(*)::int AS n FROM equb_memberships WHERE group_id=$1 AND status='active'",[g.rows[0].id]);
            if(m.rows[0].member_status!=="active"||g.rows[0].status!=="open"||(g.rows[0].member_limit!=null&&n.rows[0].n>=g.rows[0].member_limit)){await db.query("ROLLBACK");return json({error:"Member or group not eligible"},409);}
          }
          const r=await db.query("UPDATE equb_memberships SET status=$2 WHERE id=$1 RETURNING id,status",[membershipMatch[1],body.status]);
          await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'membership_status_updated','equb_membership',$2,jsonb_build_object('status',$3::text))",[admin.id,membershipMatch[1],body.status]);
          await db.query("COMMIT");return json({membership:r.rows[0]});
        }catch{await db.query("ROLLBACK").catch(()=>{});return json({error:"Membership update failed"},503);}finally{db.release();}
      }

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
        const where = admin.role === "master_admin" ? "WHERE deleted_at IS NULL" : "WHERE deleted_at IS NULL AND parent_admin_id=$1";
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
        if(body.role==="main_admin" && typeof body.password==="string" && !body.email && !body.auth_user_id)return await createLocalMain(pool,json,admin,body);
        if(body.role==="main_admin")return json({error:"Reload Admin page to create a Main Admin without email"},400);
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
          const parent = await pool.query("SELECT id,role FROM admin_users WHERE id=$1 AND is_active=true AND deleted_at IS NULL",[body.parent_admin_id]);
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
      if (adminMatch && uuidPattern.test(adminMatch[1]) && request.method === "DELETE") {
        if(admin.role!=="master_admin")return json({error:"Permission denied"},403);
        const db=await pool.connect();
        try{
          await db.query("BEGIN");
          const target=await db.query("SELECT id,role FROM admin_users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",[adminMatch[1]]);
          if(!target.rowCount){await db.query("ROLLBACK");return json({error:"Admin not found"},404)}
          const row=target.rows[0];
          if(!["main_admin","sub_admin"].includes(row.role)){await db.query("ROLLBACK");return json({error:"Master Admin and protected roles cannot be deleted"},403)}
          const children=await db.query("SELECT count(*)::int AS count FROM admin_users WHERE parent_admin_id=$1 AND deleted_at IS NULL",[row.id]);
          if(children.rows[0].count>0){await db.query("ROLLBACK");return json({error:"Remove subordinate Admin accounts first"},409)}
          await db.query("SELECT admin_id FROM admin_local_credentials WHERE admin_id=$1 FOR UPDATE",[row.id]);
          await db.query("UPDATE admin_users SET is_active=false,deleted_at=now(),deleted_by=$2,updated_at=now() WHERE id=$1 AND deleted_at IS NULL",[row.id,admin.id]);
          await db.query("DELETE FROM admin_local_sessions WHERE admin_id=$1",[row.id]);
          await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'admin_deleted','admin_user',$2,jsonb_build_object('role',$3::text,'record_preserved',true))",[admin.id,row.id,row.role]);
          await db.query("COMMIT");
          return json({success:true,admin_id:row.id});
        }catch(e){await db.query("ROLLBACK").catch(()=>{});throw e}finally{db.release()}
      }
      if (adminMatch && uuidPattern.test(adminMatch[1]) && request.method === "PATCH") {
        const db=await pool.connect();
        try{
          await db.query("BEGIN");
          const target=await db.query("SELECT id,role,parent_admin_id,username FROM admin_users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",[adminMatch[1]]);
          if (!target.rowCount){await db.query("ROLLBACK");return json({ error: "Admin not found" }, 404)}
          const row=target.rows[0];
          const isMaster=admin.role==="master_admin";
          const managesChild=admin.role==="main_admin"&&admin.can_create_admins&&hasPermission(admin,"admins")&&row.role==="sub_admin"&&row.parent_admin_id===admin.id;
          if(!isMaster&&!managesChild){await db.query("ROLLBACK");return json({error:"Permission denied"},403)}
          if(row.role==="master_admin"){await db.query("ROLLBACK");return json({error:"Master Admin cannot be changed here"},403)}
          const body=await request.json();
          const sets=[],vals=[],fields=[];
          const set=(field,val,cast="")=>{vals.push(val);sets.push(field+"=$"+vals.length+cast);fields.push(field)};
          if(typeof body.is_active==="boolean")set("is_active",body.is_active);
          if(isMaster&&typeof body.can_create_admins==="boolean"&&row.role==="main_admin")set("can_create_admins",body.can_create_admins);
          if(isMaster&&body.permissions&&typeof body.permissions==="object"&&!Array.isArray(body.permissions)){
            const clean={};for(const key of ["overview","plans","members","payments","draws","reports","admins","settings"])clean[key]=body.permissions[key]===true;
            set("permissions",JSON.stringify(clean),"::jsonb");
          }
          if(isMaster&&["main_admin","sub_admin"].includes(row.role)){
            if(Object.hasOwn(body,"username")){
              if(typeof body.username!=="string"||(!/^[A-Za-z0-9_.-]{3,64}$/.test(body.username.trim())&&body.username.trim()!==row.username)||body.username.trim().toLowerCase()==="masteradmin"){
                await db.query("ROLLBACK");return json({error:"Invalid username (3–64 letters, numbers, . _ -)"},400)
              }
              set("username",body.username.trim());
            }
            if(Object.hasOwn(body,"full_name")){
              if(typeof body.full_name!=="string"||!body.full_name.trim()||body.full_name.trim().length>160){await db.query("ROLLBACK");return json({error:"Name is required (maximum 160 characters)"},400)}
              set("full_name",body.full_name.trim());
            }
          }
          if(!sets.length){await db.query("ROLLBACK");return json({error:"No permitted changes supplied"},400)}
          vals.push(row.id);
          const updated=await db.query("UPDATE admin_users SET "+sets.join(", ")+",updated_at=now() WHERE id=$"+vals.length+" AND deleted_at IS NULL RETURNING id,username,full_name,email,role,is_active,parent_admin_id,can_create_admins,permissions",vals);
          if(!updated.rowCount){await db.query("ROLLBACK");return json({error:"Admin not found"},404)}
          if(body.is_active===false){
            await db.query("SELECT admin_id FROM admin_local_credentials WHERE admin_id=$1 FOR UPDATE",[row.id]);
            await db.query("DELETE FROM admin_local_sessions WHERE admin_id=$1",[row.id]);
          }
          await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'admin_updated','admin_user',$2,$3::jsonb)",[admin.id,row.id,JSON.stringify({fields})]);
          await db.query("COMMIT");
          return json({admin:updated.rows[0]});
        }catch(e){await db.query("ROLLBACK").catch(()=>{});if(e?.code==="23505")return json({error:"Username is already assigned to an admin"},409);throw e}finally{db.release()}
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
          "((SELECT COUNT(*)::int FROM payment_records WHERE status = 'pending')+(SELECT COUNT(*)::int FROM tilla_payment.requests WHERE status='pending')) AS payments_pending, " +
          "(SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text FROM payment_records WHERE status = 'approved') AS payments_verified_total, " +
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


      // Product catalog for item and special Equb plans. All writes require plans permission.
      if(path==="/admin/products" && request.method==="GET"){
        if(!hasPermission(admin,"plans"))return json({error:"Permission denied"},403);
        const result=await pool.query("SELECT p.*,e.name_am AS plan_name,e.category FROM equb_products p JOIN equb_plans e ON e.id=p.plan_id ORDER BY p.created_at DESC LIMIT 200");
        return json({products:await Promise.all(result.rows.map(productMedia))});
      }
      const productMatch=path.match(/^\/admin\/products\/([0-9a-f-]{36})$/i);
      if((path==="/admin/products"&&request.method==="POST")||(productMatch&&request.method==="PATCH")){
        if(!hasPermission(admin,"plans"))return json({error:"Permission denied"},403);
        const body=await request.json();
        if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"Invalid product"},400);
        const fields=["name","brand","model","specifications","warranty","description"];
        const caps={name:160,brand:160,model:160,specifications:6000,warranty:1000,description:10000};
        if(!uuidPattern.test(body.plan_id||"")||typeof body.name!=="string"||!body.name.trim()||typeof body.description!=="string"||!body.description.trim()||!validAmount(body.estimated_value)||typeof body.is_active!=="boolean"||fields.some(k=>body[k]!=null&&(typeof body[k]!=="string"||body[k].length>caps[k])))return json({error:"Invalid product information"},400);
        const plan=await pool.query("SELECT id FROM equb_plans WHERE id=$1 AND category IN ('item','special')",[body.plan_id]);
        if(!plan.rowCount)return json({error:"Choose an item or special Equb plan"},400);
        const vals=[body.plan_id,...fields.map(k=>body[k]?.trim()||null),body.estimated_value??null,body.is_active];
        let result;
        if(productMatch){
          if(!uuidPattern.test(productMatch[1]))return json({error:"Invalid product ID"},400);
          result=await pool.query("UPDATE equb_products SET plan_id=$1,name=$2,brand=$3,model=$4,specifications=$5,warranty=$6,description=$7,estimated_value=$8,is_active=$9,updated_at=now() WHERE id=$10 RETURNING *",[...vals,productMatch[1]]);
        }else result=await pool.query("INSERT INTO equb_products(plan_id,name,brand,model,specifications,warranty,description,estimated_value,is_active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",vals);
        if(!result.rowCount)return json({error:"Product not found"},404);
        await pool.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,$2,'equb_product',$3,$4::jsonb)",[admin.id,productMatch?"product_updated":"product_created",result.rows[0].id,JSON.stringify({plan_id:body.plan_id})]);
        return json({product:await productMedia(result.rows[0])},productMatch?200:201);
      }
      const mediaMatch=path.match(/^\/admin\/products\/([0-9a-f-]{36})\/(photo|video)$/i);
      if(mediaMatch&&request.method==="POST"){
        if(!hasPermission(admin,"plans"))return json({error:"Permission denied"},403);
        const id=mediaMatch[1],kind=mediaMatch[2];
        if(!uuidPattern.test(id))return json({error:"Invalid product ID"},400);
        const type=(request.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();
        const allowed=kind==="photo"?{"image/jpeg":"jpg","image/png":"png","image/webp":"webp"}:{"video/mp4":"mp4","video/quicktime":"mov"};
        if(!Object.hasOwn(allowed,type))return json({error:"Unsupported file type"},415);
        const exists=await pool.query("SELECT id FROM equb_products WHERE id=$1",[id]);
        if(!exists.rowCount)return json({error:"Product not found"},404);
        const bytes=await readMedia(request,(kind==="photo"?5:20)*1024*1024);
        if(!bytes)return json({error:"File too large or missing"},413);
        if(!validMedia(bytes,type))return json({error:"File content does not match its type"},415);
        const key="products/"+id+"/"+kind+"-"+randomUUID()+"."+allowed[type];
        await storageClient().send(new PutObjectCommand({Bucket:mediaBucket,Key:key,Body:bytes,ContentType:type,CacheControl:"private, max-age=300"}));
        const column=kind==="photo"?"photo_key":"video_key";
        await pool.query("UPDATE equb_products SET "+column+"=$1,updated_at=now() WHERE id=$2",[key,id]);
        await pool.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'product_media_uploaded','equb_product',$2,$3::jsonb)",[admin.id,id,JSON.stringify({kind,bytes:bytes.length})]);
        return json({success:true,kind});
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