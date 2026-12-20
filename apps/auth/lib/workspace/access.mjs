const WORKSPACE_ROLES = new Set(['founder', 'employee'])

/**
 * Accept only a current database role row. JWT claims, user metadata, profile
 * fields, request parameters, and browser-submitted roles are not authority.
 */
export function getWorkspaceRole(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null
  if (record.status !== 'active') return null

  const role = record.role
  return typeof role === 'string' && WORKSPACE_ROLES.has(role) ? role : null
}
