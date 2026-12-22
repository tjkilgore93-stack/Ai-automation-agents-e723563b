// HR records are fetched on demand and never written to localStorage.
async function peopleView(){
 const main=document.querySelector('main')
 const panel=document.createElement('section')
 main.replaceChildren(panel)
 panel.innerHTML='<h1>People</h1><p>Private HR preview. Use sample data only. HR workspaces are separate from business workspaces.</p><p role="status">Loading…</p>'
 const status=panel.querySelector('[role=status]')
 const active=()=>panel.isConnected&&location.hash==='#people'
 async function api(path,body){
  const r=await accountFetch('/api/hr/'+path,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  if(!r.ok)throw Error('HR unavailable or request rejected')
  return r.json()
 }
 try{
  const data=await api('workspaces')
  if(!active())return
  status.textContent=''
  const form=document.createElement('form')
  form.innerHTML='<label>HR workspace name<input required maxlength="120"></label><button class="gold">Create HR workspace</button>'
  panel.append(form)
  form.onsubmit=async e=>{e.preventDefault();const button=form.querySelector('button');button.disabled=true;try{await api('workspaces',{name:form.querySelector('input').value.trim()});if(active())await peopleView()}catch{if(active())status.textContent='Workspace creation failed.'}finally{button.disabled=false}}
  const select=document.createElement('select')
  select.setAttribute('aria-label','HR workspace')
  for(const w of data.workspaces){const o=document.createElement('option');o.value=w.workspace_id;o.textContent=w.name;select.append(o)}
  if(!data.workspaces.length)return
  panel.append(select)
  const employee=document.createElement('form')
  employee.innerHTML='<h2>Add sample employee</h2><label>Name<input name="name" required maxlength="120"></label><label>Job title<input name="title" maxlength="120"></label><button class="gold">Add employee</button>'
  panel.append(employee)
  const list=document.createElement('div');panel.append(list)
  let version=0
  async function refresh(){
   const v=++version,w=select.value;list.textContent='Loading employees…'
   try{const result=await api('employees?workspace='+encodeURIComponent(w));if(!active()||v!==version)return;list.replaceChildren();const heading=document.createElement('h2');heading.textContent='Employee directory';list.append(heading);if(!result.employees.length)list.append(document.createTextNode('No employees yet.'));for(const row of result.employees){const item=document.createElement('div');item.className='row';item.textContent=[row.display_name,row.job_title,row.status].filter(Boolean).join(' · ');list.append(item)}}catch{if(active()&&v===version)list.textContent='Employee directory unavailable.'}
  }
  select.onchange=refresh
  employee.onsubmit=async e=>{e.preventDefault();const button=employee.querySelector('button');button.disabled=true;try{await api('employees',{workspace_id:select.value,display_name:employee.elements.name.value.trim(),job_title:employee.elements.title.value.trim()});if(active()){employee.reset();status.textContent='Employee added.';await refresh()}}catch{if(active())status.textContent='Employee creation failed.'}finally{button.disabled=false}}
  await refresh()
 }catch{if(active())status.textContent='People is unavailable. Owner access and HR storage must be configured.'}
}
