import Link from 'next/link'
import { randomUUID } from 'node:crypto'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { createWorkspaceInvitation, revokeWorkspaceInvitation, setWorkspaceMemberStatus } from '../actions'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'

export const dynamic = 'force-dynamic'

type Membership = { id: string; user_id: string; role: 'owner' | 'employee' | 'customer'; status: 'active' | 'suspended'; created_at: string }
type Invitation = { invitation_id: string; invitation_email: string; invitation_role: string; invitation_status: string; invitation_expires_at: string; invitation_created_at: string }

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ message?: string; error?: string }> }) {
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId)
  if (!activeWorkspace) redirect('/dashboard')
  const { data: owner, error: ownerError } = await supabase.from('workspace_memberships')
    .select('id').eq('workspace_id', activeWorkspace.id).eq('user_id', userId)
    .eq('role', 'owner').eq('status', 'active').maybeSingle()
  if (ownerError) throw new Error('WORKSPACE_OWNER_LOOKUP_UNAVAILABLE')
  if (!owner) redirect('/dashboard')

  const [{ data: members, error: membersError }, params] = await Promise.all([
    supabase.from('workspace_memberships').select('id,user_id,role,status,created_at')
      .eq('workspace_id', activeWorkspace.id).order('created_at', { ascending: true }),
    searchParams,
  ])
  if (membersError) throw new Error('WORKSPACE_MEMBER_ROSTER_UNAVAILABLE')

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('TRUSTED_DATABASE_CONFIGURATION_MISSING')
  const admin = createSupabaseClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: invitations, error: invitationError } = await admin.rpc('list_workspace_invitations', {
    p_workspace_id: activeWorkspace.id,
    p_actor_user_id: userId,
  })
  if (invitationError) throw new Error('WORKSPACE_INVITATION_LIST_UNAVAILABLE')

  const errors: Record<string, string> = {
    invalid: 'The submitted details were invalid.',
    email: 'Enter a valid email address.',
    role: 'Choose a permitted invitation role.',
    forbidden: 'An active workspace owner is required.',
    'mail-config': 'Invitation email is not configured. Set the server-only Resend variables.',
    'site-config': 'The public site URL is invalid.',
    'invite-create': 'The invitation could not be created.',
    'invite-email': 'The invitation record was created, but email delivery failed. Revoke it before issuing a replacement.',
    'invite-email-revoked': 'Email delivery failed. The pending invitation was automatically revoked; you can safely try again.',
    'invite-rate-limit': 'This workspace has reached the invitation limit of 20 invitations per owner per hour. Try again later.',
    'invite-revoke': 'The invitation could not be revoked.',
    'member-update': 'The membership status could not be changed. Check whether this is the last active owner.',
  }

  return (
    <main className="analytics-page">
      <header className="analytics-topbar">
        <Link className="analytics-back" href="/dashboard">← Workspace</Link>
        <span className="analytics-access">OWNER CONTROLS</span>
      </header>
      <div className="analytics-content">
        <span className="eyebrow">WORKSPACE ADMINISTRATION</span>
        <h1>Team & invitations</h1>
        <p className="analytics-intro">Manage access for <strong>{activeWorkspace.name}</strong>. Only active workspace owners can view and change this roster.</p>
        {params.error && <p className="workspace-notice error" role="alert">{errors[params.error] || 'The requested operation could not be completed.'}</p>}
        {params.message && <p className="workspace-notice" role="status">{params.message === 'invited' ? 'Invitation created and email sent.' : params.message === 'revoked' ? 'Invitation revoked.' : params.message === 'already-invited' ? 'This request was already processed. For security, a new link was not generated; revoke the pending invitation and create a new one if needed.' : 'Membership updated.'}</p>}

        <section className="profile-card" style={{ marginBottom: 18 }}>
          <div className="section-heading compact"><div><span className="eyebrow">NEW INVITATION</span><h2>Invite a teammate or customer</h2></div></div>
          <form action={createWorkspaceInvitation} className="profile-form">
            <input type="hidden" name="workspace_id" value={activeWorkspace.id} />
            <input type="hidden" name="request_id" value={randomUUID()} />
            <label htmlFor="invite-email">Email address</label>
            <input id="invite-email" name="email" type="email" required maxLength={320} placeholder="person@business.com" />
            <label htmlFor="invite-role">Access role</label>
            <select id="invite-role" name="role" defaultValue="employee">
              <option value="employee">Employee</option>
              <option value="customer">Customer</option>
            </select>
            <button type="submit">Send invitation <span>→</span></button>
          </form>
        </section>

        <section className="profile-card" style={{ marginBottom: 18 }}>
          <div className="section-heading compact"><div><span className="eyebrow">ACTIVE TENANT MEMBERS</span><h2>Workspace roster</h2></div><span className="demo-label">{members?.length || 0} MEMBERS</span></div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, textAlign: 'left' }}>
              <thead><tr><th style={{ padding: 10 }}>User ID</th><th style={{ padding: 10 }}>Role</th><th style={{ padding: 10 }}>Status</th><th style={{ padding: 10 }}>Action</th></tr></thead>
              <tbody>{(members as Membership[] || []).map((member) => <tr key={member.id} style={{ borderTop: '1px solid #30343b' }}>
                <td style={{ padding: 10, fontFamily: 'monospace', fontSize: 10 }}>{member.user_id}</td>
                <td style={{ padding: 10 }}>{member.role}</td>
                <td style={{ padding: 10 }}>{member.status}</td>
                <td style={{ padding: 10 }}>{member.role === 'owner' && member.status === 'active' && members?.filter((m: Membership) => m.role === 'owner' && m.status === 'active').length === 1 ? <span style={{ color: '#888' }}>Protected last owner</span> : <form action={setWorkspaceMemberStatus}>
                  <input type="hidden" name="workspace_id" value={activeWorkspace.id} />
                  <input type="hidden" name="target_user_id" value={member.user_id} />
                  <input type="hidden" name="new_status" value={member.status === 'active' ? 'suspended' : 'active'} />
                  <input type="hidden" name="request_id" value={randomUUID()} />
                  <button type="submit" style={{ padding: '7px 9px', border: '1px solid #80632e', borderRadius: 6, background: '#2b2418', color: '#dfbd72', cursor: 'pointer' }}>{member.status === 'active' ? 'Suspend' : 'Reactivate'}</button>
                </form>}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>

        <section className="profile-card">
          <div className="section-heading compact"><div><span className="eyebrow">PENDING & HISTORICAL</span><h2>Invitations</h2></div></div>
          {!invitations?.length ? <p className="profile-email">No invitations have been issued for this workspace.</p> : <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, textAlign: 'left' }}>
              <thead><tr><th style={{ padding: 10 }}>Email</th><th style={{ padding: 10 }}>Role</th><th style={{ padding: 10 }}>Status</th><th style={{ padding: 10 }}>Expires</th><th style={{ padding: 10 }}>Action</th></tr></thead>
              <tbody>{(invitations as Invitation[]).map((invitation) => <tr key={invitation.invitation_id} style={{ borderTop: '1px solid #30343b' }}>
                <td style={{ padding: 10 }}>{invitation.invitation_email}</td><td style={{ padding: 10 }}>{invitation.invitation_role}</td><td style={{ padding: 10 }}>{invitation.invitation_status}</td><td style={{ padding: 10 }}>{new Date(invitation.invitation_expires_at).toLocaleDateString()}</td>
                <td style={{ padding: 10 }}>{invitation.invitation_status === 'pending' ? <form action={revokeWorkspaceInvitation}>
                  <input type="hidden" name="workspace_id" value={activeWorkspace.id} /><input type="hidden" name="invitation_id" value={invitation.invitation_id} /><input type="hidden" name="request_id" value={randomUUID()} />
                  <button type="submit" style={{ padding: '7px 9px', border: '1px solid #713d39', borderRadius: 6, background: '#291817', color: '#ffc3bc', cursor: 'pointer' }}>Revoke</button>
                </form> : <span style={{ color: '#888' }}>—</span>}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        </section>
      </div>
    </main>
  )
}
