async function post(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function setStatus(form, message) {
  const status = form.querySelector('[role="status"]');
  if (status) status.textContent = message;
}

const leadAgentForm = document.querySelector('#lead-agent-form');
if (leadAgentForm) {
  leadAgentForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(leadAgentForm);
    setStatus(leadAgentForm, 'Submitting your audit request...');
    const button = leadAgentForm.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const result = await post('/api/lead-agent/intake', {
        email: form.get('email'),
        consent: form.get('consent') === 'on',
        contactName: form.get('contactName'),
        phone: form.get('phone'),
        serviceArea: form.get('serviceArea'),
        businessName: form.get('businessName'),
        businessType: form.get('businessType'),
        problem: form.get('problem'),
        desiredOutcome: form.get('desiredOutcome'),
        timeline: form.get('timeline'),
        role: form.get('role'),
        requestedNextStep: form.get('requestedNextStep'),
        source: form.get('source') || 'hyperfya-automation-audit'
      });
      setStatus(leadAgentForm, result.message || 'Your request has been saved for Hyperfya review.');
      leadAgentForm.reset();
    } catch (error) {
      setStatus(leadAgentForm, error.message || 'We could not submit your request. Please try again.');
    } finally {
      if (button) button.disabled = false;
    }
  });
}

const managedGrowthForm = document.querySelector('#managed-growth-form');
if (managedGrowthForm) {
  managedGrowthForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(managedGrowthForm);
    setStatus(managedGrowthForm, 'Preparing secure monthly checkout...');
    const button = managedGrowthForm.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const result = await post('/api/subscription/checkout', { email: form.get('email') });
      if (typeof result.url !== 'string' || !result.url.startsWith('https://')) {
        throw new Error('A secure checkout link could not be created.');
      }
      window.location.href = result.url;
    } catch (error) {
      setStatus(managedGrowthForm, error.message);
      if (button) button.disabled = false;
    }
  });
}

const checkoutForm = document.querySelector('#checkout-form');
if (checkoutForm) {
  checkoutForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(checkoutForm);
    setStatus(checkoutForm, 'Preparing secure checkout...');
    const button = checkoutForm.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const result = await post('/api/checkout', { email: form.get('email') });
      if (typeof result.url !== 'string' || !result.url.startsWith('https://')) {
        throw new Error('A secure checkout link could not be created.');
      }
      window.location.href = result.url;
    } catch (error) {
      setStatus(checkoutForm, error.message || 'Checkout could not be started. Please try again.');
      if (button) button.disabled = false;
    }
  });
}

const year = document.querySelector('#year');
if (year) year.textContent = String(new Date().getFullYear());
