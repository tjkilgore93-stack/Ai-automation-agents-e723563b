import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import LeadSourcesManager from './lead-sources-manager'

export const dynamic = 'force-dynamic'

export default async function LeadSourcesPage({
  searchParams,
}: {
  searchParams: Promise<{ workspace?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, params.workspace)

  if (!activeWorkspace || activeWorkspace.role !== 'owner') redirect('/dashboard')

  const { data, error } = await supabase.from('lead_sources')
    .select('id,name,source_type,status,created_at')
    .eq('workspace_id', activeWorkspace.id)
    .order('created_at', { ascending: false })
    .limit(100)

  if (error) {
    console.error('[crm] Lead source settings could not be loaded', { code: error.code })
  }

  return (
    <main className="analytics-page source-settings-page">
      <header className="analytics-topbar">
        <Link href={'/dashboard?workspace=' + activeWorkspace.id} className="analytics-back">← Workspace overview</Link>
        <span className="analytics-access">OWNER ACCESS</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · WORKSPACE SETTINGS</div>
        <h1>Lead sources</h1>
        <p className="analytics-intro">Create and revoke private intake credentials for this workspace. Source credentials never contain a browser-selected workspace ID.</p>
        <LeadSourcesManager workspaceId={activeWorkspace.id} initialSources={data || []} />
      </section>
    </main>
  )
}
