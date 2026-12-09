import Link from 'next/link'
import { randomUUID } from 'node:crypto'
import { createClient } from '@/lib/supabase/server'
import { acceptWorkspaceInvitation } from './actions'

export const dynamic = 'force-dynamic'

export default async function AcceptInvitationPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const params = await searchParams
  const token = params.token || ''
  const validToken = /^[A-Za-z0-9_-]{40,60}$/.test(token)
  const supabase = await createClient()
  const { data } = await supabase.auth.getClaims()
  const signedIn = typeof data?.claims?.sub === 'string'
  const next = validToken ? '/invite/accept?token=' + encodeURIComponent(token) : '/invite/accept'
  return <main>
    <section className="panel">
      <span className="eyebrow">HYPERFYA WORKSPACE ACCESS</span>
      <h1>Accept your invitation</h1>
      {!validToken ? <p className="notice error" role="alert">This invitation link is missing or invalid.</p> : params.error === 'unconfirmed' ? <p className="notice error" role="alert">Confirm your email address before accepting this invitation, then reopen this link.</p> : params.error ? <p className="notice error" role="alert">This invitation is expired, revoked, already used, or does not match the signed-in account.</p> : signedIn ? <>
        <p>Confirm that you want to join the workspace associated with this invitation. The role and workspace are determined by the stored invitation, not by this browser.</p>
        <form action={acceptWorkspaceInvitation}>
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="request_id" value={randomUUID()} />
          <button type="submit">Accept invitation</button>
        </form>
      </> : <>
        <p>Sign in with the email address that received this invitation. If you do not have an account yet, create one and confirm your email before accepting.</p>
        <div className="actions">
          <Link className="button" href={'/login?next=' + encodeURIComponent(next)}>Log in</Link>
          <Link href={'/signup?next=' + encodeURIComponent(next)}>Create account</Link>
        </div>
      </>}
      <p><Link href="/">Back to Hyperfya</Link></p>
    </section>
  </main>
}
