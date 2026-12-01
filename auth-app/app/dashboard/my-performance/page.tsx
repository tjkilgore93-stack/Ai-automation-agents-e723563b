import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getWorkspaceRole } from '@/lib/workspace/access.mjs'

export const dynamic = 'force-dynamic'

export default async function MyPerformancePage() {
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getClaims()
  const claims = data?.claims as Record<string, unknown> | undefined
  const userId = claims?.sub

  if (error || typeof userId !== 'string' || !userId) redirect('/login')
  if (getWorkspaceRole(claims) !== 'employee') redirect('/dashboard')

  return (
    <main className="analytics-page">
      <header className="analytics-topbar">
        <Link href="/dashboard" className="analytics-back">← Workspace overview</Link>
        <span className="analytics-access">EMPLOYEE VIEW</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">YOUR WORK · YOUR PROGRESS</div>
        <h1>My performance</h1>
        <p className="analytics-intro">A private view of the work and activity assigned to your account.</p>

        <section className="analytics-status-card" aria-labelledby="performance-status-title">
          <span className="analytics-status-kicker">PERSONAL METRICS</span>
          <h2 id="performance-status-title">Your metrics are not connected yet</h2>
          <p>When approved activity tracking is connected, this page will show only records you are authorized to see. Company-wide revenue and other employees' performance are not available in this view.</p>
          <span className="analytics-status-pill">WAITING FOR DATA-SOURCE INTEGRATION</span>
        </section>
        <p className="analytics-footnote">This route requires the employee role on verified Supabase app_metadata. Changing a URL or request parameter cannot grant access.</p>
      </section>
    </main>
  )
}
