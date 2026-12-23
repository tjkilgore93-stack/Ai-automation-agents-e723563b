export function normalizeOrganizationRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null
  if (typeof record.id !== 'string' || record.id.length === 0) return null
  if (typeof record.name !== 'string' || record.name.trim().length === 0) return null
  if (typeof record.role !== 'string' || !['owner', 'admin', 'member'].includes(record.role)) return null
  if (record.status !== 'active') return null
  return {
    id: record.id,
    name: record.name.trim().slice(0, 120),
    role: record.role,
  }
}
