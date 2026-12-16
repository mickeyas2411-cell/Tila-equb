import webpush from "web-push";
const endpointHosts=new Set(["fcm.googleapis.com","updates.push.services.mozilla.com","push.services.mozilla.com","web.push.apple.com","wns2-par02p.notify.windows.com"]);
function validSubscription(s){
 try{const u=new URL(s.endpoint);return s.endpoint.length<=2048&&u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&!u.hash&&(endpointHosts.has(u.hostname)||u.hostname.endsWith(".push.apple.com")||u.hostname.endsWith(".notify.windows.com"))&&/^[A-Za-z0-9_-]+$/.test(s.keys.p256dh)&&Buffer.from(s.keys.p256dh,"base64url").length===65&&/^[A-Za-z0-9_-]+$/.test(s.keys.auth)&&Buffer.from(s.keys.auth,"base64url").length===16}catch{return false}
}
async function keys(pool){
 let r=await pool.query("SELECT public_key,private_key FROM tilla_push_keys WHERE id=true");
 if(!r.rowCount){const k=webpush.generateVAPIDKeys();await pool.query("INSERT INTO tilla_push_keys(id,public_key,private_key) VALUES(true,$1,$2) ON CONFLICT DO NOTHING",[k.publicKey,k.privateKey]);r=await pool.query("SELECT public_key,private_key FROM tilla_push_keys WHERE id=true")}
 return r.rows[0];
}
export async function handleNotifications(request,path,{pool,json,authenticatedMember}){
 try{
  const member=await authenticatedMember(request,false);if(!member)return json({error:"Sign in required"},401);
  if(path==="/member/notifications"&&request.method==="GET"){const r=await pool.query("SELECT id,title,message,destination,created_at,read_at FROM member_notifications WHERE member_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100",[member.id]);const count=await pool.query("SELECT count(*)::int AS n FROM member_notifications WHERE member_id=$1 AND read_at IS NULL",[member.id]);return json({notifications:r.rows,unread:count.rows[0].n});}
  if(path==="/member/notifications/read"&&request.method==="POST"){await pool.query("UPDATE member_notifications SET read_at=now() WHERE member_id=$1 AND read_at IS NULL",[member.id]);return json({ok:true});}
  if(path==="/member/push-key"&&request.method==="GET"){return json({public_key:(await keys(pool)).public_key});}
  if(path==="/member/push-subscribe"&&request.method==="POST"){
   const s=await request.json();if(!validSubscription(s))return json({error:"Invalid push subscription"},400);
   await pool.query("INSERT INTO member_push_subscriptions(member_id,endpoint,p256dh,auth) VALUES($1,$2,$3,$4) ON CONFLICT(endpoint) DO UPDATE SET member_id=EXCLUDED.member_id,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth", [member.id,s.endpoint,s.keys.p256dh,s.keys.auth]);return json({ok:true});
  }
  if(path==="/member/push-unsubscribe"&&request.method==="POST"){const b=await request.json();if(typeof b.endpoint!=="string")return json({error:"Invalid endpoint"},400);await pool.query("DELETE FROM member_push_subscriptions WHERE member_id=$1 AND endpoint=$2",[member.id,b.endpoint]);return json({ok:true});}
  return json({error:"Method not allowed"},405);
 }catch{return json({error:"Notification service unavailable"},503)}
}
export async function enqueueNotifications(pool){
 // Start notices are based on an authoritative active group, never on a reservation.
 await pool.query(`INSERT INTO member_notifications(member_id,event_key,title,message,destination,created_at)
 SELECT DISTINCT em.member_id,'start:'||g.id,'እቁብዎ ተጀምሯል',g.group_name||' · የክፍያ መረጃዎን ይመልከቱ።','payments',now()
 FROM equb_groups g JOIN equb_memberships em ON em.group_id=g.id JOIN members m ON m.id=em.member_id
 WHERE (g.status='active' OR (g.status='open' AND EXISTS(SELECT 1 FROM draws d WHERE d.group_id=g.id AND d.round_no=1 AND d.status IN ('scheduled','completed') AND d.payment_window_start<=now()))) AND g.start_date<=(now() AT TIME ZONE 'Africa/Addis_Ababa')::date AND em.status='active' AND m.status='active' ON CONFLICT DO NOTHING`);
 await pool.query(`INSERT INTO member_notifications(member_id,event_key,title,message,destination)
 SELECT DISTINCT em.member_id,'pay:'||d.id,'የክፍያ ጊዜዎ ተከፍቷል',g.group_name||' · ዙር '||d.round_no,'payments'
 FROM draws d JOIN equb_groups g ON g.id=d.group_id JOIN equb_memberships em ON em.group_id=g.id JOIN members m ON m.id=em.member_id
 WHERE g.status IN ('open','active') AND g.start_date<=(now() AT TIME ZONE 'Africa/Addis_Ababa')::date AND d.status='scheduled' AND d.payment_window_start<=now() AND d.payment_deadline>=now() AND em.status='active' AND m.status='active' ON CONFLICT DO NOTHING`);
 await pool.query(`INSERT INTO member_notifications(member_id,event_key,title,message,destination)
 SELECT DISTINCT em.member_id,'deadline:'||d.id,'የክፍያ መጨረሻው ቀርቧል',g.group_name||' · ዙር '||d.round_no,'payments'
 FROM draws d JOIN equb_groups g ON g.id=d.group_id JOIN equb_memberships em ON em.group_id=g.id JOIN members m ON m.id=em.member_id
 WHERE g.status IN ('open','active') AND g.start_date<=(now() AT TIME ZONE 'Africa/Addis_Ababa')::date AND d.status='scheduled' AND d.payment_window_start<=now() AND d.payment_deadline BETWEEN now() AND now()+interval '24 hours' AND em.status='active' AND m.status='active'
 AND COALESCE((SELECT sum(p.amount) FROM payment_records p WHERE p.membership_id=em.id AND p.status='approved' AND trim(p.currency)='ETB' AND p.payment_date BETWEEN d.payment_window_start AND d.payment_deadline),0)<d.required_contribution ON CONFLICT DO NOTHING`);
 await pool.query(`INSERT INTO member_notifications(member_id,event_key,title,message,destination,created_at)
 SELECT p.member_id,'payment:'||p.id,'ክፍያዎ ተረጋግጧል','የተመዘገበውን ክፍያዎን ይመልከቱ።','payments',p.verified_at FROM payment_records p WHERE p.status='approved' AND p.verified_at>=now()-interval '7 days' ON CONFLICT DO NOTHING`);
 await pool.query(`INSERT INTO member_notifications(member_id,event_key,title,message,destination)
 SELECT DISTINCT em.member_id,'draw-soon:'||d.id,'የዕጣ ሰዓት ቀርቧል',g.group_name||' · ዙር '||d.round_no,'draw' FROM draws d JOIN equb_groups g ON g.id=d.group_id JOIN equb_memberships em ON em.group_id=g.id JOIN members m ON m.id=em.member_id WHERE g.status IN ('open','active') AND d.status='scheduled' AND d.draw_date BETWEEN now() AND now()+interval '15 minutes' AND em.status='active' AND m.status='active' ON CONFLICT DO NOTHING`);
 await pool.query(`INSERT INTO member_notifications(member_id,event_key,title,message,destination,created_at)
 SELECT em.member_id,'win:'||d.id,'ዕጣው ለእርስዎ ወጥቷል',g.group_name||' · ዙር '||d.round_no,'draw',d.completed_at FROM draws d JOIN equb_memberships em ON em.id=d.winner_membership_id JOIN equb_groups g ON g.id=d.group_id WHERE d.status='completed' AND d.completed_at>=now()-interval '7 days' ON CONFLICT DO NOTHING`);
 await pool.query(`INSERT INTO member_notifications(member_id,event_key,title,message,destination)
 SELECT DISTINCT em.member_id,'completed:'||g.id,'እቁቡ ተጠናቋል',g.group_name,'myEqub' FROM equb_groups g JOIN equb_memberships em ON em.group_id=g.id WHERE g.status='completed' AND em.status IN ('active','completed') ON CONFLICT DO NOTHING`);
}
export async function deliverPush(pool){
 await pool.query(`INSERT INTO member_push_deliveries(notification_id,subscription_id) SELECT n.id,s.id FROM member_notifications n JOIN member_push_subscriptions s ON s.member_id=n.member_id JOIN members m ON m.id=n.member_id WHERE n.created_at>=s.created_at AND n.created_at>=now()-interval '2 days' AND m.status IN ('active','pending') ON CONFLICT DO NOTHING`);
 const r=await pool.query(`WITH ready AS (SELECT notification_id,subscription_id FROM member_push_deliveries WHERE delivered_at IS NULL AND attempts<5 AND next_attempt_at<=now() ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 50), claimed AS (UPDATE member_push_deliveries x SET attempts=x.attempts+1,next_attempt_at=now()+interval '5 minutes' FROM ready r WHERE x.notification_id=r.notification_id AND x.subscription_id=r.subscription_id RETURNING x.*) SELECT c.notification_id,c.subscription_id,s.endpoint,s.p256dh,s.auth FROM claimed c JOIN member_push_subscriptions s ON s.id=c.subscription_id JOIN member_notifications n ON n.id=c.notification_id AND n.member_id=s.member_id`);
 if(!r.rowCount)return 0;
 const k=await keys(pool);
 let sent=0;
 await Promise.all(r.rows.map(async d=>{try{
  await webpush.sendNotification({endpoint:d.endpoint,keys:{p256dh:d.p256dh,auth:d.auth}},JSON.stringify({title:"ጥላ እቁብ",body:"አዲስ ማሳወቂያ አለዎት። ለመመልከት አፑን ይክፈቱ።"}),{vapidDetails:{subject:"https://mickeyas2411-cell.github.io/Tila-equb/",publicKey:k.public_key,privateKey:k.private_key},TTL:3600,timeout:10000});
  await pool.query("UPDATE member_push_deliveries SET delivered_at=now() WHERE notification_id=$1 AND subscription_id=$2",[d.notification_id,d.subscription_id]);sent++;
 }catch(e){if(e.statusCode===404||e.statusCode===410)await pool.query("DELETE FROM member_push_subscriptions WHERE id=$1",[d.subscription_id]);}}));return sent;
}
