import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { createLead } from './actions'

export const dynamic = 'force-dynamic'

type Lead = {
  id: string
  first_name: string | null
  last_name: string | null
  email: string | null
  phone: string | null
  company: string | null
  service_requested: string | null
  status: string
  priority: string
  created_at: string
}

const statuses = ['new', 'contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified']

export default async function LeadsPage({ searchParams }: {
  searchParams: Promise<{ workspace?: string; status?: string; message?: string; error?: string }>
}) {
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const params = await searchParams
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, params.workspace)
  if (!activeWorkspace || (params.workspace && params.workspace !== activeWorkspace.id)) redirect('/dashboard')
  if (!['owner', 'employee'].includes(activeWorkspace.role)) redirect('/dashboard')

  const status = params.status && statuses.includes(params.status) ? params.status : null
  let query = supabase.from('leads')
    .select('id,first_name,last_name,email,phone,company,service_requested,status,priority,created_at')
    .eq('workspace_id', activeWorkspace.id)
    .order('created_at', { ascending: false })
    .limit(100)
  if (status) query = query.eq('status', status)
  const { data, error } = await query
  if (error) {
    console.error('[crm] Dashboard lead query failed', { code: error.code })
    throw new Error('CRM_LEAD_LIST_UNAVAILABLE')
  }

  const leads = (data ?? []) as Lead[]
  const errors: Record<string, string> = {
    invalid: 'Enter a valid email address or phone number and check the field lengths.',
    forbidden: 'You do not have permission to add leads in this workspace.',
    create: 'The lead could not be saved. Check the contact details and try again.',
  }

  return (
    <main className="analytics-page crm-page">
      <header className="analytics-topbar">
        <Link href="/dashboard" className="analytics-back">← Workspace overview</Link>
        <span className="analytics-access">CRM · {activeWorkspace.role.toUpperCase()}</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · CUSTOMER OPERATIONS</div>
        <h1>Lead inbox</h1>
        <p className="analytics-intro">Capture, organize, and respond to business inquiries in <strong>{activeWorkspace.name}</strong>. Only active workspace owners and employees can access this inbox.</p>

        {params.message === 'created' && <p className="workspace-notice" role="status">Lead saved. Its creation event was recorded in the workspace timeline.</p>}
        {params.error && <p className="workspace-notice error" role="alert">{errors[params.error] || 'The requested operation could not be completed.'}</p>}

        <section className="crm-form-card">
          <div className="crm-section-heading"><div><span className="eyebrow">NEW CONTACT</span><h2>Add a lead</h2></div><span className="demo-label">MANUAL ENTRY</span></div>
          <form action={createLead} className="crm-lead-form">
            <input type="hidden" name="workspace_id" value={activeWorkspace.id} />
            <label>First name<input name="first_name" maxLength={80} placeholder="First name" /></label>
            <label>Last name<input name="last_name" maxLength={80} placeholder="Last name" /></label>
            <label>Email<input name="email" type="email" maxLength={320} placeholder="name@business.com" /></label>
            <label>Phone<input name="phone" type="tel" maxLength={40} placeholder="+1 (555) 555-0100" /></label>
            <label>Company<input name="company" maxLength={160} placeholder="Company name" /></label>
            <label>Service requested<input name="service_requested" maxLength={160} placeholder="e.g. HVAC repair" /></label>
            <label className="crm-message-field">Inquiry notes<textarea name="message" maxLength={5000} rows={3} placeholder="What does this person need?" /></label>
            <button type="submit">Save lead <span>→</span></button>
          </form>
          <p className="crm-form-hint">At least one contact method—email or phone—is required. New leads begin in the New stage; the system records the initial event automatically.</p>
        </section>

        <section className="crm-list-card">
          <div className="crm-section-heading">
            <div><span className="eyebrow">WORKSPACE PIPELINE</span><h2>Recent leads <span className="crm-count">{leads.length}</span></h2></div>
            <form method="get" action="/dashboard/leads" className="crm-filter-form">
              <input type="hidden" name="workspace" value={activeWorkspace.id} />
              <label htmlFor="lead-status">Filter</label>
              <select id="lead-status" name="status" defaultValue={status || ''}>
                <option value="">All stages</option>
                {statuses.map((value) => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}
              </select>
              <button type="submit">Apply</button>
            </form>
          </div>
          {leads.length === 0 ? (
            <div className="crm-empty"><strong>No leads in this view yet.</strong><p>Add your first contact above. New inquiries will appear here.</p></div>
          ) : (
            <div className="crm-table-wrap">
              <table className="crm-table">
                <thead><tr><th>Contact</th><th>Company / service</th><th>Stage</th><th>Received</th></tr></thead>
                <tbody>
                  {leads.map((lead) => (
                    <tr key={lead.id}>
                      <td><Link className="crm-lead-link" href={'/dashboard/leads/' + lead.id + '?workspace=' + activeWorkspace.id}><strong>{[lead.first_name, lead.last_name].filter(Boolean).join(' ') || 'Unnamed lead'}</strong><span>{lead.email || lead.phone || 'No contact'}</span></Link></td>
                      <td><strong>{lead.company || '—'}</strong><span>{lead.service_requested || '—'}</span></td>
                      <td><span className={'crm-status crm-status-' + lead.status}>{lead.status.replaceAll('_', ' ')}</span></td>
                      <td><time dateTime={lead.created_at}>{new Date(lead.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</time></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <p className="analytics-footnote">Lead records are isolated by workspace. Customer-role memberships are denied CRM access. Public website intake is not connected to this inbox yet.</p>
      </section>
    </main>
  )
}
