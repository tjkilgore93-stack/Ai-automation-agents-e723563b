export type WorkspaceRole = 'founder' | 'employee'

export function getWorkspaceRole(
  claims: Record<string, unknown> | null | undefined,
): WorkspaceRole | null
