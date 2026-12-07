import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { approveMessage, rejectMessage, setWorkflowEnabled, updateMessageTemplate } from './actions'

export const dynamic = 'force-dynamic'

type Workflow = { id: string; name: string; trigger_event: string; job_type: string; enabled: boolean; config: Record<string, unknown> }
type Template = { id: string; name: string; channel: string; purpose: string; subject: string | null; body: string; status: string; requires_approval: boolean }
type Delivery = { id: string; lead_id: string; recipient: string; subject: string | null; body: string; status: string; created_at: string; channel: string; purpose: string }

const resultMessages: Record<string, string> = {
  'workflow-updated': 'Workflow setting saved.',
  'template-updated': 'Message template saved.',
  approved: 'Message approved and queued for the protected delivery worker.',
  rejected: 'Message draft rejected and cancelled.',
  'consent-required': 'Current channel and purpose consent is required before approval.',
  invalid: 'The submitted settings were invalid.',
  'workflow-error': 'Workflow settings could not be saved.',
  'ai-provider-required': 'Configure OPENAI_API_KEY on the server before enabling AI qualification.',
  'template-invalid': 'Check the template subject and body lengths.',
  'template-error': 'The message template could not be saved.',
  'approval-error': 'The message could not be approved.',
  'rejection-error': 'The message could not be rejected.',
}

export default async function AutomationsPage({ searchParams }: {
  searchParams: Promise<{ workspace?: string; result?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, params.workspace)
  if (!activeWorkspace || (params.workspace && params.workspace !== activeWorkspace.id)) redirect('/dashboard')
  if (activeWorkspace.role !== 'owner') redirect('/dashboard')

  const [workflowResult, templateResult, deliveryResult] = await Promise.all([
    supabase.from('automation_workflows').select('id,name,trigger_event,job_type,enabled,config')
      .eq('workspace_id', activeWorkspace.id).order('created_at', { ascending: true }),
    supabase.from('message_templates').select('id,name,channel,purpose,subject,body,status,requires_approval')
      .eq('workspace_id', activeWorkspace.id).order('created_at', { ascending: true }),
    supabase.from('message_deliveries').select('id,lead_id,recipient,subject,body,status,created_at,channel,purpose')
      .eq('workspace_id', activeWorkspace.id).eq('status', 'pending_approval')
      .order('created_at', { ascending: true }).limit(50),
  ])
  if (workflowResult.error || templateResult.error || deliveryResult.error) throw new Error('AUTOMATION_SETTINGS_UNAVAILABLE')

  const aiProviderReady = Boolean(process.env.OPENAI_API_KEY)
  const workflows = (workflowResult.data ?? []) as Workflow[]
  const templates = (templateResult.data ?? []) as Template[]
  const deliveries = (deliveryResult.data ?? []) as Delivery[]

  return (
    <main className="analytics-page crm-page">
      <header className="analytics-topbar">
        <Link href={'/dashboard?workspace=' + activeWorkspace.id} className="analytics-back">← Workspace overview</Link>
        <span className="analytics-access">OWNER CONTROLS</span>
      </header>
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · AUTOMATION CONTROL</div>
        <h1>Automations & approvals</h1>
        <p className="analytics-intro">Configure lead-response drafts and approve each customer message before delivery for <strong>{activeWorkspace.name}</strong>.</p>
        {params.result && <p className="workspace-notice" role="status">{resultMessages[params.result] || 'Settings updated.'}</p>}
        {!aiProviderReady && workflows.some((workflow) => workflow.job_type === 'qualification_summary') && <p className="workspace-notice">AI qualification is unavailable until the server-side OPENAI_API_KEY is configured. No API key is stored in this repository.</p>}

        <section className="crm-list-card">
          <div className="crm-section-heading"><div><span className="eyebrow">EVENT-DRIVEN WORKFLOWS</span><h2>Workflow controls</h2></div><span className="demo-label">OWNER ONLY</span></div>
          {workflows.length === 0 ? <p className="crm-empty-copy">No workflows are configured.</p> : workflows.map((workflow) => (
            <article className="crm-setting-row" key={workflow.id}>
              <div><strong>{workflow.name}</strong><span>Trigger: {workflow.trigger_event.replaceAll('.', ' ')} · Action: {workflow.job_type.replaceAll('_', ' ')}</span><small>{workflow.enabled ? 'Enabled for new matching events' : 'Disabled — no jobs will be enqueued'}</small></div>
              <form action={setWorkflowEnabled}>
                <input type="hidden" name="workspace_id" value={activeWorkspace.id} />
                <input type="hidden" name="workflow_id" value={workflow.id} />
                <input type="hidden" name="enabled" value={workflow.enabled ? 'false' : 'true'} />
                <button type="submit" disabled={workflow.job_type === 'qualification_summary' && !aiProviderReady && !workflow.enabled} title={workflow.job_type === 'qualification_summary' && !aiProviderReady ? 'Configure the server-side AI provider key first.' : undefined} className={workflow.enabled ? 'crm-secondary-button' : 'crm-primary-button'}>{workflow.enabled ? 'Disable' : 'Enable'}</button>
              </form>
            </article>
          ))}
        </section>

        <section className="crm-form-card">
          <div className="crm-section-heading"><div><span className="eyebrow">MESSAGE CONTENT</span><h2>Response templates</h2></div><span className="demo-label">APPROVAL REQUIRED</span></div>
          {templates.map((template) => (
            <form action={updateMessageTemplate} className="crm-template-form" key={template.id}>
              <input type="hidden" name="workspace_id" value={activeWorkspace.id} />
              <input type="hidden" name="template_id" value={template.id} />
              <div className="crm-template-title"><strong>{template.name}</strong><span>{template.channel} · {template.purpose.replaceAll('_', ' ')}</span></div>
              <label>Subject<input name="subject" maxLength={200} defaultValue={template.subject || ''} /></label>
              <label>Plain-text body<textarea name="body" rows={5} maxLength={10000} defaultValue={template.body} /></label>
              <label>Template status<select name="status" defaultValue={template.status}><option value="draft">Draft</option><option value="active">Active</option><option value="archived">Archived</option></select></label>
              <button type="submit" className="crm-primary-button">Save template</button>
            </form>
          ))}
          <p className="crm-form-hint">Only active templates are used to create response drafts. All outgoing messages remain pending owner approval and require current channel-purpose consent.</p>
        </section>

        <section className="crm-list-card">
          <div className="crm-section-heading"><div><span className="eyebrow">HUMAN REVIEW QUEUE</span><h2>Pending message approvals <span className="crm-count">{deliveries.length}</span></h2></div></div>
          {deliveries.length === 0 ? <div className="crm-empty"><strong>No messages awaiting approval.</strong><p>When an enabled workflow prepares a consented response, it will appear here.</p></div> : deliveries.map((delivery) => (
            <article className="crm-approval-card" key={delivery.id}>
              <div className="crm-approval-meta"><strong>{delivery.recipient}</strong><span>{delivery.channel} · {delivery.purpose.replaceAll('_', ' ')} · {new Date(delivery.created_at).toLocaleString('en-US')}</span></div>
              <h3>{delivery.subject || 'No subject'}</h3>
              <p>{delivery.body}</p>
              <div className="crm-approval-actions">
                <Link href={'/dashboard/leads/' + delivery.lead_id + '?workspace=' + activeWorkspace.id}>Open lead</Link>
                <form action={approveMessage}><input type="hidden" name="workspace_id" value={activeWorkspace.id} /><input type="hidden" name="delivery_id" value={delivery.id} /><button type="submit" className="crm-primary-button">Approve & queue</button></form>
                <form action={rejectMessage}><input type="hidden" name="workspace_id" value={activeWorkspace.id} /><input type="hidden" name="delivery_id" value={delivery.id} /><button type="submit" className="crm-secondary-button">Reject</button></form>
              </div>
            </article>
          ))}
        </section>
        <p className="analytics-footnote">The delivery worker is protected by a server secret and uses Resend idempotency keys. The Cloudflare scheduler is prepared in a separate draft PR but is not deployed. Approving a message only queues it; delivery begins after the scheduler and server secrets are configured. AI qualification remains disabled by default and is capped at 50 assessments per workspace per UTC day when enabled. Production secrets, sender-domain verification, scheduler deployment, and end-to-end delivery validation remain separate release gates.</p>
      </section>
    </main>
  )
}
