const fallback = '/dashboard'
const base = 'https://hyperfya.invalid'

// The proxy only supplies dashboard paths. Do not accept arbitrary redirects.
export function safeNextPath(value) {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/')) return fallback
  if (/[\u0000-\u0020\u007f\\]/u.test(value) || value.startsWith('//')) return fallback
  try {
    const target = new URL(value, base)
    if (target.origin !== base || !/^\/dashboard(?:\/[A-Za-z0-9_-]+)*\/?$/.test(target.pathname)) return fallback
    if (value.split(/[?#]/, 1)[0] !== target.pathname) return fallback
    return target.pathname + target.search + target.hash
  } catch {
    return fallback
  }
}
