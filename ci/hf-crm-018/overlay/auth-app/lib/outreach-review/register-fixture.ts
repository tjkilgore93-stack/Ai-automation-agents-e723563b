import 'server-only'
import { createRegisterReader } from './register.mjs'
import { founderReview } from './server'

// Disposable CI overlay only. Never connect a real provider or database in this fixture.
const fixtureOrg='10000000-0000-4000-8000-000000000001'
export function syntheticRegisterEnabled() {
 return process.env.HYPERFYA_OUTREACH_REVIEW_UI==='true' &&
  process.env.HYPERFYA_CI_SYNTHETIC_REGISTER==='true' &&
  process.env.NEXT_PUBLIC_SUPABASE_URL==='http://127.0.0.1:54391'
}
export async function readSyntheticRegister(organizationId:string) {
 if(!syntheticRegisterEnabled()) throw Error('register_disabled')
 const review=await founderReview()
 const reader=createRegisterReader({
  founderReview:review,
  readScopedRegister:async org=>{
   if(org!==fixtureOrg) throw Error('register_denied')
   return Array.from({length:15},(_,i)=>({
    organizationId:fixtureOrg,id:'SYN-'+String(i+1).padStart(2,'0'),
    business:'Synthetic prospect '+String(i+1).padStart(2,'0'),
    sector:['HVAC','Plumbing','Electrical','Home service'][i%4],
    email:i>=10&&i<14?null:'synthetic-'+(i+1)+'@example.invalid',
    subscriptionStatus:'unknown',priorHardBounce:i===14
   }))
  }
 })
 return reader.list(organizationId)
}
