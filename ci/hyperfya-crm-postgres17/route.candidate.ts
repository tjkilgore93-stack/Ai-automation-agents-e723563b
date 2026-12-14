// Candidate Next.js route. Not installed in the application or deployed.
import 'server-only'
import { createClient } from '@supabase/supabase-js'
import { createIntakeHandler } from './intake-handler.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  const secret = process.env.HYPERFYA_LEAD_INGEST_SECRET
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return Response.json({error:'lead_intake_not_configured'}, {status:503,headers:{'cache-control':'no-store'}})
  // Client configuration is server-controlled. Never accept an endpoint or API key from callers.
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const admin = createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false}})
    return await admin.rpc(name,args)
  }
  return createIntakeHandler({secret,rpc})(request)
}
