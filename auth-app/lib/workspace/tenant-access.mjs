export function resolveTenantWorkspaces(rows, requestedWorkspaceId) {
  if (!Array.isArray(rows)) return { workspaces: [], activeWorkspace: null }

  const workspaces = rows.flatMap((membership) => {
    if (!membership || membership.status !== 'active') return []
    const workspace = Array.isArray(membership.workspace)
      ? membership.workspace[0]
      : membership.workspace
    if (
      !workspace ||
      workspace.status !== 'active' ||
      typeof workspace.id !== 'string' ||
      typeof workspace.name !== 'string' ||
      typeof workspace.slug !== 'string' ||
      !['owner', 'employee', 'customer'].includes(membership.role)
    ) return []

    return [{
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      role: membership.role,
    }]
  })

  const activeWorkspace =
    workspaces.find((workspace) => workspace.id === requestedWorkspaceId) ??
    workspaces[0] ??
    null

  return { workspaces, activeWorkspace }
}
