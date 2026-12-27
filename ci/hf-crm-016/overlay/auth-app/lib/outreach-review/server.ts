import 'server-only'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getCurrentWorkspaceRole } from '@/lib/workspace/server'
import { getActiveOrganizations } from '@/lib/organizations/server'
import { createFounderReview } from './service.mjs'

export async function founderReview() {
  const supabase = await createClient()
  return createFounderReview({
    enabled: process.env.HYPERFYA_OUTREACH_REVIEW_UI === 'true',
    verifyUser: () => requireVerifiedUser(supabase),
    workspaceRole: (user: string) => getCurrentWorkspaceRole(supabase, user),
    organizations: (user: string) => getActiveOrganizations(supabase, user),
    rpc: async (name: string, params: Record<string, unknown>) => {
      const { data, error } = await supabase.rpc(name, params)
      if (error) throw new Error('REVIEW_OPERATION_DENIED')
      return data
    },
  })
}
