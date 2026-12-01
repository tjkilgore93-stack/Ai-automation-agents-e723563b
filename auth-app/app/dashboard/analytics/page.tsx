import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getCurrentWorkspaceRole } from '@/lib/workspace/server'

export const dynamic = 'force-dynamic'

export default async function FounderAnalyticsPage() {
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const workspaceRole = await getCurrentWorkspaceRole(supabase, userId)

  if (workspaceRole !== 'founder') redirect('/dashboard')

  return (
    <main className="analytics-page">
      <header className="analytics-topbar">
        <Link href="/dashboard" className="analytics-back">← Workspace overview</Link>
        <span className="analytics-access">FOUNDER ACCESS</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · FOUNDER VIEW</div>
        <h1>Business analytics</h1>
        <p className="analytics-intro">A private view of company performance, funnel activity, and attributed revenue.</p>

        <section className="analytics-status-card" aria-labelledby="analytics-status-title">
          <span className="analytics-status-kicker">DATA CONNECTION</span>
          <h2 id="analytics-status-title">Analytics source not connected yet</h2>
          <p>The dashboard access boundary is in place, but this account does not yet have a verified analytics data source. No sample figures or estimated revenue are being displayed.</p>
          <ul>
            <li>Existing funnel records are currently stored by the separate Node.js service.</li>
            <li>The Supabase auth project currently contains the protected profiles table and workspace-role authorization records.</li>
            <li>We will connect verified lead, conversion, and payment records after choosing a durable shared source.</li>
          </ul>
          <span className="analytics-status-pill">WAITING FOR DATA-SOURCE INTEGRATION</span>
        </section>

        <div className="analytics-metric-grid" aria-label="Analytics metrics awaiting connection">
          {['Leads', 'Conversions', 'Conversion rate', 'Attributed revenue'].map((label) => (
            <article className="analytics-metric-card" key={label}>
              <span>{label}</span>
              <strong>—</strong>
              <small>Not connected</small>
            </article>
          ))}
        </div>
        <p className="analytics-footnote">Founder-only access is checked on every request against the current database role and active status. JWT role claims are not used for authorization.</p>
      </section>
    </main>
  )
}
