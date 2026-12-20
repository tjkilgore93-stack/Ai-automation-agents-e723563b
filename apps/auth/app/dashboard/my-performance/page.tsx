import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getCurrentWorkspaceRole } from '@/lib/workspace/server'

export const dynamic = 'force-dynamic'

export default async function MyPerformancePage() {
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const workspaceRole = await getCurrentWorkspaceRole(supabase, userId)

  if (workspaceRole !== 'employee') redirect('/dashboard')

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
        <p className="analytics-footnote">Employee access is checked on every request against the current database role and active status. Changing a URL or waiting for a JWT refresh cannot preserve a revoked role.</p>
      </section>
    </main>
  )
}
