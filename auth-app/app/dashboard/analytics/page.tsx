import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getCurrentWorkspaceRole } from '@/lib/workspace/server'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'

export const dynamic = 'force-dynamic'

type Analytics = {
  total_leads: number
  new_leads: number
  contacted_leads: number
  qualified_leads: number
  booked_leads: number
  won_leads: number
  lost_leads: number
  leads_last_30_days: number
  booked_last_30_days: number
  median_response_minutes: number | null
  win_conversion_percent: number
}

function metric(value: number | null | undefined, suffix = '') {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 1 }) + suffix
}

export default async function FounderAnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ workspace?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const workspaceRole = await getCurrentWorkspaceRole(supabase, userId)

  if (workspaceRole !== 'founder') redirect('/dashboard')

  const { workspaces, activeWorkspace } = await getTenantWorkspaces(supabase, userId, params.workspace)
  let analytics: Analytics | null = null
  let analyticsUnavailable = false

  if (activeWorkspace && activeWorkspace.role === 'owner') {
    const { data, error } = await supabase.rpc('get_workspace_lead_analytics', {
      p_workspace_id: activeWorkspace.id,
    })
    if (error) {
      console.error('[analytics] Workspace metrics unavailable', { code: error.code })
      analyticsUnavailable = true
    } else {
      const row = Array.isArray(data) ? data[0] : data
      if (row) analytics = row as Analytics
    }
  }

  return (
    <main className="analytics-page">
      <header className="analytics-topbar">
        <Link href="/dashboard" className="analytics-back">← Workspace overview</Link>
        <span className="analytics-access">FOUNDER ACCESS</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · FOUNDER VIEW</div>
        <h1>Business analytics</h1>
        <p className="analytics-intro">Verified CRM activity for the selected workspace. Revenue remains unreported until payment records are securely connected.</p>

        {workspaces.length > 1 ? (
          <form method="get" action="/dashboard/analytics" className="tenant-select-form analytics-workspace-select">
            <label htmlFor="analytics-workspace">Workspace</label>
            <select id="analytics-workspace" name="workspace" defaultValue={activeWorkspace?.id || ''}>
              {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
            </select>
            <button type="submit">View</button>
          </form>
        ) : null}

        {!activeWorkspace ? (
          <section className="analytics-status-card">
            <h2>No active workspace selected</h2>
            <p>Create or join a business workspace before CRM analytics can be calculated.</p>
          </section>
        ) : activeWorkspace.role !== 'owner' ? (
          <section className="analytics-status-card">
            <h2>Owner access required</h2>
            <p>Workspace analytics are restricted to active workspace owners.</p>
          </section>
        ) : analyticsUnavailable ? (
          <section className="analytics-status-card">
            <h2>Analytics temporarily unavailable</h2>
            <p>The CRM analytics query could not be completed. No estimated or sample figures are displayed.</p>
          </section>
        ) : analytics ? (
          <>
            <div className="analytics-metric-grid" aria-label="Workspace CRM metrics">
              {[
                ['Total leads', metric(analytics.total_leads), 'All recorded CRM leads'],
                ['New leads', metric(analytics.new_leads), 'Awaiting first contact'],
                ['Booked', metric(analytics.booked_leads), metric(analytics.booked_last_30_days) + ' in last 30 days'],
                ['Won', metric(analytics.won_leads), 'Closed as won'],
                ['Median response', analytics.median_response_minutes == null ? '—' : metric(analytics.median_response_minutes, ' min'), 'From lead creation to first contact'],
                ['Win conversion', metric(analytics.win_conversion_percent, '%'), 'Won leads ÷ total leads'],
                ['Leads · 30 days', metric(analytics.leads_last_30_days), 'Created in the last 30 days'],
                ['Attributed revenue', 'Not connected', 'Payment records are not linked'],
              ].map(([label, value, detail]) => (
                <article className="analytics-metric-card" key={label}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                  <small>{detail}</small>
                </article>
              ))}
            </div>
            <div className="analytics-actions">
              <Link href={'/dashboard/leads?workspace=' + activeWorkspace.id}>Open lead inbox →</Link>
              <Link href={'/dashboard/pipeline?workspace=' + activeWorkspace.id}>View pipeline →</Link>
              <Link href={'/dashboard/settings/lead-sources?workspace=' + activeWorkspace.id}>Manage lead sources →</Link>
            </div>
          </>
        ) : (
          <section className="analytics-status-card">
            <h2>CRM metrics are not available yet</h2>
            <p>The analytics query returned no row. No placeholder figures are being substituted.</p>
          </section>
        )}
        <p className="analytics-footnote">Metrics are calculated from workspace-scoped CRM records. Cross-workspace access is denied by membership checks and row-level security. Attributed revenue is intentionally withheld until payment data has a verified tenant mapping.</p>
      </section>
    </main>
  )
}
