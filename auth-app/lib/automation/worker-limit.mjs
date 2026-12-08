export const MAX_AUTOMATION_JOB_BATCH = 2

export function parseAutomationJobLimit(body) {
  if (body === undefined) return MAX_AUTOMATION_JOB_BATCH
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null
  if (!Object.prototype.hasOwnProperty.call(body, 'limit')) return MAX_AUTOMATION_JOB_BATCH

  const rawLimit = body.limit
  const supplied = typeof rawLimit === 'number'
    ? rawLimit
    : rawLimit === '1' ? 1
      : rawLimit === '2' ? 2
        : NaN

  if (!Number.isInteger(supplied) || supplied < 1 || supplied > MAX_AUTOMATION_JOB_BATCH) {
    return null
  }
  return supplied
}
