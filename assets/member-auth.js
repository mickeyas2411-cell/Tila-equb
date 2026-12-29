import {createAuthClient} from "https://esm.sh/@neon/auth";
const auth=createAuthClient("https://ep-empty-unit-bgdbm2by.neonauth.c-9.eu-central-1.aws.neon.tech/tilla_equb/auth");
const base="https://br-gentle-shape-bg8nznul-adminapi.compute.c-9.eu-central-1.aws.neon.tech";
const $=id=>document.getElementById(id);
let member=null,pendingEmail="",pendingPhone="",busy=false,identitySession=null;
const notice=s=>window.toast(s);
const err="አገልግሎቱ አልተሳካም። እንደገና ይሞክሩ።";
async function perform(fn){if(busy)return;busy=true;try{await fn()}catch(e){notice(e.message||err)}finally{busy=false}}
function check(result){if(result?.error)throw Error(err);return result?.data}
async function token(){const r=await auth.token();const t=check(r)?.token;if(!t)throw Error("እባክዎ ይግቡ።");window.tillaMemberAccessToken=t;return t}
async function api(path,body){const t=await token();const res=await fetch(base+path,{method:body===undefined?"GET":"POST",headers:{Authorization:"Bearer "+t,...(body===undefined?{}:{"Content-Type":"application/json"})},body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});const data=await res.json();if(!res.ok){const e=new Error(res.status===409?"ጥያቄው አልተሳካም፤ አስተዳደርን ያነጋግሩ።":res.status===403?"አባልነትዎ መጽደቅ አለበት።":err);e.status=res.status;throw e}return data}

/* Emerald dashboard: read-only member information from the existing authenticated API. */
let egHomeEpoch=0,egHistoryEpoch=0;
const egMoney=n=>Number(n).toLocaleString("en-ET",{minimumFractionDigits:2,maximumFractionDigits:2})+" ETB";
const egApprovedTotal=records=>records.filter(x=>x.status==="approved"&&String(x.currency||"ETB").toUpperCase()==="ETB"&&Number.isFinite(Number(x.amount))&&Number(x.amount)>=0).reduce((sum,x)=>sum+Math.round(Number(x.amount)*100),0)/100;
async function egRefreshHome(){
 const seq=++egHomeEpoch,id=member?.id;const number=$("egMember");if(number)number.textContent=member?.member_no?"••••"+String(member.member_no).slice(-4):"—";
 if(!member){window.egSetBalance?.(null);if($("egHistoryRows"))$("egHistoryRows").replaceChildren(card("ታሪክ ለማየት ይግቡ።"));if($("egHistoryTotal"))$("egHistoryTotal").textContent="—";++egHistoryEpoch;return}
 window.egSetBalance?.(null);if(member.status!=="active")return;
 try{const data=await api("/member/payments");if(seq!==egHomeEpoch||member?.id!==id)return;if(Array.isArray(data.payments))window.egSetBalance?.(egApprovedTotal(data.payments))}catch{}
}
function egHistoryRow(title,amount,detail){const row=payNode("div",undefined,"card eg-history-row");row.append(payNode("strong",title),payNode("strong",amount),payNode("span",detail,"muted"));return row}
window.egLoadHistory=async function(kind="all"){
 const seq=++egHistoryEpoch,id=member?.id,root=$("egHistoryRows"),total=$("egHistoryTotal");if(!root||!total)return;
 total.textContent="—";root.replaceChildren();
 if(!member){root.append(card("ታሪክ ለማየት ይግቡ።"));return}
 if(member.status!=="active"){root.append(card("አባልነትዎ መጽደቅ አለበት።"));return}
 if(kind==="shop"){root.append(card("የጥላ ሾፕ ምዝገባና ክፍያ ገና አልተከፈተም።"));return}
 root.append(card("በመጫን ላይ…"));
 const result=await Promise.allSettled([api("/member/payments"),api("/member/payment-requests"),api("/member/special")]);
 if(seq!==egHistoryEpoch||member?.id!==id)return;
 root.replaceChildren();const [p,q,s]=result;
 const regular=p.status==="fulfilled"&&Array.isArray(p.value.payments)?p.value.payments:null;
 const requests=q.status==="fulfilled"&&Array.isArray(q.value.requests)?q.value.requests:null;
 const special=s.status==="fulfilled"&&Array.isArray(s.value.enrollments)?s.value.enrollments:null;
 if(regular)total.textContent=egMoney(egApprovedTotal(regular));
 const section=caption=>root.append(payNode("h3",caption,"eg-profile-label"));
 if(kind==="all"||kind==="regular"){section("መደበኛ እቁብ · የክፍያ መዝገብ");if(!regular)root.append(card("የክፍያ መረጃ አልተገኘም።"));else if(!regular.length)root.append(card("የክፍያ መዝገብ የለም።"));else for(const x of regular.slice().sort((a,b)=>String(b.payment_date||"").localeCompare(String(a.payment_date||"")))){root.append(egHistoryRow((x.group_name||"እቁብ")+" · "+(x.share_no||"—"),String(x.amount)+" "+String(x.currency||"ETB"),([paymentLabels[x.status]||x.status,String(x.payment_date||"").slice(0,10),x.payment_method,x.reference_no].filter(Boolean).join(" · "))))}}
 if(kind==="all"||kind==="special"){section("ልዩ እቁብ · የዕቅድ ሂሳብ");if(!special)root.append(card("የልዩ እቁብ መረጃ አልተገኘም።"));else if(!special.length)root.append(card("የልዩ እቁብ ዕቅድ የለም።"));else for(const x of special)root.append(egHistoryRow(x.plan_name||"ልዩ እቁብ",egMoney(x.paid||0),"የተከፈለ · "+(specialState[x.status]||x.status)+" · ቀሪ "+egMoney(x.remaining||0)))}
 if(kind==="all"){section("የክፍያ ጥያቄዎች");if(!requests)root.append(card("የክፍያ ጥያቄ መረጃ አልተገኘም።"));else if(!requests.length)root.append(card("የክፍያ ጥያቄ የለም።"));else for(const x of requests)root.append(egHistoryRow(x.plan_name||"እቁብ",egMoney(x.amount),[paymentLabels[x.status]||x.status,x.account_snapshot?.provider,x.reference_no].filter(Boolean).join(" · ")))}
};
function updateProfile(){const head=document.querySelector("#profile .profile-head");if(!head)return;head.querySelector("h3").textContent=member?.full_name||"እንግዳ ተጠቃሚ";head.querySelector("p").textContent=member?member.member_no+" · "+(member.status==="active"?"ንቁ አባል":"የአድሚን ማጽደቂያ በመጠባበቅ ላይ"):"እቁቦችን ይመልከቱ፤ ለመቀላቀል ይመዝገቡ።";head.querySelector(".pill").textContent=member?member.status.toUpperCase():"GUEST ACCESS";$("memberSignOut").hidden=!member;$("memberSignOut").style.display=member?"":"none";$("memberGuestButtons").hidden=!!member;$("memberGuestButtons").style.display=member?"none":"";egRefreshHome()}
async function finish(phone){try{member=(await api("/member/me")).member}catch(e){if(e.status!==401)throw e;if(!phone){identitySession=check(await auth.getSession())?.user;if(!identitySession?.email)throw Error("እባክዎ በኢሜይልዎ ይግቡ።");$("signupName").value=identitySession.name||"";$("signupEmail").value=identitySession.email;$("signupPassword").value="";$("signupName").readOnly=true;$("signupEmail").readOnly=true;$("signupPassword").hidden=true;window.go("signup");notice("የስልክ ቁጥርዎን በማስገባት ምዝገባዎን ያጠናቅቁ።");return}member=(await api("/member/register",{phone})).member}updateProfile();if(pendingSpecialId()){await openSpecialPlan(pendingSpecialId())}else if(pendingJoinId()){await continueAfterAuth()}else{window.go("home");if(member.status==="pending")notice("ምዝገባዎ ተመዝግቧል። የአድሚን ማጽደቂያ ይጠብቁ።")}}
window.startRegistration=()=>perform(async()=>{const name=$("signupName").value.trim(),email=$("signupEmail").value.trim(),password=$("signupPassword").value,phone=$("signupPhone").value.replace(/\D/g,"");if(identitySession){if(!/^[79]\d{8}$/.test(phone))throw Error("ትክክለኛ ስልክ ያስገቡ።");await finish("+251"+phone);identitySession=null;$("signupName").readOnly=false;$("signupEmail").readOnly=false;$("signupPassword").hidden=false;return}if(name.length<2||!/^\S+@\S+\.\S+$/.test(email)||!/^[79]\d{8}$/.test(phone)||password.length<12)throw Error("ስም፣ ስልክ፣ ኢሜይል እና ቢያንስ 12 ቁምፊ ፓስወርድ ያስገቡ።");pendingEmail=email;pendingPhone="+251"+phone;check(await auth.signUp.email({email,password,name}));$("otpPhone").textContent=email;window.go("otp")});
window.sendOTP=()=>perform(async()=>{const email=$("memberEmail").value.trim(),password=$("memberPassword").value;if(!email||!password)throw Error("ኢሜይልና ፓስወርድ ያስገቡ።");const result=await auth.signIn.email({email,password});if(result?.error){if(result.error.code==="EMAIL_NOT_VERIFIED"){pendingEmail=email;check(await auth.emailOtp.sendVerificationOtp({email,type:"email-verification"}));$("otpPhone").textContent=email;window.go("otp");return}throw Error("መግባት አልተሳካም።")}await finish("")});
window.verifyMemberOTP=()=>perform(async()=>{const otp=[...document.querySelectorAll("#otp .otp")].map(i=>i.value).join("");if(!/^\d{6}$/.test(otp)||!pendingEmail)throw Error("6 አሃዝ ኮድ ያስገቡ።");check(await auth.emailOtp.verifyEmail({email:pendingEmail,otp}));await finish(pendingPhone)});
window.memberSignOut=()=>perform(async()=>{await disablePush(true).catch(()=>{});check(await auth.signOut());member=null;clearPendingJoin();clearPendingSpecial();$("notificationCount").hidden=true;$("notificationList").replaceChildren();window.tillaMemberAccessToken=undefined;pendingEmail="";pendingPhone="";updateProfile();for(const id of ["myEqub","payments"]){const n=$(id).querySelector(".member-live");if(n)n.replaceChildren()}for(const id of ["memberPaymentSubmit","memberPaymentRequests","specialPaymentList","specialMemberList"])$(id)?.replaceChildren();window.go("home")});
let selectedGroup=null,existingShares=0;
const br=n=>Number(n).toLocaleString("en-ET",{maximumFractionDigits:2})+" Br";
async function continueAfterAuth(){const status=await api("/member/fayda/status");if(status.configured&&!status.verified){window.go("fayda");return}await joinSelected()}
window.joinGroup=button=>perform(async()=>{clearPendingSpecial();const id=button.dataset.group;if(!id)throw Error("የተከፈተ ቡድን ይምረጡ።");const res=await fetch(base+"/public/catalog",{cache:"no-store"});if(!res.ok)throw Error(err);const d=await res.json();const g=d.groups.find(x=>x.id===id);if(!g)throw Error("ክፍት እቁብ አይደለም።");existingShares=0;if(member){const m=await api("/member/memberships");existingShares=m.memberships.filter(x=>x.group_id===id&&["pending","active","suspended"].includes(x.status)).length}selectedGroup=g;const available=Math.max(0,Number(g.member_limit)-Number(g.member_count));const max=Math.min(Number(g.max_shares_per_member||1),existingShares+available);$("shareGroupName").textContent=g.group_name;$("shareAvailability").textContent=available+" ክፍት ድርሻ · በአንድ አባል ከፍተኛ "+g.max_shares_per_member+" · አሁን የያዙት "+existingShares;$("shareUnit").textContent=g.contribution_amount==null?"ክፍያ አልተወሰነም":br(g.contribution_amount)+" / ድርሻ / "+g.interval_days+" ቀን";const input=$("shareTarget");input.min=String(existingShares+1);input.max=String(Math.max(existingShares,max));input.value=String(max>existingShares?existingShares+1:existingShares);input.disabled=max<=existingShares;window.go("joinShares");window.updateTillaShares()});
window.updateTillaShares=()=>{const input=$("shareTarget"),v=Number(input.value),valid=!!selectedGroup&&!input.disabled&&Number.isInteger(v)&&v>=Number(input.min)&&v<=Number(input.max);$("shareConfirm").disabled=!valid;$("shareTotal").textContent=valid&&selectedGroup.contribution_amount!=null?br(v*Number(selectedGroup.contribution_amount))+" / "+selectedGroup.interval_days+" ቀን":input.disabled?"ተጨማሪ ድርሻ የለም።":"—"};
window.stepTillaShares=delta=>{const input=$("shareTarget");if(input.disabled)return;input.value=String(Math.max(Number(input.min),Math.min(Number(input.max),Number(input.value||input.min)+delta)));window.updateTillaShares()};
window.confirmTillaShares=()=>perform(async()=>{window.updateTillaShares();if($("shareConfirm").disabled||!selectedGroup)return;setPendingJoin(selectedGroup.id,Number($("shareTarget").value));if(!member){window.go("signup");return}await continueAfterAuth()});
function card(text){const d=document.createElement("div");d.className="card";d.style.cssText="padding:16px;margin-bottom:10px;white-space:pre-line";d.textContent=text;return d}
const shareStatus={pending:"ማጽደቂያ በመጠባበቅ ላይ",active:"ጸድቋል",withdrawn:"ተሰርዟል",suspended:"ታግዷል"};
async function renderList(screen){const el=$(screen).querySelector(".member-live");if(!el)return;el.replaceChildren(card("በመጫን ላይ…"));if(!member){el.replaceChildren(card("ለማየት ይግቡ።"));return}try{
 const {memberships}=await api("/member/memberships");const groups=new Map();for(const r of memberships){if(!groups.has(r.group_id))groups.set(r.group_id,[]);groups.get(r.group_id).push(r)}
 if(screen==="myEqub"){const blocks=[];for(const shares of groups.values()){const r=shares[0],held=shares.filter(x=>["active","pending","suspended"].includes(x.status)).length;const line=r.group_name+" · "+held+" ድርሻ\n"+(r.group_status==="completed"?"እቁቡ ተጠናቋል":r.group_status==="active"&&r.started_at?"እቁቡ ተጀምሯል":"እቁቡ ገና አልተጀመረም። ክፍያ የለም።")+"\n"+(r.contribution_amount!=null?br(held*Number(r.contribution_amount))+" / "+r.interval_days+" ቀን\n":"")+shares.map(x=>"ድርሻ #"+x.share_no+" · "+(shareStatus[x.status]||x.status)).join("\n");const node=card(line);if(r.group_status==="open"&&held<Number(r.max_shares_per_member)){const b=document.createElement("button");b.className="join";b.style.marginTop="12px";b.dataset.group=r.group_id;b.textContent="ድርሻ ጨምር";b.onclick=()=>window.joinGroup(b);node.append(b)}blocks.push(node)}el.replaceChildren(...(blocks.length?blocks:[card("እቁብ አልተመዘገቡም።")]));return}
 if(member.status!=="active"){el.replaceChildren(card("አባልነትዎ መጽደቅ አለበት።"));return}
 const {payments}=await api("/member/payments");const blocks=[];for(const shares of groups.values()){const r=shares[0],active=shares.filter(x=>x.status==="active").length;if(r.group_status==="active"&&r.started_at&&active>0)blocks.push(card(r.group_name+" · "+active+" ድርሻ\n"+(r.contribution_amount!=null?br(active*Number(r.contribution_amount))+" / "+r.interval_days+" ቀን":"ክፍያ አልተወሰነም")))}
 if(!blocks.length)blocks.push(card("የተጀመረ እቁብ የለም። ክፍያ አይጀመርም።"));
 for(const r of payments)blocks.push(card((r.group_name||"—")+" · ድርሻ #"+(r.share_no||"—")+"\n"+r.amount+" "+r.currency+" · "+({pending:"ማረጋገጫ በመጠባበቅ ላይ",approved:"የተረጋገጠ",rejected:"ውድቅ",reversed:"የተቀለበሰ"}[r.status]||r.status)+"\n"+new Date(r.payment_date).toLocaleDateString("en-GB",{timeZone:"Africa/Addis_Ababa"})+" · "+r.payment_method+"\n"+(r.reference_no||"—")));
 el.replaceChildren(...blocks)
 }catch{el.replaceChildren(card(err))}}
window.loadMemberScreen=async id=>{if(id==="special")await renderCustomSpecial();if(id==="draw"&&member){try{await token();window.loadMemberDraws()}catch{window.tillaMemberAccessToken=undefined}}if(id==="myEqub"||id==="payments"){if(id==="payments")await renderPaymentSubmit();await renderList(id);await renderSpecialMember(id)}if(id==="profile"){if(member){try{member=(await api("/member/me")).member}catch(e){if(e.status===401){member=null;window.tillaMemberAccessToken=undefined}}}updateProfile()}if(id==="digitalId"){const el=$("digitalId").querySelector(".id-person");if(el){el.querySelector("h3").textContent=member?.status==="active"?member.full_name:"ንቁ አባልነት ያስፈልጋል";el.querySelector("p").textContent=member?.status==="active"?"ID: "+member.member_no:"—";el.querySelector(".id-photo").textContent=member?.status==="active"?member.full_name.charAt(0):"—"}}};


const paymentLabels={pending:"ማረጋገጫ በመጠባበቅ ላይ",approved:"የጸደቀ",rejected:"ውድቅ"};
function payNode(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e}
function payField(form,label,input){const l=payNode("label",label);l.append(input);form.append(l);return input}
function payOption(value,text){const o=payNode("option",text);o.value=value;return o}
async function renderPaymentSubmit(){
 const root=$("memberPaymentSubmit"),history=$("memberPaymentRequests");if(!root||!history)return;root.replaceChildren();history.replaceChildren();
 if(!member){root.append(card("ለክፍያ መረጃ መግባት ያስፈልጋል።"));return}if(member.status!=="active"){root.append(card("ክፍያ ለማቅረብ አባልነትዎ መጽደቅ አለበት።"));return}
 root.append(card("የክፍያ መረጃ በመጫን ላይ…"));const memberId=member.id;
 try{
 const [a,m,s,r]=await Promise.all([api("/member/payment-accounts"),api("/member/memberships"),api("/member/special"),api("/member/payment-requests")]);if(member?.id!==memberId)return;
 const targets=[...m.memberships.filter(x=>x.status==="active"&&x.group_status==="active"&&x.started_at).map(x=>({value:"membership:"+x.id,label:x.group_name+" · ድርሻ #"+x.share_no,amount:x.contribution_amount})),...s.enrollments.filter(x=>["awaiting_payment","active","received"].includes(x.status)&&Number(x.remaining)>0).map(x=>({value:"special:"+x.id,label:x.plan_name+" · ልዩ እቁብ",amount:Math.min(Number(x.daily_amount),Number(x.remaining))}))];
 root.replaceChildren();
 const panel=payNode("form",undefined,"card pay-panel");panel.append(payNode("h3","ክፍያ አስገባ"),payNode("p","በባንክ ወይም Mobile Money ከከፈሉ በኋላ ደረሰኙን እዚህ ያስገቡ።","muted small"));root.append(panel);
 if(!targets.length||!a.accounts.length){panel.append(payNode("p",!targets.length?"ክፍያ የተከፈተለት እቁብ የለም።":"የክፍያ አካውንት ገና አልተዘጋጀም። አስተዳደሩን ያነጋግሩ።"));}else{
 const target=payNode("select");target.required=true;target.append(payOption("","እቁብ እና ድርሻ ይምረጡ"),...targets.map(x=>payOption(x.value,x.label)));payField(panel,"የሚከፍሉት እቁብ",target);
 const account=payNode("select");account.required=true;account.append(payOption("","የክፍያ አካውንት ይምረጡ"),...a.accounts.map(x=>payOption(x.id,x.provider+" · "+x.holder+" · …"+x.account_number.slice(-4))));payField(panel,"የክፍያ አካውንት",account);
 const recipient=payNode("div",undefined,"pay-recipient");recipient.hidden=true;recipient.style.display="none";panel.append(recipient);
 account.onchange=()=>{const x=a.accounts.find(x=>x.id===account.value);recipient.replaceChildren();recipient.hidden=!x;recipient.style.display=x?"grid":"none";if(!x)return;const copy=payNode("button","ቁጥሩን ቅዳ","join");copy.type="button";copy.onclick=async()=>{try{await navigator.clipboard.writeText(x.account_number);notice("ቁጥሩ ተቀድቷል።")}catch{notice("ቁጥሩን በእጅ ይቅዱ።")}};recipient.append(payNode("span",x.provider),payNode("strong",x.account_number),payNode("span",x.holder),copy)};
 const amount=payNode("input");amount.type="number";amount.min="0.01";amount.step="0.01";amount.required=true;amount.inputMode="decimal";payField(panel,"የተከፈለ መጠን (ብር)",amount);target.onchange=()=>{amount.value=targets.find(x=>x.value===target.value)?.amount||""};
 const reference=payNode("input");reference.required=true;reference.minLength=3;reference.maxLength=120;reference.placeholder="Transaction ID / Reference";payField(panel,"የግብይት ቁጥር",reference);
 const date=payNode("input");date.type="datetime-local";date.step="1";date.required=true;date.value=new Date(Date.now()+3*3600000).toISOString().slice(0,19);payField(panel,"የክፍያ ቀን እና ሰዓት (EAT)",date);
 const file=payNode("input");file.type="file";file.required=true;file.accept="application/pdf,image/jpeg,image/png,image/webp";payField(panel,"የክፍያ ደረሰኝ (PDF / ፎቶ፣ 3 MB)",file);
 panel.append(payNode("p","ገንዘብ በአፑ አይተላለፍም፤ አድሚኑ ካረጋገጠ በኋላ ብቻ ክፍያዎ ይመዘገባል።","small muted"));
 const submit=payNode("button","ደረሰኝ ላክ","primary");submit.type="submit";panel.append(submit);
 panel.onsubmit=e=>{e.preventDefault();perform(async()=>{const x=a.accounts.find(x=>x.id===account.value),[kind,id]=target.value.split(":"),f=file.files[0];if(!x||!id||!f||f.size>3145728)throw Error("የክፍያ መረጃውን ያሟሉ፤ ደረሰኙ ከ3 MB አይበልጥ።");if(!confirm("ወደ "+x.holder+" · "+x.account_number+" ክፍያውን ፈጽመዋል?"))return;submit.disabled=true;try{const data=new FormData();for(const [k,v] of Object.entries({account_id:x.id,version:x.version,kind,target_id:id,amount:amount.value,reference_no:reference.value,payment_date:new Date((date.value.length===16?date.value+":00":date.value)+"+03:00").toISOString()}))data.append(k,v);data.append("receipt",f);const t=await token();const res=await fetch(base+"/member/payment-requests",{method:"POST",headers:{Authorization:"Bearer "+t},body:data});const result=await res.json();if(!res.ok)throw Error(res.status===409?"ክፍያው አልተመዘገበም። የግብይት ቁጥሩን፣ የእቁብ ሁኔታውን እና አካውንቱን ያረጋግጡ።":result.error||err);notice("ደረሰኙ ተልኳል። የአድሚን ማጽደቂያ ይጠብቁ።");await renderPaymentSubmit()}finally{submit.disabled=false}})};
 }
 if(r.requests.length){history.append(payNode("h3","የላኳቸው ክፍያዎች"));for(const x of r.requests){const row=payNode("div",undefined,"card pay-request");row.append(payNode("strong",br(x.amount)+" · "+(x.plan_name||"እቁብ")+(x.share_no?" · ድርሻ #"+x.share_no:"")),payNode("span",paymentLabels[x.status]||x.status,"pay-status"),payNode("span",x.account_snapshot.provider+" · "+x.reference_no,"small muted"));if(x.review_note)row.append(payNode("p",x.review_note,"small"));history.append(row)}}
 }catch(e){if(member?.id===memberId)root.replaceChildren(card("የክፍያ መረጃ አልተገኘም። እንደገና ይሞክሩ።"),createSpecialButton("አድስ",renderPaymentSubmit))}
}

let currentSpecial=null;
function pendingSpecialId(){try{return sessionStorage.getItem("tilla.specialPlan")||""}catch{return ""}}
function setPendingSpecial(id){try{sessionStorage.setItem("tilla.specialPlan",id)}catch{}}
function clearPendingSpecial(){try{sessionStorage.removeItem("tilla.specialPlan")}catch{}}
function customCents(value){if(!/^\d{1,12}(\.\d{1,2})?$/.test(String(value)))return null;const [a,b=""]=String(value).split(".");const n=Number(a)*100+Number(b.padEnd(2,"0"));return Number.isSafeInteger(n)&&n>0&&n<=Math.floor(99999999999999/105)?n:null}
const customDecimal=n=>Math.floor(n/100)+"."+String(n%100).padStart(2,"0");
async function fetchCustomSettings(){const r=await fetch(base+"/public/special-custom",{cache:"no-store"});if(!r.ok)throw Error("የልዩ መጠን መረጃ አልተገኘም።");return (await r.json()).settings}
async function renderCustomSpecial(){
 const root=$("specialCustomCard");if(!root)return;root.replaceChildren(card("የራስዎ የክፍያ መጠን በመጫን ላይ…"));
 try{const settings=await fetchCustomSettings();const panel=payNode("div",undefined,"card special-custom-panel");panel.append(payNode("h3","የራስዎን መጠን ይምረጡ"),payNode("p","በቀን የሚከፍሉትን መጠን በራስዎ ይወስኑ።","small muted"));
 if(!settings){panel.append(payNode("p","የክፍያ ወሰኑ በአድሚን እስኪወሰን ድረስ ነባር ዕቅዶችን ይምረጡ።","small muted"));root.replaceChildren(panel);return}
 const min=customCents(settings.min_daily),max=customCents(settings.max_daily);if(!min||!max||max<min)throw Error("Invalid limits");
 const input=payNode("input");input.type="number";input.min=settings.min_daily;input.max=settings.max_daily;input.step="0.01";input.placeholder="የቀን ክፍያ (ብር)";input.inputMode="decimal";input.required=true;payField(panel,"የቀን ክፍያ · ብር",input);
 panel.append(payNode("p",br(min/100)+" – "+br(max/100),"small muted"));const amounts=payNode("div",undefined,"special-custom-amounts");
 const payout=payNode("strong","—"),total=payNode("span","—");amounts.append(payNode("span","በ45ኛው ቀን የርክክብ መጠን"),payout,payNode("span","የ105 ቀን ጠቅላላ ክፍያ"),total);panel.append(amounts);
 const msg=payNode("p","","small muted");panel.append(msg);const button=payNode("button","ዕቅዱን ቀጥል","primary");button.type="button";button.disabled=true;panel.append(button);
 function refresh(){const n=customCents(input.value),valid=n!==null&&n>=min&&n<=max;payout.textContent=valid?br(n):"—";total.textContent=valid?br(n*105/100):"—";msg.textContent=input.value&&!valid?"በተፈቀደው ወሰን ውስጥ መጠን ያስገቡ።":"";button.disabled=!valid;return valid?n:null}
 input.oninput=refresh;button.onclick=()=>{const n=refresh();if(n!==null)perform(()=>openSpecialPlan("custom:"+customDecimal(n)))};root.replaceChildren(panel)
 }catch{root.replaceChildren(card("የራስዎን መጠን ማዘጋጀት አልተቻለም።"),createSpecialButton("አድስ",renderCustomSpecial))}
}
async function openSpecialPlan(id){
 let p;if(id.startsWith("custom:")){const n=customCents(id.slice(7)),settings=await fetchCustomSettings();if(!settings||n===null||n<customCents(settings.min_daily)||n>customCents(settings.max_daily)){clearPendingSpecial();window.go("special");throw Error("የክፍያ ወሰኑ ተቀይሯል፤ እንደገና ይምረጡ።")}p={id:null,custom:true,settings_version:settings.version,name_am:"45 ቀን ልዩ እቁብ · Custom",contribution_amount:customDecimal(n),payout_amount:customDecimal(n*100)}}
 else{const res=await fetch(base+"/public/catalog",{cache:"no-store"});if(!res.ok)throw Error(err);const d=await res.json();p=d.plans.find(x=>x.id===id&&x.category==="special"&&Number(x.contribution_amount)>0&&Number(x.payout_amount)>0&&Number(x.interval_days)===1);if(!p)throw Error("ዕቅዱ አይገኝም።")}
 currentSpecial=p;clearPendingJoin();setPendingSpecial(id);$("specialPlanTitle").textContent=p.name_am||p.name;$("specialPayout").textContent=br(p.payout_amount);$("specialDaily").textContent=br(p.contribution_amount);$("specialBefore").textContent=br(Number(p.contribution_amount)*45);$("specialAfter").textContent=br(Number(p.contribution_amount)*60);$("specialTotal").textContent=br(Number(p.contribution_amount)*105);$("specialAccept").checked=false;$("specialJoin").disabled=true;window.go("packageDetails")}
window.openTillaSpecial=id=>perform(()=>openSpecialPlan(id));
window.confirmTillaSpecial=()=>perform(async()=>{if(!currentSpecial||!$("specialAccept").checked)return;if(!member){window.go("signup");return}const status=await api("/member/fayda/status");if(status.configured&&!status.verified){window.go("fayda");return}await api("/member/special",{plan_id:currentSpecial.id,version:"special-105-v1",accepted:true,daily_amount:currentSpecial.contribution_amount,payout_amount:currentSpecial.payout_amount,...(currentSpecial.custom?{custom:true,settings_version:currentSpecial.settings_version}:{})});clearPendingSpecial();notice("የልዩ እቁብ ምዝገባ ተመዝግቧል።");window.go("myEqub")});
const specialState={awaiting_payment:"የመጀመሪያ ክፍያ ይጠበቃል",active:"በሂደት ላይ",received:"ገንዘቡን ተረክበዋል · ቀሪ ክፍያ",completed:"ተጠናቋል"};
const docState={pending:"በመመርመር ላይ",approved:"ጸድቋል",rejected:"አልጸደቀም"};
function createSpecialButton(text,fn){const b=document.createElement("button");b.className="join";b.type="button";b.style.marginTop="10px";b.textContent=text;b.onclick=fn;return b}
async function renderSpecialMember(screen){
 const el=$(screen==="myEqub"?"specialMemberList":"specialPaymentList");if(!el)return;el.replaceChildren();if(!member)return;
 try{const data=await api("/member/special");if(!data.enrollments?.length)return;const h=document.createElement("h3");h.style.margin="18px 0 10px";h.textContent="45 ቀን ልዩ እቁብ · 105 ቀን ክፍያ";el.append(h);
 for(const r of data.enrollments){
  const due=Math.max(0,Number(r.daily_amount)*Number(r.day_no)-Number(r.paid));const node=card(r.plan_name+"\n"+specialState[r.status]+"\nቀን "+r.day_no+" / 105\nየቀን ክፍያ: "+br(r.daily_amount)+"\nየተከፈለ: "+br(r.paid)+" / "+br(r.total_amount)+"\nየቀረ: "+br(r.remaining)+"\nእስከዛሬ የቀረ: "+br(due)+"\nየርክክብ መጠን: "+br(r.payout_amount)+(r.payout_date?"\nየርክክብ ቀን: "+String(r.payout_date).slice(0,10):"")+(r.finish_date?"\nየ105ኛው ቀን: "+String(r.finish_date).slice(0,10):"")+(r.document_status?"\nዋስትና: "+docState[r.document_status]:"")+(r.review_note?"\n"+r.review_note:"")+(r.ready_for_office?"\nዋናውን ማስረጃ ይዘው ቢሮ ይምጡ።":""));
  const progress=document.createElement("progress");progress.max=Number(r.total_amount);progress.value=Number(r.paid);progress.style.cssText="width:100%;margin-top:12px;accent-color:#bc9149";node.append(progress);
  if(r.status==="active"&&r.day_no>=40&&(!r.document_status||r.document_status==="rejected")&&member.status==="active"){
   const wrap=document.createElement("div");wrap.style.cssText="margin-top:12px;display:grid;gap:8px";const lab=document.createElement("strong");lab.textContent="የዋስትና ማስረጃ (አንድ ይምረጡ)";const select=document.createElement("select");select.style.cssText="width:100%;padding:10px;border-radius:8px";for(const [value,label] of [["cheque","የባንክ ቼክ"],["vehicle_libre","ሊብሬ"],["property_map","የቤት ካርታ"]]){const option=document.createElement("option");option.value=value;option.textContent=label;select.append(option)}
   const file=document.createElement("input");file.type="file";file.accept="application/pdf,image/jpeg,image/png,image/webp";file.style.maxWidth="100%";const submit=createSpecialButton("ማስረጃ አስገባ",()=>perform(async()=>{const f=file.files[0];if(!f||f.size>8388608||!["application/pdf","image/jpeg","image/png","image/webp"].includes(f.type))throw Error("PDF/JPG/PNG/WebP እስከ 8MB ይምረጡ።");submit.disabled=true;try{const t=await token();const res=await fetch(base+"/member/special/"+r.id+"/document?type="+encodeURIComponent(select.value),{method:"POST",headers:{Authorization:"Bearer "+t,"Content-Type":f.type},body:f});if(!res.ok)throw Error("ማስረጃ አልተጫነም።");notice("ማስረጃው ተመዝግቧል።");await renderSpecialMember(screen)}finally{submit.disabled=false}}));wrap.append(lab,select,file,submit);node.append(wrap)
  }else if(r.status==="active"&&r.day_no<40){const n=document.createElement("p");n.className="small muted";n.textContent="ከ40ኛው ቀን ጀምሮ ዋስትና ይጫናል።";node.append(n)}
  if(r.status!=="completed"){const note=document.createElement("p");note.className="small muted";note.textContent="ክፍያ በአስተዳደሩ ከተረጋገጠ በኋላ እዚህ ይታያል።";node.append(note)}
  const history=document.createElement("div");node.append(createSpecialButton("የክፍያ ታሪክ",()=>perform(async()=>{const p=await api("/member/special/"+r.id+"/payments");history.replaceChildren(...(p.payments.length?p.payments.map(x=>card(br(x.amount)+" · "+String(x.payment_date).slice(0,10)+"\n"+x.reference_no)):[card("የክፍያ መዝገብ የለም።")]))})),history);el.append(node)
 }
 }catch{el.append(card("የልዩ እቁብ መረጃ አልተገኘም።"))}
}
try{const s=await auth.getSession();if(s?.data?.user){member=(await api("/member/me")).member;updateProfile()}}catch{window.tillaMemberAccessToken=undefined}

function pendingJoinId(){try{return sessionStorage.getItem("tilla.pendingGroup")||""}catch{return ""}}
function setPendingJoin(id,target){try{sessionStorage.setItem("tilla.pendingGroup",id);sessionStorage.setItem("tilla.pendingShares",String(target))}catch{}}
function pendingTarget(){try{return Number(sessionStorage.getItem("tilla.pendingShares")||1)}catch{return 1}}
function clearPendingJoin(){try{sessionStorage.removeItem("tilla.pendingGroup");sessionStorage.removeItem("tilla.pendingShares")}catch{}}
async function joinSelected(){if(!member){window.go("signup");return}if(!["active","pending"].includes(member.status)){notice("የአድሚን ማጽደቂያ ይጠብቁ።");return}const id=pendingJoinId();if(!id){window.go("regular");return}await api("/member/join",{group_id:id,target_shares:pendingTarget()});clearPendingJoin();notice("የድርሻ ጥያቄዎ ተመዝግቧል።");window.go("myEqub")}
window.continueTillaJoin=()=>perform(async()=>{if(pendingSpecialId())await openSpecialPlan(pendingSpecialId());else await joinSelected()});
async function renderFayda(){const label=$("faydaStatus"),start=$("faydaStart"),next=$("faydaContinue");if(!label)return;start.disabled=true;next.hidden=true;
 if(!member){label.textContent="ከእቁብ ምዝገባ በኋላ የፋይዳ ማረጋገጫ ይጠቀሙ።";return}
 try{const r=await api("/member/fayda/status");if(r.verified){label.textContent="✓ ማንነትዎ በፋይዳ ተረጋግጧል።";start.hidden=true;next.hidden=false}else{start.hidden=false;start.disabled=!r.configured;label.textContent=r.configured?"የፋይዳ አገልግሎት ላይ ፈቃድዎን ሰጥተው ማንነትዎን ያረጋግጡ።":"የፋይዳ ኦፊሴላዊ API ፈቃድ ገና አልተገናኘም። ማንነትዎ አልተረጋገጠም።";next.hidden=r.configured||!(pendingJoinId()||pendingSpecialId())}}catch{label.textContent="የፋይዳ ሁኔታ አልተገኘም።"}
}
window.beginTillaFayda=()=>perform(async()=>{const r=await api("/member/fayda/start",{});if(r.verified){await renderFayda();return}const u=new URL(r.authorization_url);if(u.protocol!=="https:")throw Error(err);location.assign(u.href)});
let refreshBusy=false;
function pushSupported(){return "serviceWorker" in navigator&&"PushManager" in window&&"Notification" in window}
async function swRegistration(){return await navigator.serviceWorker.register("./tilla-sw.js",{scope:"./"})}
async function updatePushControl(){const status=$("pushStatus"),btn=$("pushToggle");if(!status||!btn)return;
 if(!member){status.textContent="ማሳወቂያ ለመቀበል ይግቡ።";btn.disabled=true;return}
 if(!pushSupported()){status.textContent="አፑን Home Screen ላይ ይጨምሩ፤ ወይም ተስማሚ ብራውዘር ይጠቀሙ።";btn.disabled=true;return}
 if(Notification.permission==="denied"){status.textContent="ማሳወቂያ በመሣሪያ ቅንብር ተከልክሏል።";btn.disabled=true;return}
 try{const reg=await swRegistration();const sub=await reg.pushManager.getSubscription();btn.disabled=false;btn.textContent=sub?"ማሳወቂያ አጥፋ":"ማሳወቂያ አብራ";status.textContent=sub?"የመሣሪያ ማሳወቂያ ክፍት ነው።":"እቁብ፣ ክፍያ እና ዕጣ ማሳወቂያዎችን ይቀበሉ።";}catch{btn.disabled=true;status.textContent="በዚህ መሣሪያ ማሳወቂያ መክፈት አልተቻለም።"}
}
function b64Key(value){const s=value.replace(/-/g,"+").replace(/_/g,"/");return Uint8Array.from(atob(s+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0))}
async function disablePush(signout=false){if(!pushSupported())return;const reg=await navigator.serviceWorker.getRegistration("./");const sub=await reg?.pushManager.getSubscription();if(!sub)return;try{await api("/member/push-unsubscribe",{endpoint:sub.endpoint})}catch(e){if(!signout)throw e}finally{await sub.unsubscribe()}}
window.toggleTillaPush=()=>perform(async()=>{if(!member||!pushSupported())return;const reg=await swRegistration();let sub=await reg.pushManager.getSubscription();if(sub){await disablePush();await updatePushControl();return}if(await Notification.requestPermission()!=="granted"){await updatePushControl();return}const key=await api("/member/push-key");const ready=await navigator.serviceWorker.ready;sub=await ready.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64Key(key.public_key)});try{await api("/member/push-subscribe",sub.toJSON())}catch(e){await sub.unsubscribe();throw e}await updatePushControl();notice("ማሳወቂያ ተከፍቷል።")});
async function refreshNotifications(){if(!member||refreshBusy)return;refreshBusy=true;try{const data=await api("/member/notifications");const count=$("notificationCount");const unread=data.unread||0;count.hidden=!unread;count.textContent=unread>99?"99+":unread;
 const el=$("notificationList");el.replaceChildren();for(const n of data.notifications||[]){const entry=document.createElement("button");entry.className="card notification-entry"+(n.read_at?"":" is-unread");const title=document.createElement("strong");title.textContent=n.title;const body=document.createElement("p");body.textContent=n.message;const date=document.createElement("small");date.className="muted";date.textContent=new Date(n.created_at).toLocaleString("en-GB",{timeZone:"Africa/Addis_Ababa"});entry.append(title,body,date);entry.onclick=()=>window.go(n.destination);el.append(entry)}if(!data.notifications?.length)el.append(card("አዲስ ማሳወቂያ የለም።"));
 }catch{if($("notifications")?.classList.contains("active"))$("notificationList").replaceChildren(card(err))}finally{refreshBusy=false}}
window.readTillaNotifications=()=>perform(async()=>{if(!member)return;await api("/member/notifications/read",{});await refreshNotifications()});
const previousMemberScreen=window.loadMemberScreen;
window.loadMemberScreen=async id=>{await previousMemberScreen(id);if(id==="home")await egRefreshHome();if(id==="history"){const buttons=document.querySelectorAll("#egHistoryTabs button");buttons.forEach((b,i)=>b.classList.toggle("on",i===0));await window.egLoadHistory("all")}if(id==="fayda")await renderFayda();if(id==="notifications"){if(!member)$("notificationList").replaceChildren(card("ማሳወቂያዎችን ለማየት ይግቡ።"));await updatePushControl();await refreshNotifications()}if(id==="profile")await refreshNotifications()};
if("serviceWorker" in navigator)navigator.serviceWorker.addEventListener("message",e=>{if(e.data?.type==="tilla-notifications")window.go("notifications")});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshNotifications()});
setInterval(()=>{if(!document.hidden&&member)refreshNotifications()},60000);
const query=new URLSearchParams(location.search);
if(query.has("fayda")){const result=query.get("fayda");history.replaceState(null,"",location.pathname);window.go("fayda");if(result!=="success")notice("የፋይዳ ማረጋገጫ አልተጠናቀቀም።")}else if(query.has("notifications")){history.replaceState(null,"",location.pathname);window.go("notifications")}
if(member)refreshNotifications();
