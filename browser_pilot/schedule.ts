type Gig = {
  id: string;
  title: string | null;
  date: string;
  start: string | null;
  end: string | null;
  status: string | null;
  venue: string | null;
  calendar: { start: string; end: string } | null;
};

const login = document.querySelector<HTMLFormElement>('#login')!;
const schedule = document.querySelector<HTMLElement>('#schedule')!;
const view = document.querySelector<HTMLSelectElement>('#view')!;
const period = document.querySelector<HTMLSelectElement>('#period')!;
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
  period.selectedIndex = 0;
  search.value = '';
  message.textContent = '';
  login.querySelector<HTMLInputElement>('[name=email]')?.focus();
}

function formatTime(value: string | null) {
  if (!value) return '';
  const [hour, minute] = value.split(':').map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

function escapeCalendarText(value: string) {
  return value.replaceAll('\\', '\\\\').replace(/\r\n|[\r\n]/g, '\\n').replace(/([,;])/g, '\\$1');
}

function downloadCalendar(gig: Gig) {
  if (!gig.calendar) return;
  const timestamp = (value: string) => new Date(value).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const content = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PRS//Gig Calendar//EN', 'BEGIN:VEVENT',
    `UID:${escapeCalendarText(gig.id)}@prs-booking`, `DTSTAMP:${timestamp(new Date().toISOString())}`,
    `DTSTART:${timestamp(gig.calendar.start)}`, `DTEND:${timestamp(gig.calendar.end)}`,
    `SUMMARY:${escapeCalendarText(gig.title || 'PRS gig')}`, `LOCATION:${escapeCalendarText(gig.venue || '')}`,
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
  const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'PRS-gig.ics';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    if (gig.calendar) {
      const calendar = document.createElement('button');
      calendar.type = 'button';
      calendar.className = 'calendar';
      calendar.textContent = 'Download calendar event';
      calendar.setAttribute('aria-label', `Download calendar event for ${gig.title || 'PRS gig'}`);
      calendar.addEventListener('click', () => downloadCalendar(gig));
      card.append(calendar);
    }
    list.append(card);
  }
  message.textContent = visible.length ? `${visible.length} ${period.value === 'past' ? 'past' : 'upcoming'} ${visible.length === 1 ? 'gig' : 'gigs'}`
    : 'No gigs match this view.';
}

async function loadSchedule() {
  pending?.abort();
  const request = new AbortController();
  pending = request;
  gigs = [];
  list.replaceChildren();
  message.textContent = 'Loading schedule…';
  try {
    const response = await fetch(`/api/v1/schedule?${new URLSearchParams({ view: view.value, period: period.value })}`, {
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
period.addEventListener('change', loadSchedule);
search.addEventListener('input', render);
status.addEventListener('change', render);
document.querySelector('#logout')?.addEventListener('click', signOut);
