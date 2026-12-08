export const MAX_AUTOMATION_JOB_BATCH = 2

export function parseAutomationJobLimit(body) {
  const supplied = body && typeof body === 'object' && !Array.isArray(body) && 'limit' in body
    ? Number(body.limit)
    : MAX_AUTOMATION_JOB_BATCH

  if (!Number.isInteger(supplied) || supplied < 1 || supplied > MAX_AUTOMATION_JOB_BATCH) {
    return null
  }
  return supplied
}
