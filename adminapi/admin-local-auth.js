import {randomBytes,createHash,scrypt,timingSafeEqual} from "node:crypto";
import {promisify} from "node:util";
const derive=promisify(scrypt);
const options={N:32768,r:8,p:3,maxmem:67108864};
export const localTokenPattern=/^tilla_admin_[A-Za-z0-9_-]{43}$/;
const hashToken=t=>createHash("sha256").update(t).digest("hex");
const validPassword=p=>typeof p==="string"&&p.length>=12&&p.length<=128;
const validUsername=u=>typeof u==="string"&&/^[A-Za-z0-9_.-]{3,64}$/.test(u.trim())&&u.trim().toLowerCase()!=="masteradmin";
async function hashPassword(p){
 const salt=randomBytes(16);
 const key=await derive(p,salt,64,options);
 return "scrypt1$"+salt.toString("hex")+"$"+key.toString("hex");
}
async function checkPassword(p,stored){
 if(typeof p!=="string"||p.length>128||!/^scrypt1\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(stored))return false;
 const [,salt,hex]=stored.split("$");
 const key=await derive(p,Buffer.from(salt,"hex"),64,options);
 return timingSafeEqual(key,Buffer.from(hex,"hex"));
}
async function newSession(db,adminId){
 const token="tilla_admin_"+randomBytes(32).toString("base64url");
 await db.query("DELETE FROM admin_local_sessions WHERE admin_id=$1 AND expires_at<=now()",[adminId]);
 await db.query("INSERT INTO admin_local_sessions(token_hash,admin_id,expires_at) VALUES($1,$2,now()+interval '8 hours')",[hashToken(token),adminId]);
 return token;
}
async function transaction(pool,fn){
 const db=await pool.connect();
 try{await db.query("BEGIN");const out=await fn(db);await db.query("COMMIT");return out}
 catch(e){await db.query("ROLLBACK").catch(()=>{});throw e}finally{db.release()}
}
export async function authenticateLocal(pool,token){
 if(!localTokenPattern.test(token))return null;
 const r=await pool.query("SELECT a.id,a.auth_user_id,a.username,a.full_name,a.email,a.role,a.is_active,a.parent_admin_id,a.can_create_admins,a.permissions FROM admin_local_sessions s JOIN admin_users a ON a.id=s.admin_id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.role='main_admin' AND a.auth_user_id IS NULL AND a.email IS NULL AND a.deleted_at IS NULL LIMIT 1",[hashToken(token)]);
 return r.rows[0]||null;
}
export async function createLocalMain(pool,json,admin,body){
 if(admin.role!=="master_admin")return json({error:"Permission denied"},403);
 const {username,full_name,password,permissions,can_create_admins}=body;
 if(!validUsername(username)||typeof full_name!=="string"||!full_name.trim()||full_name.length>160||!validPassword(password))
  return json({error:"Username must be 3–64 letters/numbers or ._-; password 12–128 characters; name is required."},400);
 const clean={};for(const key of ["overview","plans","members","payments","draws","reports","admins","settings"])clean[key]=permissions?.[key]===true;
 const hash=await hashPassword(password);
 try{
  const account=await transaction(pool,async db=>{
   const r=await db.query("INSERT INTO admin_users(username,full_name,auth_user_id,email,role,is_active,parent_admin_id,can_create_admins,permissions) VALUES($1,$2,NULL,NULL,'main_admin',true,$3,$4,$5::jsonb) RETURNING id,username,full_name,email,role,is_active,parent_admin_id,can_create_admins,permissions,created_at",[username.trim(),full_name.trim(),admin.id,can_create_admins===true,JSON.stringify(clean)]);
   const a=r.rows[0];
   await db.query("INSERT INTO admin_local_credentials(admin_id,password_hash) VALUES($1,$2)",[a.id,hash]);
   await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'admin_created','admin_user',$2,jsonb_build_object('username',$3::text,'role','main_admin','login','username'))",[admin.id,a.id,a.username]);
   return a;
  });
  return json({admin:account},201);
 }catch(e){if(e?.code==="23505")return json({error:"Username is already assigned to an admin"},409);throw e}
}
export async function localLogin(pool,json,request){
 let body;try{body=await request.json()}catch{return json({error:"Invalid login"},400)}
 const {username,password}=body||{};
 if(!validUsername(username)||typeof password!=="string"||password.length>128||!password)return json({error:"Invalid login"},401);
 try{
  const result=await transaction(pool,async db=>{
   const r=await db.query("SELECT c.admin_id,c.password_hash,c.failed_attempts,(c.locked_until>now()) AS locked,a.is_active FROM admin_local_credentials c JOIN admin_users a ON a.id=c.admin_id WHERE lower(a.username)=lower($1) AND a.role='main_admin' AND a.auth_user_id IS NULL AND a.email IS NULL AND a.deleted_at IS NULL FOR UPDATE OF c",[username.trim()]);
   const row=r.rows[0];
   if(!row||!row.is_active||row.locked)return null;
   if(!await checkPassword(password,row.password_hash)){
    await db.query("UPDATE admin_local_credentials SET failed_attempts=CASE WHEN locked_until IS NOT NULL AND locked_until<=now() THEN 1 ELSE failed_attempts+1 END,locked_until=CASE WHEN locked_until IS NOT NULL AND locked_until<=now() THEN NULL WHEN failed_attempts+1>=5 THEN now()+interval '15 minutes' ELSE NULL END WHERE admin_id=$1",[row.admin_id]);
    return null;
   }
   await db.query("UPDATE admin_local_credentials SET failed_attempts=0,locked_until=NULL WHERE admin_id=$1",[row.admin_id]);
   return newSession(db,row.admin_id);
  });
  return result?json({token:result}):json({error:"Invalid login or temporarily locked. Try again later."},401);
 }catch{return json({error:"Login service unavailable"},503)}
}
export async function localLogout(pool,json,request,admin){
 const token=(request.headers.get("authorization")||"").slice(7);
 if(!localTokenPattern.test(token))return json({error:"Permission denied"},403);
 await pool.query("DELETE FROM admin_local_sessions WHERE token_hash=$1 AND admin_id=$2",[hashToken(token),admin.id]);
 return json({success:true});
}
export async function changeLocalPassword(pool,json,request,admin){
 const token=(request.headers.get("authorization")||"").slice(7);
 if(!localTokenPattern.test(token)||admin.role!=="main_admin"||admin.email!==null)return json({error:"Permission denied"},403);
 const {currentPassword,newPassword}=await request.json();
 if(!validPassword(newPassword)||typeof currentPassword!=="string"||newPassword===currentPassword||currentPassword.length>128)return json({error:"Invalid password fields"},400);
 const out=await transaction(pool,async db=>{
  const r=await db.query("SELECT password_hash FROM admin_local_credentials WHERE admin_id=$1 FOR UPDATE",[admin.id]);
  if(!r.rowCount||!await checkPassword(currentPassword,r.rows[0].password_hash))return null;
  const active=await db.query("SELECT 1 FROM admin_local_sessions WHERE admin_id=$1 AND token_hash=$2 AND expires_at>now()",[admin.id,hashToken(token)]);
  if(!active.rowCount)return null;
  const hash=await hashPassword(newPassword);
  await db.query("UPDATE admin_local_credentials SET password_hash=$2,failed_attempts=0,locked_until=NULL,changed_at=now() WHERE admin_id=$1",[admin.id,hash]);
  await db.query("DELETE FROM admin_local_sessions WHERE admin_id=$1",[admin.id]);
  await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'admin_password_changed','admin_user',$1,'{}'::jsonb)",[admin.id]);
  return newSession(db,admin.id);
 });
 return out?json({token:out}):json({error:"Current password incorrect or session expired"},401);
}
export async function resetLocalPassword(pool,json,request,admin,targetId){
 if(admin.role!=="master_admin")return json({error:"Permission denied"},403);
 const {password}=await request.json();
 if(!validPassword(password))return json({error:"Password must be 12–128 characters"},400);
 const hash=await hashPassword(password);
 const updated=await transaction(pool,async db=>{
  const r=await db.query("UPDATE admin_local_credentials c SET password_hash=$2,failed_attempts=0,locked_until=NULL,changed_at=now() FROM admin_users a WHERE c.admin_id=$1 AND a.id=c.admin_id AND a.role='main_admin' AND a.email IS NULL AND a.auth_user_id IS NULL AND a.deleted_at IS NULL RETURNING c.admin_id",[targetId,hash]);
  if(!r.rowCount)return false;
  await db.query("DELETE FROM admin_local_sessions WHERE admin_id=$1",[targetId]);
  await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'admin_password_reset','admin_user',$2,'{}'::jsonb)",[admin.id,targetId]);
  return true;
 });
 return updated?json({success:true}):json({error:"Username-only Main Admin not found"},404);
}
