import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { addLeadNote, updateLeadStatus } from './actions'

export const dynamic = 'force-dynamic'

const statuses = ['new', 'contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified']

type Lead = {
  id: string
  first_name: string | null
  last_name: string | null
  email: string | null
  phone: string | null
  company: string | null
  service_requested: string | null
  message: string | null
  status: string
  priority: string
  created_at: string
  updated_at: string
  last_contacted_at: string | null
  booked_at: string | null
  closed_at: string | null
}
type LeadEvent = { id: string; event_type: string; details: Record<string, unknown>; occurred_at: string }
type LeadNote = { id: string; body: string; created_at: string; author_user_id: string }
type LeadAiAssessment = {
  id: string
  model: string
  summary: string
  service_category: string
  urgency: string
  confidence: number
  qualification_questions: string[]
  recommended_next_action: string
  response_draft: string
  safety_escalation: boolean
  status: string
  created_at: string
}

export default async function LeadDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ workspace?: string; message?: string; error?: string }>
}) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, query.workspace)
  if (!activeWorkspace || (query.workspace && query.workspace !== activeWorkspace.id)) redirect('/dashboard')
  if (!['owner', 'employee'].includes(activeWorkspace.role)) redirect('/dashboard')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) notFound()

  const [leadResult, eventsResult, notesResult, assessmentResult, aiConsentResult] = await Promise.all([
    supabase.from('leads').select('id,first_name,last_name,email,phone,company,service_requested,message,status,priority,created_at,updated_at,last_contacted_at,booked_at,closed_at').eq('workspace_id', activeWorkspace.id).eq('id', id).maybeSingle(),
    supabase.from('lead_events').select('id,event_type,details,occurred_at').eq('workspace_id', activeWorkspace.id).eq('lead_id', id).order('occurred_at', { ascending: false }).limit(100),
    supabase.from('lead_notes').select('id,body,created_at,author_user_id').eq('workspace_id', activeWorkspace.id).eq('lead_id', id).order('created_at', { ascending: false }).limit(100),
    supabase.from('lead_ai_assessments').select('id,model,summary,service_category,urgency,confidence,qualification_questions,recommended_next_action,response_draft,safety_escalation,status,created_at').eq('workspace_id', activeWorkspace.id).eq('lead_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('lead_consents').select('granted,channel,captured_at').eq('workspace_id', activeWorkspace.id).eq('lead_id', id).eq('purpose', 'ai_processing').order('captured_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle(),
  ])
  if (leadResult.error || eventsResult.error || notesResult.error || assessmentResult.error || aiConsentResult.error) throw new Error('CRM_LEAD_DETAIL_UNAVAILABLE')
  if (!leadResult.data) notFound()
  const lead = leadResult.data as Lead
  const events = (eventsResult.data ?? []) as LeadEvent[]
  const notes = (notesResult.data ?? []) as LeadNote[]
  const assessment = assessmentResult.data as LeadAiAssessment | null
  const aiConsent = aiConsentResult.data
  const name = [lead.first_name, lead.last_name].filter(Boolean).join(' ') || 'Unnamed lead'
  const errors: Record<string, string> = {
    invalid: 'The submitted status was invalid.',
    status: 'The pipeline stage could not be updated.',
    note: 'The note could not be saved. Keep it between 1 and 10,000 characters.',
  }

  return (
    <main className="analytics-page crm-page">
      <header className="analytics-topbar">
        <Link href={'/dashboard/leads?workspace=' + activeWorkspace.id} className="analytics-back">← Lead inbox</Link>
        <span className="analytics-access">LEAD RECORD</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · LEAD DETAIL</div>
        <div className="crm-detail-title">
          <div><h1>{name}</h1><p className="analytics-intro">{lead.company || 'No company'} · {lead.service_requested || 'Service not specified'}</p></div>
          <span className={'crm-status crm-status-' + lead.status}>{lead.status.replaceAll('_', ' ')}</span>
        </div>
        {query.error && <p className="workspace-notice error" role="alert">{errors[query.error] || 'The requested operation could not be completed.'}</p>}
        {query.message === 'status' && <p className="workspace-notice" role="status">Pipeline stage updated and timeline recorded.</p>}
        {query.message === 'note' && <p className="workspace-notice" role="status">Internal note saved and timeline recorded.</p>}

        <section className="crm-ai-card">
          <div className="crm-section-heading"><div><span className="eyebrow">AI-ASSISTED QUALIFICATION</span><h2>Lead assessment</h2></div><span className="demo-label">HUMAN REVIEW</span></div>
          <div className="crm-ai-consent">AI-processing consent: <strong>{aiConsent?.granted ? 'Granted' : 'Not granted'}</strong>{aiConsent?.captured_at ? <span> · {new Date(aiConsent.captured_at).toLocaleString('en-US')}</span> : null}</div>
          {assessment ? <>
            <div className="crm-ai-heading">
              <span className={'crm-ai-urgency crm-ai-urgency-' + assessment.urgency}>{assessment.urgency.replaceAll('_', ' ')}</span>
              <span>{assessment.service_category} · {Math.round(assessment.confidence * 100)}% model confidence</span>
            </div>
            {assessment.safety_escalation && <p className="crm-ai-safety" role="alert">Safety escalation flagged. A qualified human must review and follow the appropriate emergency procedures.</p>}
            <p className="crm-ai-summary">{assessment.summary}</p>
            <div className="crm-ai-columns">
              <div><strong>Recommended next action</strong><p>{assessment.recommended_next_action}</p></div>
              <div><strong>Qualification questions</strong>{assessment.qualification_questions.length ? <ul>{assessment.qualification_questions.map((question, index) => <li key={index}>{question}</li>)}</ul> : <p>No additional questions suggested.</p>}</div>
            </div>
            <div className="crm-ai-draft"><strong>Suggested response · not sent</strong><p>{assessment.response_draft}</p></div>
            <small className="crm-ai-meta">Model: {assessment.model} · Assessment: {new Date(assessment.created_at).toLocaleString('en-US')} · Status: {assessment.status}</small>
          </> : <p className="crm-empty-copy">{aiConsent?.granted ? 'Consent is recorded. An assessment will appear after the owner enables the workflow and the AI provider is configured.' : 'No AI assessment. This feature requires separate, explicit AI-processing consent.'}</p>}
          <p className="crm-ai-disclaimer">AI output is a suggestion only. Verify every detail before using it; no customer message is sent by this assessment.</p>
        </section>

        <div className="crm-detail-grid">
          <section className="crm-list-card">
            <div className="crm-section-heading"><div><span className="eyebrow">CONTACT</span><h2>Lead information</h2></div></div>
            <dl className="crm-contact-grid">
              <div><dt>Email</dt><dd>{lead.email || '—'}</dd></div>
              <div><dt>Phone</dt><dd>{lead.phone || '—'}</dd></div>
              <div><dt>Company</dt><dd>{lead.company || '—'}</dd></div>
              <div><dt>Service</dt><dd>{lead.service_requested || '—'}</dd></div>
              <div><dt>Received</dt><dd>{new Date(lead.created_at).toLocaleString('en-US')}</dd></div>
              <div><dt>Last contacted</dt><dd>{lead.last_contacted_at ? new Date(lead.last_contacted_at).toLocaleString('en-US') : 'Not recorded'}</dd></div>
            </dl>
            {lead.message && <div className="crm-inquiry"><span>ORIGINAL INQUIRY</span><p>{lead.message}</p></div>}
          </section>

          <section className="crm-form-card">
            <div className="crm-section-heading"><div><span className="eyebrow">PIPELINE CONTROL</span><h2>Update stage</h2></div></div>
            <form action={updateLeadStatus} className="crm-action-form">
              <input type="hidden" name="workspace_id" value={activeWorkspace.id} />
              <input type="hidden" name="lead_id" value={lead.id} />
              <label htmlFor="lead-status">Current stage</label>
              <select id="lead-status" name="status" defaultValue={lead.status}>
                {statuses.map((status) => <option key={status} value={status}>{status.replaceAll('_', ' ')}</option>)}
              </select>
              <button type="submit">Save stage <span>→</span></button>
            </form>
            <div className="crm-date-list">
              <span>Booked: {lead.booked_at ? new Date(lead.booked_at).toLocaleDateString('en-US') : '—'}</span>
              <span>Closed: {lead.closed_at ? new Date(lead.closed_at).toLocaleDateString('en-US') : '—'}</span>
            </div>
          </section>
        </div>

        <div className="crm-detail-grid crm-detail-grid-bottom">
          <section className="crm-form-card">
            <div className="crm-section-heading"><div><span className="eyebrow">PRIVATE WORKSPACE NOTES</span><h2>Add an internal note</h2></div></div>
            <form action={addLeadNote} className="crm-note-form">
              <input type="hidden" name="workspace_id" value={activeWorkspace.id} />
              <input type="hidden" name="lead_id" value={lead.id} />
              <label htmlFor="lead-note">Note</label>
              <textarea id="lead-note" name="body" rows={4} maxLength={10000} required placeholder="Record a call outcome, next step, or useful context..." />
              <button type="submit">Add note <span>→</span></button>
            </form>
            <div className="crm-note-list">
              {notes.length === 0 ? <p className="crm-empty-copy">No internal notes yet.</p> : notes.map((note) => <article key={note.id}><p>{note.body}</p><time dateTime={note.created_at}>{new Date(note.created_at).toLocaleString('en-US')}</time></article>)}
            </div>
          </section>
          <section className="crm-list-card">
            <div className="crm-section-heading"><div><span className="eyebrow">AUDITABLE HISTORY</span><h2>Activity timeline</h2></div><span className="demo-label">{events.length} EVENTS</span></div>
            <div className="crm-timeline">
              {events.length === 0 ? <p className="crm-empty-copy">No activity recorded.</p> : events.map((event) => <article key={event.id}><i /><div><strong>{event.event_type.replaceAll('.', ' ').replaceAll('_', ' ')}</strong><time dateTime={event.occurred_at}>{new Date(event.occurred_at).toLocaleString('en-US')}</time>{event.event_type === 'lead.status_changed' && <p>{String(event.details.from || '—')} → {String(event.details.to || '—')}</p>}</div></article>)}
            </div>
          </section>
        </div>
        <p className="analytics-footnote">Status changes and internal notes are written together with their timeline events. Tenant RLS is enforced on every query and mutation.</p>
      </section>
    </main>
  )
}
