// Offline reference implementation using actual SQLite, read-only mode.
// Production Supabase PostgreSQL and JWT path require independent certification.
import {DatabaseSync} from 'node:sqlite'
import {reconcile} from './reconcile.mjs'
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)
const denied=()=>{throw Error('register_denied')}
export function createPrivateRegister({databasePath,verifyUser,clock=Date.now}){
 // databasePath is server configuration only, never a request parameter.
 if(typeof databasePath!=='string'||!databasePath.startsWith('/'))throw Error('private_source_configuration')
 return Object.freeze({async list(organizationId){
  if(!uuid(organizationId))denied()
  const actor=(await verifyUser())?.userId
  if(!uuid(actor))denied()
  const db=new DatabaseSync(databasePath,{readOnly:true})
  try{
   db.exec('PRAGMA query_only=ON; BEGIN')
   const access=db.prepare(`SELECT 1 FROM workspace_roles w JOIN organization_memberships m ON m.user_id=w.user_id
    WHERE w.user_id=? AND w.role='founder' AND w.status='active' AND m.organization_id=? AND m.role='owner' AND m.status='active'`).get(actor,organizationId)
   if(!access)denied()
   const policy=db.prepare('SELECT portal_id AS portalId,brand_id AS brandId,subscription_id AS subscriptionId FROM register_policy WHERE organization_id=?').get(organizationId)
   const rows=db.prepare(`SELECT id,organization_id AS organizationId,business,sector,email,contact_id AS contactId,contact_revision AS contactRevision,
    hard_bounce AS priorHardBounce,reply,opt_out AS optOut,capture_json FROM prospects WHERE organization_id=? ORDER BY id LIMIT 1001`).all(organizationId)
   if(rows.length>1000)throw Error('register_unavailable')
   const now=clock()
   const output=rows.map(r=>{
    let capture=null
    if(r.capture_json){try{capture=JSON.parse(r.capture_json)}catch{/* malformed capture stays held */}}
    const decision=reconcile({...r,priorHardBounce:r.priorHardBounce===1,reply:r.reply===1,optOut:r.optOut===1},policy,capture,now)
    return {id:r.id,business:r.business,sector:r.sector,channel:r.email?'email':'unverified',disposition:decision.disposition,reason:decision.reason,providerStatus:decision.providerStatus,canSend:false,canApprove:false,canIssueProof:false}
   })
   db.exec('COMMIT')
   return output
  }finally{db.close()}
 }})
}
