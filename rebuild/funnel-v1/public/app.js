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
const account=byId('account-status');if(account){const token=new URLSearchParams(location.search).get('token');history.replaceState(null,'','/account');if(!token){account.textContent='Your access link is missing. Open the secure link from your purchase email.';}else{fetch('/api/course-access?token='+encodeURIComponent(token)).then(async(response)=>{const data=await response.json();if(!response.ok)throw new Error(data.error||'Unable to verify access.');account.textContent=data.subscription ? 'Subscription verified. Your entitlement is active'+(data.subscription.accessUntil ? ' through '+new Date(data.subscription.accessUntil).toLocaleString() : '')+'. Subscription reference: '+data.subscription.id : 'Purchase verified. Your entitlement is active. Order reference: '+data.order.id;}).catch(error=>{account.textContent=error.message;});}}
