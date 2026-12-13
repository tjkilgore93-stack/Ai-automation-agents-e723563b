const sources=['Manual','Signup','Referral','Website','Other']
const steps=['Introduce Hyperfya','Schedule a walkthrough','Review the proposal','Completed']
function info(w,d,create=false){
 if(!d)return null
 let r=d[6]&&w.crm?.find(x=>x.id===d[6])
 if(!r&&create){
  d[5]??=false;d[6]??=crypto.randomUUID()
  r={id:d[6],source:'Manual',events:[],draft:'',status:'None',booking:''}
  w.crm??=[];w.crm.push(r)
 }
 return r||null
}
function logEntry(r,text){
 r.events.unshift([new Date().toISOString(),text]);r.events.length=Math.min(r.events.length,40)
}
function changeStage(w,d,s){
 if(d[3]===s)return
 const r=info(w,d,true)
 logEntry(r,stages[d[3]]+' → '+stages[s])
 d[3]=s;d[4]=steps[s];d[5]=false
 if(r.draft)r.status='Pending'
}
function saveDraft(w,d,msg){
 const text=msg.trim()
 if(!text||text.length>2000)return false
 const r=info(w,d,true)
 r.draft=text;r.status='Pending';logEntry(r,'Draft saved for review')
 return true
}
async function checkReviewQueue(w){
 const box=$('#reviewState'),index=state.active
 if(!box)return
 if(busy||dirty||conflict){box.textContent='Waiting for your changes to save. Resolve any sync errors first.';return}
 const version=rev
 try{
  const res=await accountFetch('/api/reviews',{cache:'no-store'})
  if(!res.ok)throw Error()
  const data=await res.json()
  if(!box.isConnected||w!==state.spaces[state.active]||rev!==version||dirty)return
  if(data.rev!==rev){box.textContent='Newer edits exist. Refresh before deciding.';return}
  const items=data.workspaces[index]||[]
  const count=s=>items.filter(i=>i.status===s).length
  box.textContent=count('Pending')+' pending · '+count('Approved')+' approved · '+count('Rejected')+' rejected'
  const labels={'updates-only':'Product updates only · Sales consent unverified',missing:'Signup removed · No delivery',unlinked:'No linked signup · No delivery'}
  document.querySelectorAll('[data-checkref]').forEach(el=>{
   const item=items.find(x=>x.id===el.dataset.checkref)
   el.textContent=labels[item?.signup]||'Unable to verify signup'
  })
  document.querySelectorAll('[data-decision]').forEach(b=>{
   const id=w.deals[b.dataset.decision]?.[6]
   b.disabled=!items.some(x=>x.id===id&&x.status==='Pending')
  })
 }catch{box.textContent='Could not check saved drafts. Refresh to retry.'}
}
async function decideSaved(w,d,decision){
 if(busy||dirty||conflict||reviewing||w!==state.spaces[state.active])return
 const index=state.active,id=d[6],version=rev
 reviewing=true
 const main=$('main')
 main.inert=true
 statusLine('Recording your decision…')
 try{
  const res=await accountFetch('/api/reviews',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace:index,id,decision,rev:version})})
  if(!res.ok)throw Error()
  const saved=await res.json()
  if(saved.rev!==version+1||dirty||rev!==version)throw Error()
  rev=saved.rev;state.spaces=saved.spaces;last=JSON.stringify(saved.spaces)
  deals=state.spaces[state.active].deals
  reviewing=false
  render()
  statusLine('Decision saved. No message sent.')
 }catch{
  statusLine('Decision unconfirmed. Refresh to check the saved version.')
  const box=$('#reviewState');if(box)box.textContent='Refresh to check the latest decision.'
  document.querySelectorAll('[data-decision]').forEach(b=>b.disabled=true)
 }finally{reviewing=false;main.inert=false}
}
function board(w){
 return '<div class="board">'+stages.map((s,n)=>{
 const cards=w.deals.filter(d=>d[3]===n)
 return `<article><small>${s} · ${cards.length}</small><h2>${money(cards.reduce((a,d)=>a+d[2],0))}</h2>${cards.map(d=>`<a href="#record/${d[6]||w.deals.indexOf(d)}">${esc(d[0])}<small>${esc(d[1])} · ${money(d[2])}</small></a>`).join('')||'<small>No deals</small>'}</article>`
 }).join('')+'</div>'
}
function recordView(w,i){
 const d=w.deals[i]
 if(!d){$('main').innerHTML='<a href="#pipeline">Return to pipeline</a>';return}
 const r=info(w,d)||{source:'Manual',booking:'',events:[]}
 const options=(list,current)=>list.map(x=>'<option '+(current===x?'selected':'')+'>'+x+'</option>').join('')
 $('main').innerHTML=`<a class="accent" href="#pipeline">← Pipeline</a><h1>${esc(d[0])}</h1><div class="grid"><section><h2>${esc(d[1])} · ${money(d[2])}</h2>
 <form id="details" class="entry"><label>Stage<select name="stage">${options(stages,stages[d[3]])}</select></label><label>Lead source<select name="channel">${options(sources,r.source)}</select></label>
 <label>Meeting date · internal only<input name="booking" type="date" value="${r.booking}"></label>
 <label>Internal note<textarea maxlength="400" name="note" placeholder="Add context for your next conversation"></textarea></label>
 <button class="gold">Save changes</button></form></section><article><h2>Activity</h2><small>Latest 40 entries</small>${r.events.map(e=>`<div class="event">${esc(e[1])}<small>${esc(new Date(e[0]).toLocaleString())}</small></div>`).join('')||'<p>No activity recorded yet.</p>'}</article></div>
 <section><h2>Follow-up · ${r.status||'None'}</h2><small>Internal review only. No email is sent.</small>
 <textarea id="draftNote" maxlength="2000" aria-label="Follow-up draft">${esc(r.draft||'Hi '+d[1]+',\n\nFollowing up about '+d[0]+'. Is there a good time to talk this week?')}</textarea>
 <button id="storeDraft" class="gold">Save for review</button> <a class="cta" href="#reviews">Open reviews</a></section>`
 $('#details').onsubmit=e=>{
  e.preventDefault();const f=e.target.elements,rec=info(w,d,true)
  changeStage(w,d,f.stage.selectedIndex)
  if(rec.source!==f.channel.value){rec.source=f.channel.value;logEntry(rec,'Source · '+rec.source)}
  if(rec.booking!==f.booking.value){rec.booking=f.booking.value;logEntry(rec,rec.booking?'Meeting · '+rec.booking:'Meeting removed')}
  if(f.note.value.trim())logEntry(rec,f.note.value.trim())
  location.hash='record/'+rec.id;save()
 }
 $('#storeDraft').onclick=()=>{if(!saveDraft(w,d,$('#draftNote').value))return alert('Enter up to 2,000 characters.');location.hash='reviews';save()}
}
function reviews(w){
 const list=w.deals.filter(d=>info(w,d)?.draft).sort((a,b)=>Number(info(w,b).status==='Pending')-Number(info(w,a).status==='Pending'))
 $('main').innerHTML='<h1>Message reviews</h1><p>Approval records your decision for this draft only. Delivery is disabled.</p><div id="reviewState" class="accent" role="status">Checking saved drafts…</div><br>'+ (list.map(d=>{
 const r=info(w,d),i=w.deals.indexOf(d)
 return `<section class="target"><div class="line"><h2>${esc(d[0])}</h2><span class="accent">${r.status}</span></div><small data-checkref="${r.id}"></small><p class="event">${esc(r.draft)}</p>${r.status==='Pending'?`<button disabled class="gold" data-decision="${i}" value="Approved">Approve</button> <button disabled data-decision="${i}" value="Rejected">Reject</button> `:''}<a class="accent" href="#record/${d[6]||i}">Edit draft ↗</a></section>`
 }).join('')||'<a href="#mate" class="cta">Start a draft with Mate →</a>')
 document.querySelectorAll('[data-decision]').forEach(b=>b.onclick=()=>{decideSaved(w,w.deals[b.dataset.decision],b.value)})
 checkReviewQueue(w)
}
function reports(w){
 const meetings=w.deals.filter(d=>info(w,d)?.booking>=localDay()).sort((a,b)=>info(w,a).booking.localeCompare(info(w,b).booking))
 const rows=sources.map(s=>{
 const ds=w.deals.filter(d=>(info(w,d)?.source||'Manual')===s),won=ds.filter(d=>d[3]===3)
 return ds.length?`<div class="row"><div><b>${s}</b><small>${won.length} of ${ds.length} won · ${Math.round(100*won.length/ds.length)}%</small></div><b>${money(won.reduce((v,d)=>v+d[2],0))}</b></div>`:''
 }).join('')
 $('main').innerHTML=`<h1>Workspace report</h1><div class="grid"><section><h2>Won value by source</h2><p>Share of all deals marked won. Unclassified deals count as manual. Amounts are deal values, not receipts.</p>${rows||'Add your first deal to begin.'}</section><article><h2>Upcoming meetings</h2>${meetings.map(d=>`<a class="row" href="#record/${d[6]||w.deals.indexOf(d)}">${esc(d[0])}<span>${info(w,d).booking}</span></a>`).join('')||'<p>Set a meeting date from a deal in your pipeline.</p>'}</article></div><a class="cta" href="#pipeline">View pipeline →</a>`
}
