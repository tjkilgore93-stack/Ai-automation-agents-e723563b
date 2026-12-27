import {createHmac,timingSafeEqual} from 'node:crypto'
export const ISSUER='http://127.0.0.1:54391/auth/v1'
export const A='20000000-0000-4000-8000-000000000001',B='20000000-0000-4000-8000-000000000002',E='20000000-0000-4000-8000-000000000003'
const registered=new Set([A,B,E])
const b64=v=>Buffer.from(JSON.stringify(v)).toString('base64url')
export function token(secret,sub,overrides={}){
 const now=Math.floor(Date.now()/1000)
 const claims={sub,aud:'authenticated',role:'authenticated',iss:ISSUER,iat:now,exp:now+3600,email:'synthetic-'+sub.slice(-1)+'@example.invalid',...overrides}
 const data=b64({alg:'HS256',typ:'JWT'})+'.'+b64(claims)
 return data+'.'+createHmac('sha256',secret).update(data).digest('base64url')
}
export function verifyAuth(secret,bearer,now=Math.floor(Date.now()/1000)){
 try{
  if(typeof bearer!=='string'||!bearer.startsWith('Bearer '))return null
  const parts=bearer.slice(7).split('.')
  if(parts.length!==3||parts.some(x=>!x||!/^[A-Za-z0-9_-]+$/.test(x)))return null
  const header=JSON.parse(Buffer.from(parts[0],'base64url'))
  if(header.alg!=='HS256')return null
  const got=Buffer.from(parts[2],'base64url'),want=createHmac('sha256',secret).update(parts[0]+'.'+parts[1]).digest()
  if(got.length!==want.length||!timingSafeEqual(got,want))return null
  const claims=JSON.parse(Buffer.from(parts[1],'base64url'))
  if(!registered.has(claims.sub)||claims.role!=='authenticated'||claims.aud!=='authenticated'||claims.iss!==ISSUER||!Number.isInteger(claims.exp)||claims.exp<=now||!Number.isInteger(claims.iat)||claims.iat>now||claims.nbf!==undefined&&(!Number.isInteger(claims.nbf)||claims.nbf>now))return null
  return claims
 }catch{return null}
}
export function sessionCookie(secret,sub,access=token(secret,sub)){
 const user={id:sub,aud:'authenticated',role:'authenticated',email:'synthetic-'+sub.slice(-1)+'@example.invalid',app_metadata:{provider:'email'},user_metadata:{},created_at:'2026-01-01T00:00:00Z'}
 return 'sb-127-auth-token=base64-'+b64({access_token:access,refresh_token:'synthetic-no-refresh',expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,token_type:'bearer',user})
}
