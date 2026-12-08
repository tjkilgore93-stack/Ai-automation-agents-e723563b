import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getCurrentWorkspaceRole } from '@/lib/workspace/server'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'

export const dynamic = 'force-dynamic'

const statusOrder = ['new', 'contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified']
const statusLabels: Record<string, string> = {
  new: 'New',
  contacted: 'Contacted',
  qualified: 'Qualified',
  booked: 'Booked',
  won: 'Won',
  lost: 'Lost',
  disqualified: 'Disqualified',
}

type Lead = {
  id: string
  status: string
  created_at: string
  last_contacted_at: string | null
  source_id: string | null
}
type Source = { id: string; name: string }
type Delivery = { status: string }

function percent(value: number, total: number) {
  return total > 0 ? Math.round((value / total) * 100) : 0
}

function durationLabel(minutes: number | null) {
  if (minutes === null) return '—'
  if (minutes < 1) return '<1 min'
  if (minutes < 60) return Math.round(minutes) + ' min'
  const hours = minutes / 60
  if (hours < 24) return hours.toFixed(1) + ' hr'
  return (hours / 24).toFixed(1) + ' days'
}

export default async function FounderAnalyticsPage({ searchParams }: {
  searchParams: Promise<{ workspace?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const workspaceRole = await getCurrentWorkspaceRole(supabase, userId)
  if (workspaceRole !== 'founder') redirect('/dashboard')

  const { workspaces, activeWorkspace } = await getTenantWorkspaces(supabase, userId, params.workspace)
  if (!activeWorkspace || (params.workspace && params.workspace !== activeWorkspace.id)) redirect('/dashboard')
  if (activeWorkspace.role !== 'owner') redirect('/dashboard')

  const [leadResult, deliveryResult] = await Promise.all([
    supabase.from('leads')
      .select('id,status,created_at,last_contacted_at,source_id', { count: 'exact' })
      .eq('workspace_id', activeWorkspace.id)
      .order('created_at', { ascending: false })
      .limit(5000),
    supabase.from('message_deliveries')
      .select('status')
      .eq('workspace_id', activeWorkspace.id)
      .order('created_at', { ascending: false })
      .limit(5000),
  ])
  if (leadResult.error || deliveryResult.error) throw new Error('FOUNDER_ANALYTICS_UNAVAILABLE')

  const leads = (leadResult.data ?? []) as Lead[]
  const deliveries = (deliveryResult.data ?? []) as Delivery[]
  const totalLeads = leadResult.count ?? 0
  const metricBase = leads.length
  const counts = Object.fromEntries(statusOrder.map((status) => [
    status,
    leads.filter((lead) => lead.status === status).length,
  ])) as Record<string, number>
  const contacted = leads.filter((lead) => Boolean(lead.last_contacted_at)).length
  const booked = counts.booked + counts.won
  const closed = counts.won + counts.lost + counts.disqualified
  const responseDurations = leads
    .filter((lead) => lead.last_contacted_at)
    .map((lead) => (Date.parse(lead.last_contacted_at as string) - Date.parse(lead.created_at)) / 60000)
    .filter((minutes) => Number.isFinite(minutes) && minutes >= 0)
  const averageResponse = responseDurations.length
    ? responseDurations.reduce((sum, minutes) => sum + minutes, 0) / responseDurations.length
    : null

  const sourceIds = [...new Set(leads.map((lead) => lead.source_id).filter((id): id is string => Boolean(id)))]
  const sourceResult = sourceIds.length
    ? await supabase.from('lead_sources').select('id,name').eq('workspace_id', activeWorkspace.id).in('id', sourceIds)
    : { data: [], error: null }
  if (sourceResult.error) throw new Error('FOUNDER_ANALYTICS_SOURCE_LOOKUP_UNAVAILABLE')
  const sourceNames = new Map(((sourceResult.data ?? []) as Source[]).map((source) => [source.id, source.name]))
  const sourceCounts = new Map<string, number>()
  for (const lead of leads) {
    const name = lead.source_id ? sourceNames.get(lead.source_id) || 'Unlabelled source' : 'Direct / unknown'
    sourceCounts.set(name, (sourceCounts.get(name) || 0) + 1)
  }
  const topSources = [...sourceCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
  const pendingMessages = deliveries.filter((delivery) => delivery.status === 'pending_approval').length
  const sentMessages = deliveries.filter((delivery) => delivery.status === 'sent').length
  const capped = totalLeads > leads.length

  return (
    <main className="analytics-page">
      <header className="analytics-topbar">
        <Link href={'/dashboard?workspace=' + activeWorkspace.id} className="analytics-back">← Workspace overview</Link>
        <div className="analytics-topbar-actions">
          {workspaces.filter((workspace) => workspace.role === 'owner').length > 1 && <form method="get" action="/dashboard/analytics" className="analytics-workspace-select">
            <label htmlFor="analytics-workspace">Workspace</label>
            <select id="analytics-workspace" name="workspace" defaultValue={activeWorkspace.id}>
              {workspaces.filter((workspace) => workspace.role === 'owner').map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
            </select>
            <button type="submit">Switch</button>
          </form>}
          <span className="analytics-access">FOUNDER ACCESS</span>
        </div>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · FOUNDER VIEW</div>
        <h1>Business analytics</h1>
        <p className="analytics-intro">Verified CRM activity for <strong>{activeWorkspace.name}</strong>. These figures come from workspace lead and message records.</p>

        <div className="analytics-metric-grid" aria-label="CRM analytics">
          <article className="analytics-metric-card"><span>Total leads</span><strong>{totalLeads.toLocaleString('en-US')}</strong><small>All-time CRM records</small></article>
          <article className="analytics-metric-card"><span>Booked</span><strong>{booked.toLocaleString('en-US')}</strong><small>{percent(booked, metricBase)}% of leads</small></article>
          <article className="analytics-metric-card"><span>Won</span><strong>{counts.won.toLocaleString('en-US')}</strong><small>{percent(counts.won, metricBase)}% of leads</small></article>
          <article className="analytics-metric-card"><span>Average first response</span><strong>{durationLabel(averageResponse)}</strong><small>{responseDurations.length.toLocaleString('en-US')} contacted leads with timestamps</small></article>
        </div>

        <div className="analytics-dual-grid">
          <section className="analytics-status-card">
            <span className="analytics-status-kicker">PIPELINE DISTRIBUTION</span>
            <h2>Lead stages</h2>
            <p>{totalLeads.toLocaleString('en-US')} leads recorded. {percent(contacted, metricBase)}% have reached at least the contacted stage.</p>
            <div className="analytics-bars">
              {statusOrder.map((status) => (
                <div className="analytics-bar-row" key={status}>
                  <span>{statusLabels[status]}</span><div><i style={{ width: percent(counts[status], Math.max(leads.length, 1)) + '%' }} /></div><strong>{counts[status]}</strong>
                </div>
              ))}
            </div>
          </section>

          <section className="analytics-status-card">
            <span className="analytics-status-kicker">LEAD ATTRIBUTION</span>
            <h2>Top sources</h2>
            {topSources.length === 0 ? <p>No source-attributed leads yet.</p> : <div className="analytics-source-list">
              {topSources.map(([name, count]) => (
                <div className="analytics-source-row" key={name}>
                  <div><strong>{name}</strong><span>{percent(count, metricBase)}% of leads</span></div>
                  <b>{count}</b>
                </div>
              ))}
            </div>}
            <div className="analytics-secondary-metrics">
              <div><span>Closed outcomes</span><strong>{closed}</strong></div>
              <div><span>Win rate of closed outcomes</span><strong>{percent(counts.won, closed)}%</strong></div>
              <div><span>Pending message approvals</span><strong>{pendingMessages}</strong></div>
              <div><span>Messages sent</span><strong>{sentMessages}</strong></div>
            </div>
          </section>
        </div>

        <section className="analytics-status-card analytics-revenue-card">
          <span className="analytics-status-kicker">REVENUE ATTRIBUTION</span>
          <h2>Payment data is not connected</h2>
          <p>Lead and pipeline performance is now measurable. Attributed revenue is intentionally not estimated: deal values, won amounts, and verified payment records are not yet connected to this CRM.</p>
          <Link href={'/dashboard/leads?workspace=' + activeWorkspace.id}>Open lead inbox →</Link>
        </section>
        <p className="analytics-footnote">Average first response uses each lead’s first recorded contacted timestamp. Pipeline, source, response-time, and message breakdowns use the latest 5,000 records; total leads uses the database exact count.{capped ? ' The breakdown is capped because this workspace has more than 5,000 leads.' : ''} Founder-only access is checked against the live database role and active owner membership.</p>
      </section>
    </main>
  )
}
