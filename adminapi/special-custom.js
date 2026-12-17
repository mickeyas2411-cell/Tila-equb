// Custom special plan settings; no default financial limits are assumed.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const maxDailyCents=Math.floor(99999999999999/105);
export function cents(value){
 if(!/^\d{1,12}(\.\d{1,2})?$/.test(String(value)))return null;
 const [a,b=""]=String(value).split("."),n=Number(a)*100+Number(b.padEnd(2,"0"));
 return Number.isSafeInteger(n)&&n>0?n:null;
}
export function decimal(n){return Math.floor(n/100)+"."+String(n%100).padStart(2,"0")}
const fields="min_daily::text,max_daily::text,version,updated_at";
export async function getCustomSettings(db,lock=false){
 const r=await db.query("SELECT "+fields+" FROM tilla_payment.special_custom_settings WHERE singleton=true"+(lock?" FOR SHARE":""));
 return r.rows[0]||null
}
export async function handlePublicCustom(request,{pool,json}){
 if(request.method!=="GET")return json({error:"Method not allowed"},405);
 try{return json({settings:await getCustomSettings(pool)})}catch{return json({error:"Settings unavailable"},503)}
}
export async function handleAdminCustom(request,{pool,json,admin,hasPermission}){
 if(!hasPermission(admin,"plans"))return json({error:"Permission denied"},403);
 const canManage=["master_admin","main_admin"].includes(admin.role);
 try{
  if(request.method==="GET")return json({settings:await getCustomSettings(pool),can_manage:canManage});
  if(request.method!=="PATCH")return json({error:"Method not allowed"},405);
  if(!canManage)return json({error:"Permission denied"},403);
  const b=await request.json(),min=cents(b?.min_daily),max=cents(b?.max_daily),old=b?.version??null;
  if(min===null||max===null||min>max||max>maxDailyCents||(old!==null&&!uuid.test(old)))return json({error:"Invalid minimum or maximum daily amount"},400);
  const db=await pool.connect();try{
   await db.query("BEGIN");const args=[decimal(min),decimal(max),admin.id];
   const r=old?await db.query("UPDATE tilla_payment.special_custom_settings SET min_daily=$1,max_daily=$2,updated_by=$3,updated_at=now(),version=gen_random_uuid() WHERE singleton=true AND version=$4 RETURNING "+fields,[...args,old]):await db.query("INSERT INTO tilla_payment.special_custom_settings(min_daily,max_daily,updated_by) VALUES($1,$2,$3) ON CONFLICT(singleton) DO NOTHING RETURNING "+fields,args);
   if(!r.rowCount){await db.query("ROLLBACK");return json({error:"Settings changed; reload before saving"},409)}
   await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'special_custom_limits_updated','special_custom_settings','special-custom',jsonb_build_object('min_daily',$2::numeric,'max_daily',$3::numeric))",[admin.id,decimal(min),decimal(max)]);
   await db.query("COMMIT");return json({settings:r.rows[0],can_manage:true})
  }catch(e){await db.query("ROLLBACK").catch(()=>{});throw e}finally{db.release()}
 }catch{return json({error:"Settings unavailable"},503)}
}
export function customPlan(b,settings){
 const n=cents(b.daily_amount),p=cents(b.payout_amount);
 if(!settings||b.settings_version!==settings.version||n===null||n>maxDailyCents||n<cents(settings.min_daily)||n>cents(settings.max_daily)||p!==n*100)return null;
 return {id:null,name_am:"45 ቀን ልዩ እቁብ · "+decimal(n)+" ብር/ቀን (Custom)",contribution_amount:decimal(n),payout_amount:decimal(n*100),settings_version:settings.version}
}
