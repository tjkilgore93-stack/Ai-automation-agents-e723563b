import Link from 'next/link'
import { logout } from '@/app/auth/actions'
import { createWorkspace, updateProfile } from './actions'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getCurrentWorkspaceRole } from '@/lib/workspace/server'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'

export const dynamic = 'force-dynamic'

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ message?: string; error?: string; workspace?: string }> }) {
  const supabase = await createClient()
  const { userId, claims } = await requireVerifiedUser(supabase)
  const workspaceRole = await getCurrentWorkspaceRole(supabase, userId)
  const params = await searchParams
  const { workspaces, activeWorkspace } = await getTenantWorkspaces(supabase, userId, params.workspace)

  const email = typeof claims.email === 'string' ? claims.email : 'Workspace member'
  const { data: profile } = await supabase.from('profiles').select('display_name').eq('id', userId).maybeSingle()
  const displayName = profile?.display_name?.trim() || email.split('@')[0] || 'there'
  const workspaceProvisioningRequestId = globalThis.crypto.randomUUID()

  return (
    <main className="workspace">
      <aside className="sidebar">
        <Link className="brand" href="/dashboard" aria-label="Hyperfya workspace home">
          <span className="brand-mark">H</span><span>HYPERFYA<span className="brand-dot">.</span></span>
        </Link>
        <div className="sidebar-label">WORKSPACE</div>
        <nav className="side-nav" aria-label="Workspace navigation">
          <a className="nav-item active" href="#overview"><span className="nav-icon">◈</span>Overview</a>
          <a className="nav-item" href="#agents"><span className="nav-icon">✳</span>AI Agents<span className="nav-soon">NEXT</span></a>
          <a className="nav-item" href="#workflows"><span className="nav-icon">⌘</span>Workflows<span className="nav-soon">NEXT</span></a>
          {activeWorkspace && ['owner', 'employee'].includes(activeWorkspace.role) ? <Link className="nav-item" href={"/dashboard/leads?workspace=" + activeWorkspace.id}><span className="nav-icon">▤</span>Lead inbox</Link> : null}
          {activeWorkspace && ['owner', 'employee'].includes(activeWorkspace.role) ? <Link className="nav-item" href={"/dashboard/pipeline?workspace=" + activeWorkspace.id}><span className="nav-icon">▥</span>Pipeline</Link> : null}
          {activeWorkspace?.role === 'owner' ? <Link className="nav-item" href={"/dashboard/automations?workspace=" + activeWorkspace.id}><span className="nav-icon">⌘</span>Automations & approvals</Link> : null}
          {activeWorkspace?.role === 'owner' ? <Link className="nav-item" href={"/dashboard/settings/lead-sources?workspace=" + activeWorkspace.id}><span className="nav-icon">↗</span>Lead sources</Link> : null}
          {activeWorkspace?.role === 'owner' ? <Link className="nav-item" href="/dashboard/team"><span className="nav-icon">♙</span>Team & invitations</Link> : null}<a className="nav-item" href="#activity"><span className="nav-icon">◷</span>Activity</a>{workspaceRole === 'founder' ? <Link className="nav-item" href="/dashboard/analytics"><span className="nav-icon">▥</span>Analytics</Link> : workspaceRole === 'employee' ? <Link className="nav-item" href="/dashboard/my-performance"><span className="nav-icon">◫</span>My performance</Link> : null}<a className="nav-item" href="#profile"><span className="nav-icon">◎</span>Account</a>
        </nav>
        <div className="sidebar-bottom">
          <div className="account-card">
            <div className="avatar">{displayName.slice(0, 1).toUpperCase()}</div>
            <div className="account-copy"><strong>{displayName}</strong><span>{email}</span></div>
          </div>
          <form action={logout}><button className="logout-button" type="submit">↗ <span>Sign out</span></button></form>
        </div>
      </aside>

      <section className="workspace-main" id="overview">
        <header className="workspace-topbar">
          <div className="breadcrumb">Workspace <span>/</span> Overview</div>
          <div className="topbar-right"><span className="secure-label"><i /> Secure session</span><span className="topbar-avatar">{displayName.slice(0, 1).toUpperCase()}</span><form action={logout} className="topbar-logout"><button type="submit">Sign out</button></form></div>
        </header>

        <div className="workspace-content">
          <section className="tenant-switcher" aria-labelledby="tenant-heading">
            <div><span className="eyebrow">TENANT CONTEXT</span><h2 id="tenant-heading">{activeWorkspace?.name || 'No workspace assigned'}</h2><p>{activeWorkspace ? 'Access level: ' + activeWorkspace.role : 'Your account is not yet a member of an active business workspace.'}</p></div>
            {workspaces.length > 1 && <form method="get" action="/dashboard" className="tenant-select-form"><label htmlFor="workspace">Switch workspace</label><select id="workspace" name="workspace" defaultValue={activeWorkspace?.id || ''}>{workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select><button type="submit">Switch</button></form>}
          </section>

          {workspaceRole === 'founder' && (
            <section className="profile-card" aria-labelledby="create-workspace-heading">
              <div className="section-heading compact"><div><span className="eyebrow">FOUNDER CONTROLS</span><h2 id="create-workspace-heading">Create a business workspace</h2></div></div>
              <p className="profile-email">Provision a separate tenant and assign your founder account its owner membership.</p>
              <form action={createWorkspace} className="profile-form">
                <input type="hidden" name="request_id" value={workspaceProvisioningRequestId} />
                <label htmlFor="workspace_name">Business or workspace name</label>
                <input id="workspace_name" name="workspace_name" required minLength={2} maxLength={120} placeholder="e.g. Hyperfya" />
                <button type="submit">Create workspace <span>→</span></button>
              </form>
            </section>
          )}

          <div className="welcome-row">
            <div><div className="eyebrow">YOUR BUSINESS. YOUR INTELLIGENCE.</div><h1>Welcome back, {displayName}.</h1><p className="welcome-subtitle">Your AI-powered workspace is taking shape. Here’s your command center.</p></div>
            <div className="launch-mark"><span>H</span><small>THE FUTURE OF BUSINESS BEGINS NOW</small></div>
          </div>

          {!workspaceRole && <p className="workspace-notice" role="status">Your legacy founder/employee role has not been assigned. Tenant access is independently controlled by active workspace membership.</p>}
          {params.message === 'saved' && <p className="workspace-notice" role="status">Profile saved successfully.</p>}
          {params.message === 'workspace-created' && <p className="workspace-notice" role="status">Workspace created and your owner membership assigned.</p>}{params.message === 'joined' && <p className="workspace-notice" role="status">You have joined the workspace successfully.</p>}
          {params.error?.startsWith('workspace-') && <p className="workspace-notice error" role="alert">Workspace provisioning could not be completed. Check the name, founder permissions, and server configuration.</p>}
          {params.error === 'profile' && <p className="workspace-notice error" role="alert">Your profile could not be saved. Please try again.</p>}

          <div className="section-heading"><div><span className="eyebrow">AT A GLANCE</span><h2>Workspace overview</h2></div><span className="demo-label">FOUNDATION PHASE</span></div>
          <div className="metric-grid">
            <article className="metric-card"><div className="metric-top"><span>AI AGENTS</span><span className="metric-icon">✳</span></div><strong>0</strong><p>No agents deployed yet</p><div className="metric-foot">Agent builder is coming next</div></article>
            <article className="metric-card"><div className="metric-top"><span>WORKFLOWS</span><span className="metric-icon">⌘</span></div><strong>0</strong><p>No workflows running</p><div className="metric-foot">Automation tools are in development</div></article>
            <article className="metric-card"><div className="metric-top"><span>RUNS THIS MONTH</span><span className="metric-icon">◷</span></div><strong>0</strong><p>No activity recorded</p><div className="metric-foot">Your activity will appear here</div></article>
          </div>

          <div className="feature-grid">
            <article className="feature-card feature-primary" id="agents">
              <div className="feature-kicker"><span className="feature-symbol">✳</span><span>INTELLIGENT AUTOMATION</span></div>
              <h2>Your AI team starts here.</h2>
              <p>Build specialized AI agents that help your business handle work, serve customers, and move faster—with your approval at the center.</p>
              <span className="status-pill"><i /> AGENT BUILDER — IN DEVELOPMENT</span>
            </article>
            <article className="feature-card" id="workflows">
              <div className="feature-kicker"><span className="feature-symbol">⌘</span><span>CONNECTED OPERATIONS</span></div>
              <h2>Make the busywork flow.</h2>
              <p>Connect repeatable business processes into workflows you can monitor and control.</p>
              <span className="status-pill muted">WORKFLOW BUILDER — PLANNED</span>
            </article>
          </div>

          <section className="lower-grid" id="activity">
            <article className="activity-card"><div className="section-heading compact"><div><span className="eyebrow">WHAT'S HAPPENING</span><h2>Recent activity</h2></div><span className="live-indicator"><i /> LIVE</span></div><div className="empty-activity"><span className="empty-icon">◷</span><strong>Your activity starts here</strong><p>When you create agents and run workflows, their activity will show up here.</p></div></article>
            <article className="profile-card" id="profile"><div className="section-heading compact"><div><span className="eyebrow">ACCOUNT</span><h2>Your profile</h2></div></div><p className="profile-email">{email}</p><form action={updateProfile} className="profile-form"><label htmlFor="display_name">Display name</label><input id="display_name" name="display_name" defaultValue={profile?.display_name || ''} maxLength={120} placeholder="How should we address you?" /><button type="submit">Save profile <span>→</span></button></form></article>
          </section>
          <footer className="workspace-footer"><span>HYPERFYA <b>·</b> EMPOWERING TECHNOLOGY</span><span>BUILT FOR WHAT'S NEXT.</span></footer>
        </div>
      </section>
    </main>
  )
}
