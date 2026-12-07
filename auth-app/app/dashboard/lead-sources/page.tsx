import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { SourceManager } from './SourceManager'

export const dynamic = 'force-dynamic'

type Source = {
  id: string
  name: string
  source_type: string
  status: string
  public_intake_enabled: boolean
  allowed_origins: string[]
  rate_limit_per_minute: number
  created_at: string
}

export default async function LeadSourcesPage({ searchParams }: {
  searchParams: Promise<{ workspace?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, params.workspace)
  if (!activeWorkspace || (params.workspace && params.workspace !== activeWorkspace.id)) redirect('/dashboard')
  if (activeWorkspace.role !== 'owner') redirect('/dashboard')

  const { data, error } = await supabase.from('lead_sources')
    .select('id,name,source_type,status,public_intake_enabled,allowed_origins,rate_limit_per_minute,created_at')
    .eq('workspace_id', activeWorkspace.id)
    .order('created_at', { ascending: false })
  if (error) throw new Error('LEAD_SOURCE_SETTINGS_UNAVAILABLE')

  return (
    <main className="analytics-page crm-page">
      <header className="analytics-topbar">
        <Link href={'/dashboard?workspace=' + activeWorkspace.id} className="analytics-back">← Workspace overview</Link>
        <span className="analytics-access">OWNER CONTROLS</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · INTAKE CONNECTIONS</div>
        <h1>Lead sources</h1>
        <p className="analytics-intro">Create and manage server-to-server lead capture connections for <strong>{activeWorkspace.name}</strong>.</p>
        <SourceManager workspaceId={activeWorkspace.id} initialSources={(data ?? []) as Source[]} />
      </section>
    </main>
  )
}
