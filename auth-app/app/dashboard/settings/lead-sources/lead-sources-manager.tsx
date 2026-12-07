'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'

type LeadSource = {
  id: string
  name: string
  source_type: string
  status: string
  created_at: string
}

export default function LeadSourcesManager({
  workspaceId,
  initialSources,
}: {
  workspaceId: string
  initialSources: LeadSource[]
}) {
  const [sources, setSources] = useState(initialSources)
  const [name, setName] = useState('Website form')
  const [sourceType, setSourceType] = useState('website')
  const [sourceKey, setSourceKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function createSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setSourceKey('')
    try {
      const response = await fetch('/api/lead-sources', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId, name, sourceType }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'source_create_failed')
      setSources((current) => [result.source, ...current])
      setSourceKey(result.sourceKey)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'source_create_failed')
    } finally {
      setBusy(false)
    }
  }

  async function disableSource(sourceId: string) {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/lead-sources/' + encodeURIComponent(sourceId), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'source_disable_failed')
      setSources((current) => current.map((source) => source.id === sourceId ? { ...source, status: 'disabled' } : source))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'source_disable_failed')
    } finally {
      setBusy(false)
    }
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(sourceKey)
    } catch {
      setError('Clipboard access is unavailable. Select and copy the key manually.')
    }
  }

  return (
    <div className="source-manager">
      <section className="source-manager-card">
        <h2>Create a lead source</h2>
        <p>Each source receives a private credential. The raw key is shown once; only its hash is stored.</p>
        <form onSubmit={createSource} className="source-manager-form">
          <label>
            Source name
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required />
          </label>
          <label>
            Source type
            <select value={sourceType} onChange={(event) => setSourceType(event.target.value)}>
              <option value="website">Website</option>
              <option value="advertising">Advertising</option>
              <option value="referral">Referral</option>
              <option value="integration">Integration</option>
              <option value="manual">Manual</option>
            </select>
          </label>
          <button type="submit" disabled={busy || !name.trim()}>{busy ? 'Working…' : 'Generate source key'}</button>
        </form>
        {sourceKey ? (
          <div className="source-key-panel" role="status">
            <strong>Copy this key now — it will not be shown again.</strong>
            <code>{sourceKey}</code>
            <button type="button" onClick={copyKey}>Copy key</button>
          </div>
        ) : null}
        {error ? <p className="source-manager-error" role="alert">{error}</p> : null}
      </section>

      <section className="source-manager-card">
        <h2>Configured sources</h2>
        {sources.length ? (
          <div className="source-list">
            {sources.map((source) => (
              <article className="source-list-item" key={source.id}>
                <div>
                  <strong>{source.name}</strong>
                  <span>{source.source_type} · {source.status}</span>
                </div>
                {source.status === 'active' ? (
                  <button type="button" className="source-disable-button" disabled={busy} onClick={() => disableSource(source.id)}>Disable</button>
                ) : <span className="source-disabled-label">Disabled</span>}
              </article>
            ))}
          </div>
        ) : <p>No lead sources have been configured for this workspace.</p>}
      </section>
    </div>
  )
}
