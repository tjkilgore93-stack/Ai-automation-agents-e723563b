'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

type LeadSource = {
  id: string
  name: string
  source_type: string
  status: string
  public_intake_enabled: boolean
  allowed_origins: string[]
  rate_limit_per_minute: number
  created_at: string
}

export function SourceManager({ workspaceId, initialSources }: {
  workspaceId: string
  initialSources: LeadSource[]
}) {
  const router = useRouter()
  const [sources, setSources] = useState(initialSources)
  const [name, setName] = useState('')
  const [sourceType, setSourceType] = useState('website')
  const [origins, setOrigins] = useState('')
  const [rateLimit, setRateLimit] = useState('20')
  const [token, setToken] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [originDrafts, setOriginDrafts] = useState<Record<string, string>>({})

  async function createSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    setToken('')
    try {
      const response = await fetch('/api/auth/lead-sources', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          name,
          sourceType,
          allowedOrigins: origins.split(/[\n,]+/).map((value) => value.trim()).filter(Boolean),
          rateLimitPerMinute: Number(rateLimit),
        }),
      })
      const result = await response.json()
      if (!response.ok) {
        setNotice(result.error || 'The source could not be created.')
        return
      }
      setSources((current) => [result.source as LeadSource, ...current])
      setToken(result.sourceToken)
      setName('')
      setNotice('Source created. Copy its token now; it is only displayed once.')
      router.refresh()
    } catch {
      setNotice('The source could not be created. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function updateSource(source: LeadSource, updates: Record<string, unknown>) {
    setBusy(true)
    setNotice('')
    try {
      const response = await fetch('/api/auth/lead-sources/' + source.id, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId, ...updates }),
      })
      const result = await response.json()
      if (!response.ok) {
        setNotice(result.error || 'The source could not be updated.')
        return
      }
      setSources((current) => current.map((item) => item.id === source.id ? result.source as LeadSource : item))
      setNotice('Source settings saved.')
      router.refresh()
    } catch {
      setNotice('The source could not be updated. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function copyToken() {
    try {
      await navigator.clipboard.writeText(token)
      setNotice('Source token copied. Store it in the website server environment, never in browser code.')
    } catch {
      setNotice('Copy is unavailable. Select the token and copy it manually.')
    }
  }

  return (
    <div className="crm-source-manager">
      {notice && <p className="workspace-notice" role="status">{notice}</p>}
      <section className="crm-form-card">
        <div className="crm-section-heading"><div><span className="eyebrow">NEW INTAKE CONNECTION</span><h2>Create lead source</h2></div><span className="demo-label">OWNER ONLY</span></div>
        <form className="crm-source-form" onSubmit={createSource}>
          <label>Source name<input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="Main website contact form" /></label>
          <label>Source type<select value={sourceType} onChange={(event) => setSourceType(event.target.value)}><option value="website">Website</option><option value="referral">Referral</option><option value="advertising">Advertising</option><option value="integration">Integration</option><option value="manual">Manual</option></select></label>
          <label className="crm-source-wide">Allowed website origins<textarea required rows={2} value={origins} onChange={(event) => setOrigins(event.target.value)} placeholder="https://hyperfya.com&#10;https://www.hyperfya.com" /></label>
          <label>Requests per minute<input type="number" min={1} max={120} value={rateLimit} onChange={(event) => setRateLimit(event.target.value)} /></label>
          <button className="crm-primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Create source'}</button>
        </form>
        {token && <div className="crm-token-panel"><strong>One-time source token</strong><code>{token}</code><button type="button" className="crm-secondary-button" onClick={copyToken}>Copy token</button><p>Store this token in the website server environment. Do not put it in HTML, browser JavaScript, or public repositories.</p></div>}
      </section>

      <section className="crm-list-card">
        <div className="crm-section-heading"><div><span className="eyebrow">CONNECTED CHANNELS</span><h2>Lead sources <span className="crm-count">{sources.length}</span></h2></div></div>
        {sources.length === 0 ? <div className="crm-empty"><strong>No lead sources configured.</strong><p>Create a website or integration source above.</p></div> : sources.map((source) => (
          <article className="crm-setting-row crm-source-row" key={source.id}>
            <div className="crm-source-info">
              <strong>{source.name}</strong>
              <span>{source.source_type} · {source.rate_limit_per_minute} requests/minute</span>
              <small>{source.public_intake_enabled && source.status === 'active' ? 'Intake enabled' : source.status === 'disabled' ? 'Source disabled' : 'Intake disabled'}</small>
              <label>Allowed origins<textarea rows={2} value={originDrafts[source.id] ?? source.allowed_origins.join('\n')} onChange={(event) => setOriginDrafts((current) => ({ ...current, [source.id]: event.target.value }))} /></label>
              <button type="button" className="crm-secondary-button" disabled={busy} onClick={() => updateSource(source, {
                allowedOrigins: (originDrafts[source.id] ?? source.allowed_origins.join('\n')).split(/[\n,]+/).map((value) => value.trim()).filter(Boolean),
                rateLimitPerMinute: source.rate_limit_per_minute,
              })}>Save origins</button>
            </div>
            <div className="crm-source-actions">
              <button type="button" disabled={busy || source.status === 'disabled'} className="crm-secondary-button" onClick={() => updateSource(source, { status: 'disabled' })}>Disable</button>
              <button type="button" disabled={busy || source.status === 'disabled'} className={source.public_intake_enabled ? 'crm-secondary-button' : 'crm-primary-button'} onClick={() => updateSource(source, { publicIntakeEnabled: !source.public_intake_enabled, allowedOrigins: source.allowed_origins })}>{source.public_intake_enabled ? 'Pause intake' : 'Enable intake'}</button>
              {source.status === 'disabled' && <button type="button" disabled={busy} className="crm-secondary-button" onClick={() => updateSource(source, { status: 'active' })}>Reactivate</button>}
            </div>
          </article>
        ))}
      </section>
      <p className="analytics-footnote">Website intake is server-to-server only. The source token and shared integration secret must remain on the website server. Each request must carry an allowed Origin, a unique Idempotency-Key, and explicit service-response consent.</p>
    </div>
  )
}
