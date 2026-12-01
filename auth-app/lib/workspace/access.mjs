const WORKSPACE_ROLES = new Set(['founder', 'employee'])

/**
 * Read the workspace role only from verified Supabase JWT app_metadata.
 * Never authorize from user_metadata, profile fields, request parameters,
 * or browser-submitted role values.
 */
export function getWorkspaceRole(claims) {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null

  const appMetadata = claims.app_metadata
  if (!appMetadata || typeof appMetadata !== 'object' || Array.isArray(appMetadata)) return null

  const role = appMetadata.workspace_role
  return typeof role === 'string' && WORKSPACE_ROLES.has(role) ? role : null
}
