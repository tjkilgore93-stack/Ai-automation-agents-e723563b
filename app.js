async function post(path, payload) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

document.querySelector('#lead-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const status = document.querySelector('#lead-status');
  status.textContent = 'Sending...';
  try {
    const result = await post('/api/leads', { email: form.get('email'), consent: form.get('consent') === 'on' });
    status.textContent = result.message;
    event.currentTarget.reset();
  } catch (error) {
    if (status) status.textContent = error.message;
    else console.error('Lead capture failed.', error);
  }
});

document.querySelector('#checkout-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const status = document.querySelector('#checkout-status');
  if (status) status.textContent = 'Preparing secure checkout...';
  try {
    const result = await post('/api/checkout', { email: form.get('email') });
    window.location.href = result.url;
  } catch (error) {
    if (status) status.textContent = error.message;
    else console.error('Checkout failed.', error);
  }
});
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

const scorecardForm = document.querySelector('#scorecard-form');
if (scorecardForm) {
  scorecardForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(scorecardForm);
    setStatus(scorecardForm, 'Sending your free scorecard...');
    const button = scorecardForm.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const result = await post('/api/leads', {
        email: form.get('email'),
        consent: form.get('consent') === 'on',
        source: 'hyperfya-scorecard'
      });
      setStatus(scorecardForm, result.message || 'Check your inbox for the scorecard and next steps.');
      scorecardForm.reset();
    } catch (error) {
      setStatus(scorecardForm, error.message || 'We could not send the scorecard. Please try again.');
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
