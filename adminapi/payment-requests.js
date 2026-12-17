import { recordSpecialPayment } from "./special.js";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const methods=["bank_transfer","mobile_money"],max=3145728;
const accountFields="id,method,provider,holder,account_number,active,version,updated_at";
const validAmount=v=>/^\d{1,12}(\.\d{1,2})?$/.test(String(v))&&Number(v)>0;
function fail(message,status=409){throw Object.assign(new Error(message),{httpStatus:status})}
async function tx(pool,fn){const db=await pool.connect();try{await db.query("BEGIN");const r=await fn(db);await db.query("COMMIT");return r}catch(e){await db.query("ROLLBACK").catch(()=>{});throw e}finally{db.release()}}
export async function verifyUnusedReference(db,ref,requestId=null){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",[ref]);
 const q=await db.query("SELECT 1 FROM payment_records WHERE upper(trim(reference_no))=$1 UNION ALL SELECT 1 FROM special_equb_payments WHERE upper(trim(reference_no))=$1 UNION ALL SELECT 1 FROM tilla_payment.requests WHERE reference_no=$1 AND ($2::uuid IS NULL OR id<>$2::uuid) LIMIT 1",[ref,requestId]);
 if(q.rowCount)fail("Payment reference already used");
}
async function receiptForm(request){
 if(!request.headers.get("content-type")?.startsWith("multipart/form-data;")||!request.body)fail("Receipt is required",400);
 if(Number(request.headers.get("content-length")||0)>max+65536)fail("Receipt too large",413);
 const reader=request.body.getReader(),parts=[];let n=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>max+65536){await reader.cancel();fail("Receipt too large",413)}parts.push(Buffer.from(value))}}finally{reader.releaseLock()}
 let f;try{f=await new Response(Buffer.concat(parts,n),{headers:{"content-type":request.headers.get("content-type")}}).formData()}catch{fail("Invalid upload",400)}
 const file=f.get("receipt");if(!file||typeof file.arrayBuffer!=="function"||!file.size||file.size>max)fail("Receipt is required (max 3 MB)",400);
 const b=Buffer.from(await file.arrayBuffer()),t=file.type;
 const ok=t==="application/pdf"?b.toString("ascii",0,5)==="%PDF-":t==="image/jpeg"?b[0]===255&&b[1]===216&&b[2]===255:t==="image/png"?b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):t==="image/webp"&&b.toString("ascii",0,4)==="RIFF"&&b.toString("ascii",8,12)==="WEBP";
 if(!ok)fail("Use PDF, JPG, PNG or WebP",400);return {f,b,t};
}
async function regularTarget(db,id,member,when){
 const r=await db.query("SELECT em.id FROM equb_memberships em JOIN members m ON m.id=em.member_id JOIN equb_groups g ON g.id=em.group_id WHERE em.id=$1 AND em.member_id=$2 AND em.status='active' AND m.status='active' AND g.status='active' AND g.started_at IS NOT NULL AND $3::timestamptz>=g.started_at AND $3::timestamptz>=em.joined_at FOR UPDATE OF g,em,m",[id,member,when]);
 if(!r.rowCount)fail("Payment opens only after the Equb has started");
}
async function specialTarget(db,id,member,when,amount){
 const r=await db.query("SELECT e.*,s.remaining FROM special_equb_enrollments e JOIN members m ON m.id=e.member_id JOIN special_equb_summary s ON s.id=e.id WHERE e.id=$1 AND e.member_id=$2 AND m.status='active' AND e.status IN ('awaiting_payment','active','received') FOR UPDATE OF e,m",[id,member]);const e=r.rows[0];
 if(!e||Date.parse(when)<Date.parse(e.accepted_at)||(e.started_at&&Date.parse(when)<Date.parse(e.started_at))||(!e.started_at&&Number(amount)<Number(e.daily_amount))||Number(amount)>Number(e.remaining))fail("Invalid payment for this special Equb");
}
const listing="r.id,r.membership_id,r.enrollment_id,r.account_snapshot,r.amount::text,r.reference_no,r.payment_date,r.status,r.review_note,r.created_at,r.reviewed_at,COALESCE(g.group_name,e.plan_name) AS plan_name,em.share_no";
const joins=" FROM tilla_payment.requests r LEFT JOIN equb_memberships em ON em.id=r.membership_id LEFT JOIN equb_groups g ON g.id=em.group_id LEFT JOIN special_equb_enrollments e ON e.id=r.enrollment_id";
export async function handlePaymentMember(request,path,{pool,json,authenticatedMember}){
 try{
 const member=await authenticatedMember(request,true);if(!member)return json({error:"Active member required"},403);
 if(path==="/member/payment-accounts"&&request.method==="GET")return json({accounts:(await pool.query("SELECT "+accountFields+" FROM tilla_payment.accounts WHERE active ORDER BY provider,holder")).rows});
 if(path==="/member/payment-requests"&&request.method==="GET")return json({requests:(await pool.query("SELECT "+listing+joins+" WHERE r.member_id=$1 ORDER BY r.created_at DESC LIMIT 200",[member.id])).rows});
 if(path!=="/member/payment-requests"||request.method!=="POST")return json({error:"Method not allowed"},405);
 const {f,b,t}=await receiptForm(request);
 const account=f.get("account_id"),version=f.get("version"),id=f.get("target_id"),kind=f.get("kind"),amount=f.get("amount"),ref=String(f.get("reference_no")||"").trim().toUpperCase(),date=Date.parse(String(f.get("payment_date")||""));
 if(!uuid.test(account||"")||!uuid.test(version||"")||!uuid.test(id||"")||!["membership","special"].includes(kind)||!validAmount(amount)||ref.length<3||ref.length>120||!Number.isFinite(date)||date>Date.now())fail("Invalid payment details",400);
 const when=new Date(date).toISOString();
 const result=await tx(pool,async db=>{
 await verifyUnusedReference(db,ref);
 const a=(await db.query("SELECT "+accountFields+" FROM tilla_payment.accounts WHERE id=$1 AND version=$2 AND active FOR SHARE",[account,version])).rows[0];if(!a)fail("Account changed. Refresh and verify the recipient before submitting.");
 if(kind==="membership")await regularTarget(db,id,member.id,when);else await specialTarget(db,id,member.id,when,amount);
 const r=await db.query("INSERT INTO tilla_payment.requests(member_id,membership_id,enrollment_id,account_id,account_snapshot,amount,reference_no,payment_date,receipt_type,receipt) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10) RETURNING id,status",[member.id,kind==="membership"?id:null,kind==="special"?id:null,account,JSON.stringify({method:a.method,provider:a.provider,holder:a.holder,account_number:a.account_number}),amount,ref,when,t,b]);return r.rows[0]});
 return json({request:result},201);
 }catch(e){return json({error:e.httpStatus?e.message:e.code==="23505"?"Payment reference already used":"Payment service unavailable"},e.httpStatus||(e.code==="23505"?409:503))}
}
export async function handlePaymentAdmin(request,path,{pool,json,admin,hasPermission,allowedOrigin}){
 if(!hasPermission(admin,"payments"))return json({error:"Permission denied"},403);
 const canManage=["master_admin","main_admin"].includes(admin.role);
 try{
 if(path==="/admin/payment-accounts"&&request.method==="GET")return json({accounts:(await pool.query("SELECT "+accountFields+" FROM tilla_payment.accounts ORDER BY active DESC,provider,holder")).rows,can_manage:canManage});
 const accountMatch=path.match(/^\/admin\/payment-accounts\/([a-f0-9-]{36})$/i);
 if((path==="/admin/payment-accounts"&&request.method==="POST")||(accountMatch&&uuid.test(accountMatch[1])&&request.method==="PATCH")){
 if(!canManage)fail("Permission denied",403);
 const b=await request.json();const provider=String(b.provider||"").trim(),holder=String(b.holder||"").trim(),number=String(b.account_number||"").trim();
 if(!methods.includes(b.method)||provider.length<2||provider.length>100||holder.length<2||holder.length>150||number.length<3||number.length>100||typeof b.active!=="boolean"||/[\r\n\t]/.test(number))fail("Invalid account details",400);
 const result=await tx(pool,async db=>{
 const args=[b.method,provider,holder,number,b.active,admin.id];
 const r=accountMatch?await db.query("UPDATE tilla_payment.accounts SET method=$1,provider=$2,holder=$3,account_number=$4,active=$5,updated_by=$6,version=gen_random_uuid(),updated_at=now() WHERE id=$7 AND version=$8 RETURNING "+accountFields,[...args,accountMatch[1],uuid.test(b.version||"")?b.version:null]):await db.query("INSERT INTO tilla_payment.accounts(method,provider,holder,account_number,active,updated_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING "+accountFields,args);
 if(!r.rowCount)fail("Account changed. Reload and try again.");
 await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,$2,'payment_account',$3,jsonb_build_object('provider',$4::text,'active',$5::boolean))",[admin.id,accountMatch?"payment_account_updated":"payment_account_created",r.rows[0].id,provider,b.active]);return r.rows[0]});return json({account:result},accountMatch?200:201);
 }
 if(path==="/admin/payment-requests"&&request.method==="GET"){
 const u=new URL(request.url),status=u.searchParams.get("status")||"pending",page=Math.max(1,Math.min(10000,parseInt(u.searchParams.get("page"),10)||1));if(!["pending","approved","rejected","all"].includes(status))fail("Invalid status",400);
 const r=await pool.query("SELECT "+listing+",m.full_name,m.member_no"+joins+" JOIN members m ON m.id=r.member_id WHERE ($1='all' OR r.status=$1) ORDER BY r.created_at DESC,r.id DESC LIMIT 51 OFFSET $2",[status,(page-1)*50]);return json({requests:r.rows.slice(0,50),has_more:r.rows.length>50,page});
 }
 const match=path.match(/^\/admin\/payment-requests\/([a-f0-9-]{36})(\/receipt)?$/i);if(!match||!uuid.test(match[1]))return json({error:"Not found"},404);
 if(match[2]&&request.method==="GET"){const r=(await pool.query("SELECT receipt,receipt_type FROM tilla_payment.requests WHERE id=$1",[match[1]])).rows[0];if(!r)fail("Not found",404);const ext={"application/pdf":"pdf","image/jpeg":"jpg","image/png":"png","image/webp":"webp"}[r.receipt_type];return new Response(r.receipt,{headers:{"content-type":r.receipt_type,"content-disposition":"attachment; filename=receipt."+ext,"access-control-allow-origin":allowedOrigin,"access-control-expose-headers":"content-disposition","cache-control":"no-store","x-content-type-options":"nosniff"}})}
 if(match[2]||request.method!=="PATCH")return json({error:"Method not allowed"},405);
 const b=await request.json(),note=String(b.note||"").trim();if(!["approved","rejected"].includes(b.status)||note.length>500||(b.status==="rejected"&&!note)||(b.status==="approved"&&b.confirmed!==true))fail("Review details required",400);
 const result=await tx(pool,async db=>{
 const r=(await db.query("SELECT id,member_id,membership_id,enrollment_id,amount,reference_no,payment_date,account_snapshot,status FROM tilla_payment.requests WHERE id=$1 FOR UPDATE",[match[1]])).rows[0];if(!r||r.status!=="pending")fail("Payment already processed");
 let recorded=null;
 if(b.status==="approved"){
 await verifyUnusedReference(db,r.reference_no,r.id);
 if(r.membership_id){await regularTarget(db,r.membership_id,r.member_id,r.payment_date);const q=await db.query("INSERT INTO payment_records(member_id,membership_id,amount,currency,payment_date,payment_method,reference_no,status,verified_by,verified_at,notes) VALUES($1,$2,$3,'ETB',$4,$5,$6,'approved',$7,now(),'Member submitted receipt') RETURNING id",[r.member_id,r.membership_id,r.amount,r.payment_date,r.account_snapshot.method,r.reference_no,admin.id]);recorded=q.rows[0].id;}
 else{const s=await recordSpecialPayment(db,r.enrollment_id,{amount:r.amount,payment_method:r.account_snapshot.method,payment_date:r.payment_date,reference_no:r.reference_no},admin,r.id);recorded=s.paymentId;}
 }
 await db.query("UPDATE tilla_payment.requests SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=now(),recorded_payment_id=$5 WHERE id=$1",[r.id,b.status,note||null,admin.id,recorded]);
 await db.query("INSERT INTO audit_logs(actor_admin_id,action,entity_type,entity_id,details) VALUES($1,'member_payment_reviewed','payment_request',$2,jsonb_build_object('status',$3::text))",[admin.id,r.id,b.status]);
 await db.query("INSERT INTO member_notifications(member_id,event_key,title,message,destination) VALUES($1,$2,$3,$4,'payments') ON CONFLICT DO NOTHING",[r.member_id,"payment-request:"+r.id,b.status==="approved"?"ክፍያዎ ጸድቋል":"ክፍያዎ አልጸደቀም",String(r.amount)+" ብር · "+r.reference_no+(note?" · "+note:"")]);return {id:r.id,status:b.status}});
 return json({request:result});
 }catch(e){return json({error:e.httpStatus?e.message:e.code==="23505"?"Duplicate payment reference or account":"Payment service unavailable"},e.httpStatus||(e.code==="23505"?409:503))}
}
