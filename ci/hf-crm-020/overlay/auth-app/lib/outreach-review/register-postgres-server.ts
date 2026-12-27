import 'server-only'
import { createClient } from '@/lib/supabase/server'
import { founderReview } from './server'
import { createPostgresRegister } from './register-postgres.mjs'
export async function readPostgresRegister(organizationId:string) {
 const supabase=await createClient()
 return createPostgresRegister({
  enabled:process.env.HYPERFYA_OUTREACH_REVIEW_UI==='true'&&process.env.HYPERFYA_PROSPECT_REGISTER_UI==='true'&&process.env.HYPERFYA_CI_SYNTHETIC_REGISTER!=='true',
  founderReview:await founderReview(),
  rpc:async(name,params)=>{
   const {data,error}=await supabase.rpc(name,params)
   if(error)throw Error('REGISTER_UNAVAILABLE')
   return data
  }
 }).list(organizationId)
}
