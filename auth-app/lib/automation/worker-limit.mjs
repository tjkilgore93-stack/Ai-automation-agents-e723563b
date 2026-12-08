export const MAX_AUTOMATION_JOB_BATCH = 2

export function parseAutomationJobLimit(body) {
  if (body === null || body === undefined) return MAX_AUTOMATION_JOB_BATCH
  if (typeof body !== 'object' || Array.isArray(body)) return null
  if (!Object.prototype.hasOwnProperty.call(body, 'limit')) return MAX_AUTOMATION_JOB_BATCH

  const rawLimit = body.limit
  const supplied = typeof rawLimit === 'number'
    ? rawLimit
    : typeof rawLimit === 'string' && /^[12]$/.test(rawLimit)
      ? Number(rawLimit)
      : NaN

  if (!Number.isInteger(supplied) || supplied < 1 || supplied > MAX_AUTOMATION_JOB_BATCH) {
    return null
  }
  return supplied
}
