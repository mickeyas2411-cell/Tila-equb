import {customPlan,getCustomSettings} from "./special-custom.js";
import {verifyUnusedReference} from "./payment-requests.js";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
const bucket="tilla-equb-special-documents";
const version="special-105-v1";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const methods=["cash","bank_transfer","mobile_money","other"];
const docTypes=["cheque","vehicle_libre","property_map"];
const types=["application/pdf","image/jpeg","image/png","image/webp"];
let storage;
function client(){return storage ||= new S3Client({endpoint:process.env.AWS_ENDPOINT_URL_S3,region:process.env.AWS_REGION,forcePathStyle:true,requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"})}
function money(v){return /^\d{1,12}(\.\d{1,2})?$/.test(String(v))&&Number(v)>0}
function reference(v){return typeof v==="string"&&v.trim().length>=3&&v.trim().length<=120?v.trim().toUpperCase():null}
function agreement(p){return {version,plan:p.name_am||p.plan_name,daily_amount:String(p.contribution_amount??p.daily_amount),payout_amount:String(p.payout_amount),total_days:105,payout_day:45,document_day:40,penalty:0,document_types:docTypes,office_collection:true,missed_payments:"catch_up_without_penalty",handover:"day_45_or_later_after_45_daily_payments_and_approved_collateral_and_original_at_office",remaining_payments:"daily_until_105_payments_total"}}
const fields="id,plan_id,plan_name,daily_amount,payout_amount,total_days,payout_day,agreement_version,agreement,accepted_at,start_date,started_at,received_at,status,paid,total_amount,before_payout,remaining,day_no,payout_date,finish_date,document_id,document_type,document_status,review_note,ready_for_office";
async function summary(db,id){return (await db.query("SELECT "+fields+" FROM special_equb_summary WHERE id=$1",[id])).rows[0]}
async function transact(pool,fn){const db=await pool.connect();try{await db.query("BEGIN");const result=await fn(db);await db.query("COMMIT");return result}catch(e){await db.query("ROLLBACK").catch(()=>{});throw e}finally{db.release()}}
function failure(message,status=409){const e=new Error(message);e.httpStatus=status;throw e}
async function fileBytes(request,max){if(Number(request.headers.get("content-length")||0)>max||!request.body)failure("File too large",413);let size=0;const parts=[];const reader=request.body.getReader();try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();failure("File too large",413)}parts.push(Buffer.from(value))}}finally{reader.releaseLock()}return Buffer.concat(parts,size)}
function validFile(b,t){if(t==="application/pdf")return b.length>5&&b.toString("ascii",0,5)==="%PDF-";if(t==="image/jpeg")return b.length>3&&b[0]===255&&b[1]===216&&b[2]===255;if(t==="image/png")return b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));return t==="image/webp"&&b.toString("ascii",0,4)==="RIFF"&&b.toString("ascii",8,12)==="WEBP"}
async function owned(db,id,member,lock=false){let r=await db.query("SELECT * FROM special_equb_enrollments WHERE id=$1 AND member_id=$2"+(lock?" FOR UPDATE":""),[id,member.id]);if(!r.rowCount)failure("Not found",404);return r.rows[0]}
export async function handleSpecialMember(request,path,{pool,json,authenticatedMember,faydaConfigured}){
 try{
  const member=await authenticatedMember(request,false);if(!member)return json({error:"Member required"},401);
  if(path==="/member/special"&&request.method==="GET"){const r=await pool.query("SELECT "+fields+" FROM special_equb_summary WHERE member_id=$1 ORDER BY created_at DESC",[member.id]);return json({enrollments:r.rows})}
  if(path==="/member/special"&&request.method==="POST"){
   const b=await request.json();const custom=b?.custom===true;if((custom?b.plan_id!==null:!uuid.test(b?.plan_id||""))||b.accepted!==true||b.version!==version||!money(b.daily_amount)||!money(b.payout_amount))return json({error:"Agreement required"},400);
   if(faydaConfigured()){const v=await pool.query("SELECT 1 FROM member_fayda_verifications WHERE member_id=$1",[member.id]);if(!v.rowCount)return json({error:"Fayda verification required"},428)}
   const result=await transact(pool,async db=>{
    const p=custom?customPlan(b,await getCustomSettings(db,true)):(await db.query("SELECT id,name_am,contribution_amount,payout_amount FROM equb_plans WHERE id=$1 AND category='special' AND is_active AND interval_days=1 AND contribution_amount>0 AND payout_amount>0 FOR SHARE",[b.plan_id])).rows[0];
    if(!p||Number(p.contribution_amount)!==Number(b.daily_amount)||Number(p.payout_amount)!==Number(b.payout_amount))failure("Plan changed; review agreement again");
    if(!(await db.query("SELECT id FROM members WHERE id=$1 AND status IN ('pending','active') FOR UPDATE",[member.id])).rowCount)failure("Member not eligible",403);
    const prev=custom?await db.query("SELECT id FROM special_equb_enrollments WHERE member_id=$1 AND plan_id IS NULL AND daily_amount=$2 AND status IN ('awaiting_payment','active','received')",[member.id,p.contribution_amount]):await db.query("SELECT id FROM special_equb_enrollments WHERE member_id=$1 AND plan_id=$2 AND status IN ('awaiting_payment','active','received')",[member.id,p.id]);if(prev.rowCount)return summary(db,prev.rows[0].id);
    const ins=await db.query("INSERT INTO special_equb_enrollments(member_id,plan_id,plan_name,daily_amount,payout_amount,agreement_version,agreement) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id",[member.id,p.id,p.name_am,p.contribution_amount,p.payout_amount,version,JSON.stringify({...agreement(p),...(custom?{custom:true,settings_version:p.settings_version}:{})})]);return summary(db,ins.rows[0].id)
   });return json({enrollment:result},201)
  }
  let match=path.match(/^\/member\/special\/([a-f0-9-]{36})\/(payments|document)$/i);
  if(!match||!uuid.test(match[1]))return json({error:"Not found"},404);
  const id=match[1];await owned(pool,id,member);
  if(match[2]==="payments"&&request.method==="GET"){const r=await pool.query("SELECT id,amount,payment_method,payment_date,reference_no FROM special_equb_payments WHERE enrollment_id=$1 ORDER BY payment_date DESC,id DESC",[id]);return json({payments:r.rows})}
  if(match[2]==="document"&&request.method==="POST"){
   if(member.status!=="active")return json({error:"Active member required"},403);
   const type=new URL(request.url).searchParams.get("type"),mime=request.headers.get("content-type")?.split(";")[0];if(!docTypes.includes(type)||!types.includes(mime))return json({error:"Unsupported file"},400);
   const existing=await summary(pool,id);if(existing.day_no<40||existing.status!=="active")return json({error:"Documents open from day 40"},409);
   if(["pending","approved"].includes(existing.document_status))return json({error:"A document already awaits review or is approved"},409);
   const buffer=await fileBytes(request,8388608);if(!validFile(buffer,mime))return json({error:"Invalid file"},400);
   const result=await transact(pool,async db=>{await owned(db,id,member,true);const s=await summary(db,id);if(s.day_no<40||s.status!=="active"||["pending","approved"].includes(s.document_status))failure("Document is not available for upload");const key=id+"/"+randomUUID();await client().send(new PutObjectCommand({Bucket:bucket,Key:key,Body:buffer,ContentType:mime,CacheControl:"no-store"}));await db.query("INSERT INTO special_equb_documents(enrollment_id,document_type,storage_key,content_type,size_bytes) VALUES($1,$2,$3,$4,$5)",[id,type,key,mime,buffer.length]);return summary(db,id)});return json({enrollment:result},201)
  }
  return json({error:"Not found"},404)
 }catch(e){return json({error:e.httpStatus?e.message:"Special equb service unavailable"},e.httpStatus||503)}
}
export async function handleSpecialAdmin(request,path,{pool,json,admin,hasPermission,allowedOrigin}){
 try{
  if(!hasPermission(admin,"payments"))return json({error:"Permission denied"},403);
  const canReview=hasPermission(admin,"members");
  if(path==="/admin/special"&&request.method==="GET"){
   const q=(new URL(request.url).searchParams.get("q")||"").trim().slice(0,100);
   const r=await pool.query("SELECT "+fields.split(",").map(x=>"s."+x).join(",")+",m.full_name,m.member_no,m.status AS member_status FROM special_equb_summary s JOIN members m ON m.id=s.member_id WHERE ($1='' OR m.full_name ILIKE '%'||$1||'%' OR m.member_no ILIKE '%'||$1||'%') ORDER BY s.created_at DESC LIMIT 200",[q]);return json({enrollments:r.rows,can_review:canReview})
  }
  const m=path.match(/^\/admin\/special\/([a-f0-9-]{36})\/(payment|payments|document|review|handover)$/i);if(!m||!uuid.test(m[1]))return json({error:"Not found"},404);const id=m[1],op=m[2];
  if(op==="payments"&&request.method==="GET"){const r=await pool.query("SELECT id,amount,payment_date,payment_method,reference_no FROM special_equb_payments WHERE enrollment_id=$1 ORDER BY payment_date DESC,id DESC",[id]);return json({payments:r.rows})}
  if(op==="document"&&request.method==="GET"){
   if(!canReview)return json({error:"Permission denied"},403);
   const d=(await pool.query("SELECT storage_key,content_type,document_type,size_bytes FROM special_equb_documents WHERE enrollment_id=$1 ORDER BY uploaded_at DESC,id DESC LIMIT 1",[id])).rows[0];if(!d)return json({error:"Not found"},404);
   const response=await client().send(new GetObjectCommand({Bucket:bucket,Key:d.storage_key}));const bytes=await response.Body.transformToByteArray();
   return new Response(bytes,{headers:{"Content-Type":"application/octet-stream","Content-Disposition":"attachment; filename=guarantee."+(d.content_type==="application/pdf"?"pdf":d.content_type==="image/jpeg"?"jpg":d.content_type==="image/png"?"png":"webp"),"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Access-Control-Allow-Origin":allowedOrigin,"Access-Control-Expose-Headers":"Content-Disposition"}})
  }
  if(request.method!=="POST")return json({error:"Method not allowed"},405);
  const b=await request.json();
  if(op==="payment"){
   const ref=reference(b.reference_no),when=Date.parse(b.payment_date);
   if(!ref||!money(b.amount)||!methods.includes(b.payment_method)||!Number.isFinite(when)||when>Date.now()||b.confirmed!==true)return json({error:"Invalid confirmed payment"},400);
   const result=await transact(pool,db=>recordSpecialPayment(db,id,b,admin));return json({enrollment:result.enrollment},201)
  }
  if(!canReview)return json({error:"Permission denied"},403);
  if(op==="review"){
   if(!["approved","rejected"].includes(b.status)||!uuid.test(b.document_id||"")||(b.status==="rejected"&&!String(b.note||"").trim()))return json({error:"Review status and reason required"},400);
   const result=await transact(pool,async db=>{await db.query("SELECT id FROM special_equb_enrollments WHERE id=$1 FOR UPDATE",[id]);const d=await db.query("UPDATE special_equb_documents SET status=$3,reviewed_by=$4,reviewed_at=now(),review_note=$5 WHERE enrollment_id=$1 AND id=$2 AND status='pending' RETURNING id",[id,b.document_id,b.status,admin.id,String(b.note||"").slice(0,500)]);if(!d.rowCount)failure("Document already reviewed");const e=(await db.query("SELECT member_id,plan_name FROM special_equb_enrollments WHERE id=$1",[id])).rows[0];await db.query("INSERT INTO member_notifications(member_id,event_key,title,message,destination) VALUES($1,$2,$3,$4,'myEqub') ON CONFLICT DO NOTHING",[e.member_id,"special-doc:"+d.rows[0].id,b.status==="approved"?"ዋስትና ጸድቋል":"ዋስትና አልጸደቀም",e.plan_name]);return summary(db,id)});return json({enrollment:result})
  }
  if(op==="handover"){
   const ref=reference(b.reference_no);if(!ref||b.original_verified!==true||b.received_confirmed!==true)return json({error:"Original document and actual office handover must be confirmed"},400);
   const result=await transact(pool,async db=>{const e=(await db.query("SELECT e.*,m.status AS member_status FROM special_equb_enrollments e JOIN members m ON m.id=e.member_id WHERE e.id=$1 FOR UPDATE OF e,m",[id])).rows[0];if(!e||e.member_status!=="active")failure("Member not eligible");const s=await summary(db,id);if(!s.ready_for_office)failure("Day 45, minimum payments and approved collateral required");await db.query("UPDATE special_equb_enrollments SET status=CASE WHEN $4::numeric=0 THEN 'completed' ELSE 'received' END,received_at=now(),received_by=$2,receipt_reference=$3 WHERE id=$1",[id,admin.id,ref,s.remaining]);await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'special_office_handover','special_equb',$2,jsonb_build_object('reference',$3::text,'amount',$4::numeric))",[admin.id,id,ref,e.payout_amount]);return summary(db,id)});return json({enrollment:result})
  }
  return json({error:"Not found"},404)
 }catch(e){return json({error:e.code==="23505"?"Reference already used":e.httpStatus?e.message:"Special equb service unavailable"},e.code==="23505"?409:e.httpStatus||503)}
}
export async function enqueueSpecialNotifications(pool){
 await pool.query("INSERT INTO member_notifications(member_id,event_key,title,message,destination) SELECT s.member_id,'special-start:'||s.id,'የ105 ቀን ልዩ እቁብዎ ተጀምሯል',s.plan_name,'myEqub' FROM special_equb_summary s WHERE s.started_at IS NOT NULL ON CONFLICT DO NOTHING");
 await pool.query("INSERT INTO member_notifications(member_id,event_key,title,message,destination) SELECT s.member_id,'special-doc40:'||s.id,'የዋስትና ማስረጃ ያስገቡ','ቼክ፣ ሊብሬ ወይም ካርታ መርጠው ያስገቡ።','myEqub' FROM special_equb_summary s WHERE s.status='active' AND s.day_no>=40 AND s.document_status IS DISTINCT FROM 'approved' ON CONFLICT DO NOTHING");
 await pool.query("INSERT INTO member_notifications(member_id,event_key,title,message,destination) SELECT s.member_id,'special-due:'||s.id||':'||(now() AT TIME ZONE 'Africa/Addis_Ababa')::date,'የልዩ እቁብ ክፍያ ማስታወሻ',s.plan_name||' · የቀረ ክፍያ ይመልከቱ።','myEqub' FROM special_equb_summary s WHERE s.status IN ('active','received') AND s.paid<s.daily_amount*s.day_no AND s.remaining>0 ON CONFLICT DO NOTHING");
 await pool.query("INSERT INTO member_notifications(member_id,event_key,title,message,destination) SELECT s.member_id,'special-office:'||s.id,'ቢሮ ለርክክብ ይምጡ','ዋናውን የዋስትና ማስረጃ ይዘው ይምጡ።','myEqub' FROM special_equb_summary s WHERE s.ready_for_office ON CONFLICT DO NOTHING");
}

export async function recordSpecialPayment(db,id,b,admin,requestId=null){
 const ref=reference(b.reference_no),when=Date.parse(b.payment_date);
 await verifyUnusedReference(db,ref,requestId);
     const e=(await db.query("SELECT e.*,m.status AS member_status FROM special_equb_enrollments e JOIN members m ON m.id=e.member_id WHERE e.id=$1 FOR UPDATE OF e,m",[id])).rows[0];if(!e||e.member_status!=="active"||e.status==="completed")failure("Member or plan is not active");
    const s=await summary(db,id);const amount=Number(b.amount);
    if(amount>Number(s.remaining)||(!e.started_at&&amount<Number(e.daily_amount))||when<Date.parse(e.accepted_at)||(e.started_at&&when<Date.parse(e.started_at)))failure("Payment exceeds balance, precedes enrollment or is below first daily amount");
    const pay=await db.query("INSERT INTO special_equb_payments(enrollment_id,amount,reference_no,payment_method,payment_date,recorded_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",[id,b.amount,ref,b.payment_method,new Date(when).toISOString(),admin.id]);
    if(e.status==="awaiting_payment")await db.query("UPDATE special_equb_enrollments SET status='active',started_at=$2,start_date=($2::timestamptz AT TIME ZONE 'Africa/Addis_Ababa')::date WHERE id=$1",[id,new Date(when).toISOString()]);
    if(e.status==="received"&&Math.round((Number(s.remaining)-amount)*100)===0)await db.query("UPDATE special_equb_enrollments SET status='completed' WHERE id=$1",[id]);
    await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'special_payment_recorded','special_equb',$2,jsonb_build_object('payment_id',$3::text))",[admin.id,id,pay.rows[0].id]);
    await db.query("INSERT INTO member_notifications(member_id,event_key,title,message,destination) VALUES($1,$2,'የልዩ እቁብ ክፍያ ተመዝግቧል',$3,'myEqub') ON CONFLICT DO NOTHING",[e.member_id,"special-payment:"+pay.rows[0].id,e.plan_name]);return {enrollment:await summary(db,id),paymentId:pay.rows[0].id}
}
