export type WorkspaceRole = 'founder' | 'employee'

export function getWorkspaceRole(
  record: { role?: unknown; status?: unknown } | null | undefined,
): WorkspaceRole | null
