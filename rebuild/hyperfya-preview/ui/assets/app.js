const el=id=>document.getElementById(id), dialog=document.querySelector('dialog');
function show(mode){if(!el('checkout-form').reportValidity())return;el('mode').textContent=mode;el('notice').textContent='';dialog.showModal()}
el('checkout-form').onsubmit=e=>{e.preventDefault();show('One-time purchase')};
el('subscription-checkout').onclick=()=>show('Subscription');
el('finish').onclick=()=>{dialog.close();el('notice').textContent=el('mode').textContent+' confirmed in preview. No payment was taken.'};
el('back').onclick=()=>{dialog.close();el('notice').textContent='Checkout canceled.'};
// Bind this page to the identity present when it was opened, not the identity
// present at submission time. A changed account must reload before saving.
const leadAccount=fetch('/profile',{cache:'no-store'}).then(async response=>{
 if(!response.ok)return null
 const {key}=await response.json()
 return typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)?key:null
}).catch(()=>null)
el('lead-form').onsubmit=async e=>{
 e.preventDefault()
 const form=e.currentTarget,button=form.querySelector('button'),notice=el('lead-notice')
 if(button.disabled||!form.reportValidity())return
 button.disabled=true;notice.textContent='Saving…'
 try{
  const account=await leadAccount
  if(!account){notice.textContent='Sign in and reload this page before saving.';return}
  const r=await fetch('/api/leads',{method:'POST',headers:{'Content-Type':'application/json','X-Preview-Account':account},body:JSON.stringify({email:el('lead-email').value,consent:el('consent').checked})})
  if(r.status===412){notice.textContent='Account changed. Reload this page before saving.';return}
  if(r.status===422){notice.textContent='Check your email address and consent.';return}
  if(!r.ok||!(await r.json()).saved)throw Error()
  form.reset();notice.textContent='Saved to your private lead inbox. No email sent.'
 }catch{notice.textContent='Save unconfirmed. Check the inbox or sign in again and retry.'}
 finally{button.disabled=false}
}
