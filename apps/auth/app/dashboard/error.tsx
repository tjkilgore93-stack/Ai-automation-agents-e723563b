'use client'

export default function DashboardError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="analytics-page">
      <section className="analytics-content">
        <div className="eyebrow">HYPERFYA · SECURE WORKSPACE</div>
        <h1>We couldn't verify your access</h1>
        <p className="analytics-intro">An authentication or workspace-permission service is temporarily unavailable. No protected workspace data has been loaded.</p>
        <section className="analytics-status-card">
          <h2>Temporary service issue</h2>
          <p>Please try again. If this continues, the service may need administrator attention.</p>
          <button className="analytics-retry-button" onClick={() => reset()}>Try again</button>
        </section>
      </section>
    </main>
  )
}
