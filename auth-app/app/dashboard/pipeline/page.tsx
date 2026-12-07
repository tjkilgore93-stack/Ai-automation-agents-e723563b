import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'

export const dynamic = 'force-dynamic'

const stages = ['new', 'contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified']
type Lead = { id: string; first_name: string | null; last_name: string | null; email: string | null; company: string | null; service_requested: string | null; status: string; priority: string; created_at: string }

export default async function PipelinePage({ searchParams }: { searchParams: Promise<{ workspace?: string }> }) {
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const params = await searchParams
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, params.workspace)
  if (!activeWorkspace || (params.workspace && params.workspace !== activeWorkspace.id)) redirect('/dashboard')
  if (!['owner', 'employee'].includes(activeWorkspace.role)) redirect('/dashboard')

  const { data, error } = await supabase.from('leads')
    .select('id,first_name,last_name,email,company,service_requested,status,priority,created_at')
    .eq('workspace_id', activeWorkspace.id)
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw new Error('CRM_PIPELINE_UNAVAILABLE')
  const leads = (data ?? []) as Lead[]
  const byStage = new Map(stages.map((stage) => [stage, leads.filter((lead) => lead.status === stage)]))

  return (
    <main className="analytics-page crm-page">
      <header className="analytics-topbar">
        <Link href={'/dashboard/leads?workspace=' + activeWorkspace.id} className="analytics-back">← Lead inbox</Link>
        <span className="analytics-access">PIPELINE VIEW</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · SALES OPERATIONS</div>
        <h1>Lead pipeline</h1>
        <p className="analytics-intro">Track every inquiry from first contact through booking and close for <strong>{activeWorkspace.name}</strong>.</p>
        <div className="crm-pipeline-board">
          {stages.map((stage) => {
            const stageLeads = byStage.get(stage) ?? []
            return (
              <section className="crm-pipeline-column" key={stage}>
                <header><strong>{stage.replaceAll('_', ' ')}</strong><span>{stageLeads.length}</span></header>
                <div className="crm-pipeline-cards">
                  {stageLeads.length === 0 ? <p className="crm-pipeline-empty">No leads</p> : stageLeads.map((lead) => (
                    <Link className="crm-pipeline-card" key={lead.id} href={'/dashboard/leads/' + lead.id + '?workspace=' + activeWorkspace.id}>
                      <strong>{[lead.first_name, lead.last_name].filter(Boolean).join(' ') || 'Unnamed lead'}</strong>
                      <span>{lead.company || lead.email || 'Contact details pending'}</span>
                      <small>{lead.service_requested || 'Service not specified'}</small>
                      <time dateTime={lead.created_at}>{new Date(lead.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</time>
                    </Link>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
        <p className="analytics-footnote">This is a read-only pipeline board. Open a lead to change its stage; each transition is recorded in the activity timeline.</p>
      </section>
    </main>
  )
}
