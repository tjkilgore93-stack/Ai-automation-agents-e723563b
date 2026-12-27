// Candidate server-rendered, display-only component for the existing founder page.
// Mount only after the existing founder/owner scope and private register reader succeed.
type RegisterRow = {id:string;business:string;sector:string;channel:'email'|'unverified';disposition:'HOLD'|'SUPPRESS';reason:string;canSend:false;canApprove:false}
export function FoundingPilotRegister({rows}:{rows:readonly RegisterRow[]}) {
 return <section className="analytics-status-card">
  <h2>Founding Pilot prospect register</h2>
  <p>Review only. No subscription proof is issued here. Sending and approval are disabled.</p>
  <p>{rows.length} prospects · {rows.filter(r=>r.disposition==='HOLD').length} held · {rows.filter(r=>r.disposition==='SUPPRESS').length} suppressed</p>
  <table><thead><tr><th scope="col">Prospect</th><th scope="col">Sector</th><th scope="col">Channel</th><th scope="col">Status</th></tr></thead>
  <tbody>{rows.map(r=><tr key={r.id}><td>{r.business}</td><td>{r.sector}</td><td>{r.channel==='email'?'Email on file':'Unverified'}</td><td>{r.disposition==='SUPPRESS'?'Suppressed — stop signal':r.reason==='CHANNEL_UNVERIFIED'?'Held — verify channel':'Held — subscription proof required'}</td></tr>)}</tbody></table>
 </section>
}
