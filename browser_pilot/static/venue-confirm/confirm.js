const details = document.querySelector('#booking-details');
const button = document.querySelector('#confirm-booking');
const status = document.querySelector('#confirmation-status');
const token = new URLSearchParams(location.hash.slice(1)).get('token');

async function updateConfirmation(confirm) {
  button.disabled = true;
  status.textContent = confirm ? 'Confirming booking…' : 'Loading booking…';
  try {
    const response = await fetch('/api/v1/venue-confirmation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, confirm }),
      cache: 'no-store',
    });
    const data = await response.json();
    if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Unable to load booking.');
    if (data.confirmed) {
      history.replaceState(null, '', location.pathname);
      details.replaceChildren();
      details.hidden = button.hidden = true;
      status.textContent = 'Thank you. The booking is confirmed.';
      return;
    }
    const fee = data.fee == null ? null : new Intl.NumberFormat('en-US', {
      style: 'currency', currency: 'USD',
    }).format(Number(data.fee));
    details.replaceChildren();
    for (const [label, value] of Object.entries({
      Event: data.title || 'Live performance', Date: data.date, 'Start (Eastern)': data.start,
      'End (Eastern)': data.end, Venue: data.venue, Fee: fee,
      Sound: data.sound_provided ? 'Provided by venue' : null,
    })) {
      if (value == null) continue;
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      details.append(term, description);
    }
    details.hidden = button.hidden = false;
    status.textContent = 'Review the booking details before confirming.';
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Unable to complete the request.';
  } finally {
    button.disabled = false;
  }
}

if (token && /^[0-9a-f]{32}$/.test(token)) {
  button.addEventListener('click', () => updateConfirmation(true));
  void updateConfirmation(false);
} else {
  status.textContent = 'Open the confirmation link sent with your booking.';
}
