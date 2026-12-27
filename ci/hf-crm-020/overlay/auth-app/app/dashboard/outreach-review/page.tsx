import Link from 'next/link'
import { redirect } from 'next/navigation'
import { founderReview } from '@/lib/outreach-review/server'
import { recordReview, saveReviewDraft } from './actions'
import { FoundingPilotRegister } from './FoundingPilotRegister'
import { readPostgresRegister } from '@/lib/outreach-review/register-postgres-server'
import { readSyntheticRegister, syntheticRegisterEnabled } from '@/lib/outreach-review/register-fixture'

export const dynamic='force-dynamic'

export default async function OutreachReviewPage({searchParams}:{searchParams:Promise<{organizationId?:string;leadId?:string;status?:string}>}) {
  if(process.env.HYPERFYA_OUTREACH_REVIEW_UI!=='true') redirect('/dashboard')
  const service=await founderReview()
  let organizations:Awaited<ReturnType<typeof service.context>>
  try { organizations=await service.context() } catch { redirect('/dashboard') }
  const p=await searchParams
  const organizationId=typeof p.organizationId==='string'?p.organizationId:''
  const leadId=typeof p.leadId==='string'?p.leadId:''
  let review:Awaited<ReturnType<typeof service.read>>|null=null
  let failed=false
  if(organizationId&&leadId) {
    try { review=await service.read({organizationId,leadId}) } catch { failed=true }
  }
  let register:Awaited<ReturnType<typeof readSyntheticRegister>>|null=null
  let registerFailed=false
  if(organizationId&&process.env.HYPERFYA_PROSPECT_REGISTER_UI==='true') {
    try { register=await readPostgresRegister(organizationId) } catch { registerFailed=true }
  } else if(organizationId&&syntheticRegisterEnabled()) {
    try { register=await readSyntheticRegister(organizationId) } catch { registerFailed=true }
  }
  const draft=review?.draft
  return <main className="analytics-page">
    <header className="analytics-topbar">
      <Link className="analytics-back" href="/dashboard">← Workspace overview</Link>
      <span className="analytics-access">FOUNDER ACCESS</span>
    </header>
    <section className="analytics-content">
      <h1>Founding Pilot review</h1>
      <p className="analytics-intro">Review and approve exact drafts. Approval is recorded for review only; delivery is disabled.</p>
      <section className="analytics-status-card">
        <form method="get">
          <label htmlFor="organizationId">Organization</label>
          <select id="organizationId" name="organizationId" defaultValue={organizationId} required>
            <option value="">Choose an organization</option>
            {organizations.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <label htmlFor="leadId">CRM lead ID</label>
          <input id="leadId" name="leadId" defaultValue={leadId} maxLength={36} />
          <button type="submit">Load workspace or lead</button>
        </form>
        {(failed||p.status==='denied')&&<p role="alert">Review unavailable or changed. Reload the lead before trying again.</p>}
        {review?.status==='held'&&<p role="status">Held: current subscription evidence is unavailable or contact is suppressed. No draft approval is permitted.</p>}
      </section>
      {registerFailed&&<p role="alert">Prospect register unavailable.</p>}
      {register&&<FoundingPilotRegister rows={register} />}
      {review?.status==='ready'&&<section className="analytics-status-card">
        <h2>{draft?'Review draft':'Create draft'}</h2>
        {draft&&<p>Recipient: {draft.recipient} · Revision {draft.revision}</p>}
        {draft&&!draft.current&&<p role="alert">The reviewed data changed. Save a new revision before approval.</p>}
        <form action={saveReviewDraft}>
          <input type="hidden" name="organizationId" value={organizationId} />
          <input type="hidden" name="leadId" value={leadId} />
          <input type="hidden" name="revision" value={draft?.revision??0} />
          <label htmlFor="subject">Subject</label>
          <input id="subject" name="subject" defaultValue={draft?.subject??''} maxLength={200} required />
          <label htmlFor="body">Message</label>
          <textarea id="body" name="body" defaultValue={draft?.body??''} maxLength={4000} rows={8} required />
          <button type="submit">Save draft revision</button>
        </form>
        {draft?.current&&<div>
          <h3>Exact saved revision</h3>
          <p>{draft.subject}</p><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{draft.body}</pre>
          {draft.reviewRecorded ? <p role="status">Current review recorded. Sending disabled.</p> :
          <form action={recordReview}>
            <input type="hidden" name="organizationId" value={organizationId} />
            <input type="hidden" name="leadId" value={leadId} />
            <input type="hidden" name="draftId" value={draft.id} />
            <input type="hidden" name="fingerprint" value={draft.fingerprint} />
            <label><input type="checkbox" name="confirmed" value="yes" required /> I reviewed this exact saved message and recipient.</label>
            <button type="submit">Record founder review</button>
          </form>}
        </div>}
      </section>}
    </section>
  </main>
}
