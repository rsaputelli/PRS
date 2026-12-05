type Gig = {
  id: string;
  title: string | null;
  date: string;
  start: string | null;
  end: string | null;
  status: string | null;
  venue: string | null;
};

const login = document.querySelector<HTMLFormElement>('#login')!;
const schedule = document.querySelector<HTMLElement>('#schedule')!;
const view = document.querySelector<HTMLSelectElement>('#view')!;
const search = document.querySelector<HTMLInputElement>('#search')!;
const status = document.querySelector<HTMLSelectElement>('#status')!;
const list = document.querySelector<HTMLUListElement>('#gigs')!;
const message = document.querySelector<HTMLParagraphElement>('#message')!;
const signIn = login.querySelector<HTMLButtonElement>('button')!;
let token = '';
let gigs: Gig[] = [];
let pending: AbortController | undefined;

async function readResponse<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) {
    throw new Error(typeof body.detail === 'string' ? body.detail : 'Unable to complete the request.');
  }
  return body as T;
}

function signOut() {
  pending?.abort();
  pending = undefined;
  token = '';
  gigs = [];
  list.replaceChildren();
  login.hidden = false;
  schedule.hidden = true;
  view.selectedIndex = 0;
  status.selectedIndex = 0;
  search.value = '';
  message.textContent = '';
  login.querySelector<HTMLInputElement>('[name=email]')?.focus();
}

function formatTime(value: string | null) {
  if (!value) return '';
  const [hour, minute] = value.split(':').map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

function render() {
  if (pending) return;
  const query = search.value.trim().toLowerCase();
  const visible = gigs.filter(gig => (!status.value || gig.status === status.value)
    && [gig.title, gig.venue].some(value => (value ?? '').toLowerCase().includes(query)));
  list.replaceChildren();
  for (const gig of visible) {
    const card = document.createElement('li');
    const date = document.createElement('time');
    date.dateTime = gig.date;
    date.textContent = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' })
      .format(new Date(`${gig.date}T00:00:00Z`));
    const title = document.createElement('h2');
    title.textContent = gig.title || 'Untitled gig';
    const details = document.createElement('p');
    details.className = 'details';
    details.textContent = [gig.venue, [formatTime(gig.start), formatTime(gig.end)].filter(Boolean).join(' – '), gig.status]
      .filter(Boolean).join(' · ');
    card.append(date, title, details);
    list.append(card);
  }
  message.textContent = visible.length ? `${visible.length} upcoming ${visible.length === 1 ? 'gig' : 'gigs'}`
    : 'No upcoming gigs match this view.';
}

async function loadSchedule() {
  pending?.abort();
  const request = new AbortController();
  pending = request;
  gigs = [];
  list.replaceChildren();
  message.textContent = 'Loading schedule…';
  try {
    const response = await fetch(`/api/v1/schedule?${new URLSearchParams({ view: view.value })}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const result = await readResponse<{ gigs: Gig[] }>(response);
    if (request.signal.aborted) return;
    gigs = result.gigs;
    pending = undefined;
    render();
  } catch (error) {
    if (request.signal.aborted) return;
    pending = undefined;
    message.textContent = error instanceof Error ? error.message : 'Unable to load the schedule.';
  }
}

login.addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(login);
  signIn.disabled = true;
  message.textContent = 'Signing in…';
  try {
    const response = await fetch('/api/v1/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
    });
    token = (await readResponse<{ access_token: string }>(response)).access_token;
    login.reset();
    login.hidden = true;
    schedule.hidden = false;
    view.focus();
    await loadSchedule();
  } catch (error) {
    message.textContent = error instanceof Error ? error.message : 'Unable to sign in.';
  } finally {
    signIn.disabled = false;
  }
});

view.addEventListener('change', loadSchedule);
search.addEventListener('input', render);
status.addEventListener('change', render);
document.querySelector('#logout')?.addEventListener('click', signOut);
