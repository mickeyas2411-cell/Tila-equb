import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, importJWK, SignJWT } from "jose";
const returnUrl="https://mickeyas2411-cell.github.io/Tila-equb/";
const sha=s=>createHash("sha256").update(s).digest("hex");
const random=()=>randomBytes(32).toString("base64url");
function config(){
 const e=process.env;
 const c={clientId:e.FAYDA_CLIENT_ID,privateJwk:e.FAYDA_PRIVATE_JWK,issuer:e.FAYDA_ISSUER,authorization:e.FAYDA_AUTHORIZATION_URL,token:e.FAYDA_TOKEN_URL,jwks:e.FAYDA_JWKS_URL,redirect:e.FAYDA_REDIRECT_URI};
 if(Object.values(c).some(v=>!v))return null;
 try{for(const k of ["issuer","authorization","token","jwks","redirect"]){if(new URL(c[k]).protocol!=="https:")return null;}return c}catch{return null}
}
export const faydaConfigured=()=>!!config();
const back=code=>new Response(null,{status:303,headers:{Location:returnUrl+"?fayda="+code,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
export async function handleFayda(request,path,{pool,json,authenticatedMember}){
 const c=config();
 if(path==="/member/fayda/callback"&&request.method==="GET"){
  if(!c)return back("unavailable");
  try{
   const url=new URL(request.url);const state=url.searchParams.get("state"),code=url.searchParams.get("code");
   if(!state||!code||state.length>128||code.length>4096)return back("cancelled");
   const r=await pool.query("DELETE FROM member_fayda_sessions WHERE state_hash=$1 AND expires_at>now() RETURNING member_id,nonce",[sha(state)]);
   if(!r.rowCount)return back("expired");
   const pending=r.rows[0];
   let raw=JSON.parse(c.privateJwk);if(raw.keys)raw=raw.keys[0];const key=await importJWK(raw,"RS256");
   const assertion=await new SignJWT({}).setProtectedHeader({alg:"RS256",kid:raw.kid}).setIssuer(c.clientId).setSubject(c.clientId).setAudience(c.token).setIssuedAt().setExpirationTime("3m").setJti(randomUUID()).sign(key);
   const form=new URLSearchParams({grant_type:"authorization_code",code,redirect_uri:c.redirect,client_id:c.clientId,client_assertion_type:"urn:ietf:params:oauth:client-assertion-type:jwt-bearer",client_assertion:assertion});
   const response=await fetch(c.token,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:form,redirect:"error",signal:AbortSignal.timeout(15000)});
   if(!response.ok)return back("failed");
   const token=await response.json();
   const {payload}=await jwtVerify(token.id_token,createRemoteJWKSet(new URL(c.jwks)),{issuer:c.issuer,audience:c.clientId,algorithms:["RS256"],requiredClaims:["sub","nonce","iat","exp"],clockTolerance:30,maxTokenAge:"10 minutes"});
   if(payload.nonce!==pending.nonce||typeof payload.sub!=="string"||!payload.sub||(Array.isArray(payload.aud)&&payload.aud.length>1&&payload.azp!==c.clientId))return back("failed");
   const digest=sha(c.issuer+"\n"+payload.sub);
   const result=await pool.query("INSERT INTO member_fayda_verifications(member_id,identity_hash) VALUES($1,$2) ON CONFLICT(member_id) DO UPDATE SET verified_at=now() WHERE member_fayda_verifications.identity_hash=EXCLUDED.identity_hash RETURNING member_id",[pending.member_id,digest]);
   return back(result.rowCount?"success":"conflict");
  }catch(e){return back(e.code==="23505"?"conflict":"failed")}
 }
 try{
  const m=await authenticatedMember(request,false);if(!m)return json({error:"Sign in required"},401);
  if(path==="/member/fayda/status"&&request.method==="GET"){
   const r=await pool.query("SELECT verified_at FROM member_fayda_verifications WHERE member_id=$1",[m.id]);return json({configured:!!c,verified:!!r.rowCount,verified_at:r.rows[0]?.verified_at||null});
  }
  if(path==="/member/fayda/start"&&request.method==="POST"){
   if(!c)return json({error:"Official Fayda access is not configured"},503);
   const old=await pool.query("SELECT 1 FROM member_fayda_verifications WHERE member_id=$1",[m.id]);if(old.rowCount)return json({verified:true});
   const state=random(),nonce=random();
   await pool.query("DELETE FROM member_fayda_sessions WHERE expires_at<=now() OR member_id=$1",[m.id]);
   await pool.query("INSERT INTO member_fayda_sessions(state_hash,member_id,nonce) VALUES($1,$2,$3)",[sha(state),m.id,nonce]);
   const u=new URL(c.authorization);u.search=new URLSearchParams({client_id:c.clientId,redirect_uri:c.redirect,response_type:"code",scope:"openid",state,nonce}).toString();return json({authorization_url:u.href});
  }
  return json({error:"Method not allowed"},405);
 }catch{return json({error:"Fayda service unavailable"},503)}
}
