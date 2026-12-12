const byId=(id)=>document.getElementById(id);
async function submitForm(form, endpoint, body, buttonText){
 const button=form.querySelector('button');const notice=form.querySelector('.notice')||byId('notice');button.disabled=true;button.textContent='Please wait…';
 try{const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw new Error(data.error||'Request failed.');return data;}
 catch(error){notice.textContent=error.message;return null;}finally{button.disabled=false;button.textContent=buttonText;}
}
const checkout=byId('checkout-form');
async function startCheckout(mode,button){
 const email=byId('email').value.trim();
 if(!email || !byId('email').reportValidity()) return;
 const notice=byId('notice');button.disabled=true;const original=button.textContent;button.textContent='Please wait…';notice.textContent='';
 try{
  const response=await fetch(mode==='subscription'?'/api/subscription/checkout':'/api/checkout',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({email})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||'Checkout could not be started.');
  if(!data.url)throw new Error('Secure checkout did not return a destination.');
  location.assign(data.url);
 }catch(error){notice.textContent=error.message;button.disabled=false;button.textContent=original;}
}
if(checkout){
 fetch('/api/checkout-options').then(r=>r.json()).then(options=>{
  if(options.oneTimeEnabled)byId('one-time-checkout').hidden=false;
  if(options.subscriptionEnabled)byId('subscription-checkout').hidden=false;
 }).catch(()=>{byId('notice').textContent='Checkout options are temporarily unavailable.';});
 checkout.addEventListener('submit',event=>{event.preventDefault();startCheckout('payment',byId('one-time-checkout'));});
 byId('subscription-checkout').addEventListener('click',()=>startCheckout('subscription',byId('subscription-checkout')));
}
const lead=byId('lead-form');if(lead)lead.addEventListener('submit',async(event)=>{event.preventDefault();const data=await submitForm(lead,'/api/leads',{email:byId('lead-email').value.trim(),consent:byId('consent').checked,consentPurpose:'Receive Hyperfya product and launch updates',source:'website'},'Request updates');if(data)lead.querySelector('.notice').textContent='Your request has been received.';});
const account=byId('account-status');if(account){const token=new URLSearchParams(location.search).get('token');history.replaceState(null,'','/account');const showSession=async()=>{const response=await fetch('/api/session');const data=await response.json();if(!response.ok)throw new Error(data.error||'No active customer session.');account.textContent='Signed in as '+data.email+'. Your entitlement is active.';const recovery=byId('access-resend-form');if(recovery)recovery.hidden=true;const billing=byId('billing-portal');if(billing&&data.subscriptionId){billing.hidden=false;billing.addEventListener('click',async()=>{billing.disabled=true;try{const response=await fetch('/api/customer/billing-portal',{method:'POST'});const result=await response.json();if(!response.ok)throw new Error(result.error||'Unable to open billing management.');location.assign(result.url);}catch(error){account.textContent=error.message;billing.disabled=false;}});}const logout=byId('account-logout');if(logout){logout.hidden=false;logout.addEventListener('click',async()=>{await fetch('/api/session/logout',{method:'POST'});location.reload();});}};const start=async()=>{if(token){const response=await fetch('/api/session/exchange',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});const data=await response.json();if(!response.ok)throw new Error(data.error||'Unable to establish a customer session.');}await showSession();};start().catch(error=>{account.textContent=error.message;const recovery=byId('access-resend-form');if(recovery)recovery.hidden=false;});}
const resend=byId('access-resend-form');if(resend)resend.addEventListener('submit',async(event)=>{event.preventDefault();const button=resend.querySelector('button');const notice=resend.querySelector('.notice');button.disabled=true;notice.textContent='';try{const response=await fetch('/api/access/resend',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:byId('access-email').value.trim()})});const data=await response.json();if(!response.ok)throw new Error(data.error||'Unable to request a sign-in link.');notice.textContent=data.message;}catch(error){notice.textContent=error.message;}finally{button.disabled=false;}});
