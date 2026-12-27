'use server'
import { redirect } from 'next/navigation'
import { founderReview } from '@/lib/outreach-review/server'

function field(form:FormData,name:string) {
  const values=form.getAll(name)
  if(values.length!==1 || typeof values[0]!=='string') throw new Error('INVALID_REVIEW_FORM')
  return values[0]
}
function destination(org:string,lead:string,status:string) {
  return '/dashboard/outreach-review?'+new URLSearchParams({ organizationId:org, leadId:lead, status }).toString()
}
export async function saveReviewDraft(form:FormData) {
  const organizationId=field(form,'organizationId'),leadId=field(form,'leadId')
  let status='saved'
  try {
    const rev=field(form,'revision')
    if(!/^(0|[1-9][0-9]*)$/.test(rev)) throw Error('INVALID_REVISION')
    await (await founderReview()).save({organizationId,leadId,revision:Number(rev),subject:field(form,'subject'),body:field(form,'body')})
  } catch { status='denied' }
  redirect(destination(organizationId,leadId,status))
}
export async function recordReview(form:FormData) {
  const organizationId=field(form,'organizationId'),leadId=field(form,'leadId')
  let status='reviewed'
  try {
    await (await founderReview()).approve({organizationId,leadId,draftId:field(form,'draftId'),fingerprint:field(form,'fingerprint'),confirmed:field(form,'confirmed')==='yes'})
  } catch { status='denied' }
  redirect(destination(organizationId,leadId,status))
}
