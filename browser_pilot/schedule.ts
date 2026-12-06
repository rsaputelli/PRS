type Gig = {
  id: string;
  title: string | null;
  date: string;
  start: string | null;
  end: string | null;
  status: string | null;
  venue: string | null;
  staffing_gaps: string[];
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
const legacyTools = document.querySelector<HTMLDetailsElement>('#legacy-tools')!;
const bookingPanel = document.querySelector<HTMLDetailsElement>('#booking-panel')!;
const booking = document.querySelector<HTMLFormElement>('#booking')!;
const bookingResult = document.querySelector<HTMLParagraphElement>('#booking-result')!;
const submitBooking = document.querySelector<HTMLButtonElement>('#submit-booking')!;
const saveDraft = document.querySelector<HTMLButtonElement>('#save-draft')!;
const draftList = document.querySelector<HTMLUListElement>('#drafts')!;
const loadDrafts = document.querySelector<HTMLButtonElement>('#load-drafts')!;
type Draft = { id: string; booking: Record<string, string | boolean> };
let currentDraft: Draft | undefined;
let draftListRequest: AbortController | undefined;
let bookingRequest: AbortController | undefined;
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
  clearBooking();
  booking.reset();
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
    if (gig.staffing_gaps.length) {
      const gaps = document.createElement('p');
      gaps.textContent = `Missing: ${gig.staffing_gaps.join(', ')}`;
      card.append(gaps);
    }
    if (gig.calendar) {
      const calendar = document.createElement('button');
      calendar.type = 'button';
      calendar.className = 'calendar';
      calendar.textContent = 'Download calendar event';
      calendar.setAttribute('aria-label', `Download calendar event for ${gig.title || 'PRS gig'}`);
      calendar.addEventListener('click', () => downloadCalendar(gig));
      card.append(calendar);
    }
    if (view.value === 'all') {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'calendar';
      edit.textContent = 'Edit gig';
      edit.setAttribute('aria-label', `Edit ${gig.title || 'gig'}`);
      edit.addEventListener('click', () => openGigEditor(gig.id));
      card.append(edit);
    }
    list.append(card);
  }
  message.textContent = visible.length ? `${visible.length} ${period.value === 'past' ? 'past' : 'upcoming'} ${visible.length === 1 ? 'gig' : 'gigs'}`
    : view.value === 'staffing' ? 'No staffing gaps match this view.' : 'No gigs match this view.';
}

function clearBooking() {
  resetGigEditor();
  resetVenueTools();
  resetRoster();
  resetCloseout();
  resetContracts();
  resetTaxReview();
  resetTaxRecords();
  resetTaxBulk();
  legacyTools.hidden = true;
  legacyTools.open = false;
  bookingRequest?.abort();
  draftListRequest?.abort();
  draftList.replaceChildren();
  loadDrafts.disabled = false;
  saveDraft.hidden = true;
  saveDraft.disabled = false;
  currentDraft = undefined;
  submitBooking.hidden = true;
  bookingPanel.hidden = true;
  bookingPanel.open = false;
  bookingResult.textContent = '';
}

async function loadSchedule() {
  clearBooking();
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
    bookingPanel.hidden = view.value !== 'all';
    legacyTools.hidden = view.value !== 'all' && view.value !== 'staffing';
    venueTools.hidden = legacyTools.hidden;
    rosterTools.hidden = legacyTools.hidden;
    closeoutTools.hidden = legacyTools.hidden;
    contractTools.hidden = legacyTools.hidden;
    taxReviewTools.hidden = legacyTools.hidden;
    taxRecordTools.hidden = legacyTools.hidden;
    taxBulkTools.hidden = legacyTools.hidden;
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

booking.addEventListener('input', () => {
  bookingRequest?.abort();
  currentDraft = undefined;
  submitBooking.hidden = true;
  saveDraft.hidden = true;
  saveDraft.disabled = false;
  bookingResult.textContent = '';
});

booking.addEventListener('submit', async event => {
  event.preventDefault();
  bookingRequest?.abort();
  const request = new AbortController();
  bookingRequest = request;
  const values = new FormData(booking);
  const body = {
    title: String(values.get('title') ?? ''), event_date: String(values.get('event_date') ?? ''),
    start_time: String(values.get('start_time') ?? ''), end_time: String(values.get('end_time') ?? ''),
    contract_status: String(values.get('contract_status') ?? ''), is_private: values.has('is_private'),
    notify_players: values.has('notify_players'),
  };
  saveDraft.hidden = true;
  saveDraft.disabled = false;
  bookingResult.textContent = 'Checking booking…';
  try {
    const response = await fetch('/api/v1/bookings/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const result = await readResponse<{
      title: string; date: string; start_time: string; end_time: string; contract_status: string;
      is_private: boolean; notify_players: boolean; ends_next_day: boolean;
    }>(response);
    if (request.signal.aborted) return;
    currentDraft = { id: currentDraft?.id ?? crypto.randomUUID(), booking: body };
    saveDraft.hidden = false;
    bookingResult.textContent = [
      result.title, result.date, `${formatTime(result.start_time)} – ${formatTime(result.end_time)}${result.ends_next_day ? ' next day' : ''}`,
      result.contract_status, result.is_private ? 'Private event' : 'Public event',
      result.notify_players ? 'Player emails selected' : 'Player emails off', 'Preview only',
    ].join(' · ');
  } catch (error) {
    if (!request.signal.aborted) {
      bookingResult.textContent = error instanceof Error ? error.message : 'Unable to preview booking.';
    }
  }
});

saveDraft.addEventListener('click', async () => {
  if (!currentDraft) return;
  bookingRequest?.abort();
  const request = new AbortController();
  bookingRequest = request;
  saveDraft.disabled = true;
  bookingResult.textContent = 'Saving draft…';
  try {
    const response = await fetch('/api/v1/bookings/drafts', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(currentDraft), signal: request.signal,
    });
    await readResponse<Draft>(response);
    if (request.signal.aborted) return;
    bookingResult.textContent = 'Draft saved. Staging submission creates a basic gig without calendar updates or emails.';
    submitBooking.hidden = false;
    submitBooking.disabled = false;
    saveDraft.hidden = true;
  } catch (error) {
    if (!request.signal.aborted) {
      bookingResult.textContent = error instanceof Error ? error.message : 'Unable to save the draft.';
    }
  } finally {
    if (!request.signal.aborted) saveDraft.disabled = false;
  }
});

loadDrafts.addEventListener('click', async () => {
  const request = new AbortController();
  draftListRequest = request;
  loadDrafts.disabled = true;
  try {
    const result = await readResponse<{ drafts: Draft[] }>(await fetch('/api/v1/bookings/drafts', {
      headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
    }));
    if (request.signal.aborted) return;
    draftList.replaceChildren();
    for (const draft of result.drafts) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${draft.booking.title || 'Untitled gig'} · ${draft.booking.event_date}`;
      button.addEventListener('click', () => {
        bookingRequest?.abort();
        for (const [name, value] of Object.entries(draft.booking)) {
          const field = booking.elements.namedItem(name);
          if (field instanceof HTMLInputElement && field.type === 'checkbox') field.checked = value === true;
          else if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = String(value);
        }
        // A reopened draft becomes a new submission only after the user edits it.
        currentDraft = draft;
        submitBooking.hidden = false;
        submitBooking.disabled = false;
        saveDraft.hidden = true;
        saveDraft.disabled = false;
        bookingResult.textContent = 'Draft reopened. Preview it to review the booking.';
        booking.querySelector('input')?.focus();
      });
      item.append(button);
      draftList.append(item);
    }
    if (!result.drafts.length) bookingResult.textContent = 'No saved drafts.';
  } catch (error) {
    if (!request.signal.aborted) {
      bookingResult.textContent = error instanceof Error ? error.message : 'Unable to load drafts.';
    }
  } finally {
    if (!request.signal.aborted) loadDrafts.disabled = false;
  }
});

submitBooking.addEventListener('click', async () => {
  if (!currentDraft) return;
  const draftId = currentDraft.id;
  bookingRequest?.abort();
  const request = new AbortController();
  bookingRequest = request;
  submitBooking.disabled = true;
  bookingResult.textContent = 'Creating staging gig…';
  try {
    await readResponse<{ gig_id: string }>(await fetch(`/api/v1/bookings/drafts/${draftId}/submit`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
    }));
    if (request.signal.aborted) return;
    submitBooking.hidden = true;
    bookingResult.textContent = 'Staging gig created. Refresh the schedule to view it.';
  } catch (error) {
    if (!request.signal.aborted) {
      bookingResult.textContent = error instanceof Error ? error.message : 'Unable to create the staging gig.';
      submitBooking.disabled = false;
    }
  }
});

type Venue = { id: string; name: string; updated_at: string | null } & Record<string, string | null>;
const venueTools = document.querySelector<HTMLDetailsElement>('#venue-tools')!;
const venueForm = document.querySelector<HTMLFormElement>('#venue-form')!;
const venuePicker = document.querySelector<HTMLSelectElement>('#venue-picker')!;
const venueResult = document.querySelector<HTMLParagraphElement>('#venue-result')!;
const moreVenues = document.querySelector<HTMLButtonElement>('#more-venues')!;
const loadVenues = document.querySelector<HTMLButtonElement>('#load-venues')!;
const saveVenue = venueForm.querySelector<HTMLButtonElement>('button')!;
const venues = new Map<string, Venue>();
const newVenue = document.querySelector<HTMLButtonElement>('#new-venue')!;
let venueDraft: { request_id: string; fingerprint: string } | undefined;
let creatingVenue = false;
let venueOffset: number | null = null;
let venueRequest: AbortController | undefined;

function resetVenueTools() {
  creatingVenue = false;
  venueDraft = undefined;
  newVenue.disabled = false;
  venueRequest?.abort();
  venues.clear();
  venueTools.hidden = true;
  venueTools.open = false;
  venueForm.reset();
  venueForm.hidden = true;
  venuePicker.replaceChildren(new Option('Select a venue', ''));
  venuePicker.disabled = true;
  moreVenues.hidden = true;
  moreVenues.disabled = false;
  loadVenues.disabled = false;
  saveVenue.disabled = false;
  venueResult.textContent = '';
  venueOffset = null;
}

async function fetchVenues(offset: number) {
  venueRequest?.abort();
  const request = new AbortController();
  venueRequest = request;
  loadVenues.disabled = moreVenues.disabled = saveVenue.disabled = true;
  venueResult.textContent = 'Loading venues…';
  try {
    const response = await fetch(`/api/v1/venues?offset=${offset}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
    });
    const data = await readResponse<{ venues: Venue[]; next_offset: number | null }>(response);
    if (request.signal.aborted) return;
    if (!offset) {
      creatingVenue = false;
      venueDraft = undefined;
      venues.clear();
      venuePicker.replaceChildren(new Option('Select a venue', ''));
      venueForm.hidden = true;
      venueForm.reset();
    }
    for (const venue of data.venues) {
      const id = String(venue.id);
      if (!venues.has(id)) venuePicker.add(new Option(venue.name || 'Unnamed venue', id));
      venues.set(id, venue);
    }
    venueOffset = data.next_offset;
    moreVenues.hidden = venueOffset === null;
    venuePicker.disabled = !venues.size;
    venueResult.textContent = venues.size ? '' : 'No venues found.';
  } catch (error) {
    if (!request.signal.aborted) venueResult.textContent = error instanceof Error ? error.message : 'Unable to load venues.';
  } finally {
    if (!request.signal.aborted) loadVenues.disabled = moreVenues.disabled = saveVenue.disabled = false;
  }
}

function showVenue() {
  const venue = venues.get(venuePicker.value);
  venueForm.hidden = !venue;
  if (!venue) return;
  for (const name of new FormData(venueForm).keys()) {
    const field = venueForm.elements.namedItem(name);
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.value = venue[name] ?? '';
  }
}

loadVenues.addEventListener('click', () => fetchVenues(0));
moreVenues.addEventListener('click', () => { if (venueOffset !== null) void fetchVenues(venueOffset); });
venuePicker.addEventListener('change', () => {
  creatingVenue = false;
  venueDraft = undefined;
  showVenue();
});
newVenue.addEventListener('click', () => {
  creatingVenue = true;
  venueDraft = undefined;
  venuePicker.value = '';
  venueForm.reset();
  venueForm.hidden = false;
  venueResult.textContent = '';
  venueForm.querySelector('input')?.focus();
});
venueForm.addEventListener('submit', async event => {
  event.preventDefault();
  const id = venuePicker.value;
  const venue = venues.get(id);
  if (!venue && !creatingVenue) return;
  const request = new AbortController();
  venueRequest = request;
  const fields = Object.fromEntries(new FormData(venueForm));
  const fingerprint = JSON.stringify(fields);
  if (!venue && venueDraft?.fingerprint !== fingerprint) {
    venueDraft = { request_id: crypto.randomUUID(), fingerprint };
  }
  const body = venue ? { ...fields, updated_at: venue.updated_at }
    : { fields, request_id: venueDraft?.request_id };
  loadVenues.disabled = moreVenues.disabled = saveVenue.disabled = venuePicker.disabled = newVenue.disabled = true;
  venueResult.textContent = 'Saving venue…';
  try {
    const response = await fetch(venue ? `/api/v1/venues/${encodeURIComponent(id)}` : '/api/v1/venues', {
      method: venue ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: request.signal,
    });
    const saved = await readResponse<Venue>(response);
    if (request.signal.aborted) return;
    if (!venue) {
      await fetchVenues(0);
      if (!venueTools.hidden) {
        newVenue.disabled = false;
        venueResult.textContent = 'Venue added.';
      }
      return;
    }
    venues.set(id, saved);
    venuePicker.options[venuePicker.selectedIndex].text = saved.name;
    showVenue();
    venueResult.textContent = 'Venue saved.';
  } catch (error) {
    if (!request.signal.aborted) venueResult.textContent = error instanceof Error ? error.message : 'Unable to save venue.';
  } finally {
    if (!request.signal.aborted) loadVenues.disabled = moreVenues.disabled = saveVenue.disabled = newVenue.disabled = false;
    venuePicker.disabled = !venues.size;
  }
});

type RosterPerson = {
  id: string;
  display_name: string | null; first_name: string | null; last_name: string | null;
  email: string | null; phone: string | null; active: boolean | null;
  instrument?: string | null; company?: string | null;
};
const rosterTools = document.querySelector<HTMLDetailsElement>('#roster-tools')!;
const rosterGroup = document.querySelector<HTMLSelectElement>('#roster-group')!;
const rosterList = document.querySelector<HTMLUListElement>('#roster-list')!;
const rosterStatus = document.querySelector<HTMLParagraphElement>('#roster-status')!;
const loadRoster = document.querySelector<HTMLButtonElement>('#load-roster')!;
const moreRoster = document.querySelector<HTMLButtonElement>('#more-roster')!;
let rosterRequest: AbortController | undefined;
let rosterOffset: number | null = null;

function resetRoster() {
  rosterRequest?.abort();
  rosterTools.hidden = true;
  rosterTools.open = false;
  rosterGroup.selectedIndex = 0;
  clearRosterResults();
}

function clearRosterResults() {
  resetRosterEditor();
  rosterRequest?.abort();
  rosterList.replaceChildren();
  rosterStatus.textContent = '';
  rosterOffset = null;
  loadRoster.disabled = false;
  moreRoster.disabled = false;
  moreRoster.hidden = true;
}

async function fetchRoster(offset: number) {
  rosterRequest?.abort();
  const request = new AbortController();
  rosterRequest = request;
  loadRoster.disabled = moreRoster.disabled = true;
  resetRosterEditor();
  rosterStatus.textContent = 'Loading directory…';
  try {
    const response = await fetch(`/api/v1/roster/${rosterGroup.value}?offset=${offset}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const result = await readResponse<{ people: RosterPerson[]; next_offset: number | null }>(response);
    if (request.signal.aborted) return;
    if (!offset) rosterList.replaceChildren();
    for (const person of result.people) {
      const item = document.createElement('li');
      const name = document.createElement('h2');
      name.textContent = person.display_name || [person.first_name, person.last_name].filter(Boolean).join(' ') || 'Unnamed';
      const details = document.createElement('p');
      details.textContent = [person.instrument, person.company, person.email, person.phone,
        person.active === false ? 'Inactive' : ''].filter(Boolean).join(' · ');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = 'Edit roster entry';
      edit.setAttribute('aria-label', `Edit ${name.textContent}`);
      edit.addEventListener('click', () => openRosterEditor(person));
      item.append(name, details, edit);
      rosterList.append(item);
    }
    rosterOffset = result.next_offset;
    moreRoster.hidden = rosterOffset === null;
    rosterStatus.textContent = rosterList.children.length ? '' : 'No directory entries found.';
  } catch (error) {
    if (!request.signal.aborted) rosterStatus.textContent = error instanceof Error ? error.message : 'Unable to load the directory.';
  } finally {
    if (!request.signal.aborted) loadRoster.disabled = moreRoster.disabled = false;
  }
}

rosterGroup.addEventListener('change', clearRosterResults);
loadRoster.addEventListener('click', () => fetchRoster(0));
moreRoster.addEventListener('click', () => { if (rosterOffset !== null) void fetchRoster(rosterOffset); });

const closeoutTools = document.querySelector<HTMLDetailsElement>('#closeout-tools')!;
const closeoutStatus = document.querySelector<HTMLSelectElement>('#closeout-status')!;
const closeoutGig = document.querySelector<HTMLSelectElement>('#closeout-gig')!;
const closeoutSummary = document.querySelector<HTMLParagraphElement>('#closeout-summary')!;
const closeoutAction = document.querySelector<HTMLButtonElement>('#change-closeout-status')!;
const receiptForm = document.querySelector<HTMLFormElement>('#receipt-form')!;
const receiptFeedback = document.querySelector<HTMLParagraphElement>('#receipt-feedback')!;
const receiptButton = receiptForm.querySelector<HTMLButtonElement>('button')!;
let receiptRequest: AbortController | undefined;
let receiptKey: string | undefined;
const closeoutFeedback = document.querySelector<HTMLParagraphElement>('#closeout-feedback')!;
const loadCloseout = document.querySelector<HTMLButtonElement>('#load-closeout')!;
const moreCloseout = document.querySelector<HTMLButtonElement>('#more-closeout')!;
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
let selectedCloseoutStatus: 'open' | 'draft' | 'closed' | undefined;
let closeoutWrite: AbortController | undefined;
let closeoutPage: AbortController | undefined;
let closeoutDetail: AbortController | undefined;
let closeoutOffset: number | null = null;

function clearCloseout() {
  clearCloseoutAction();
  closeoutPage?.abort();
  closeoutDetail?.abort();
  closeoutGig.replaceChildren(new Option('Select a gig', ''));
  closeoutGig.disabled = true;
  closeoutSummary.textContent = '';
  moreCloseout.hidden = true;
  moreCloseout.disabled = loadCloseout.disabled = false;
  closeoutOffset = null;
}

function resetCloseout() {
  clearCloseout();
  closeoutTools.hidden = true;
  closeoutTools.open = false;
  closeoutStatus.selectedIndex = 0;
}

async function fetchCloseout(path: string, request: AbortController) {
  const response = await fetch(path, {
    headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
  });
  if (!request.signal.aborted && response.status === 401) {
    signOut();
    message.textContent = 'Your session expired. Sign in again.';
  }
  return response;
}

async function loadCloseoutPage(offset: number) {
  if (!offset) clearCloseout();
  closeoutPage?.abort();
  const request = new AbortController();
  closeoutPage = request;
  moreCloseout.disabled = loadCloseout.disabled = true;
  try {
    const query = new URLSearchParams({ status: closeoutStatus.value, offset: String(offset) });
    const result = await readResponse<{
      gigs: { id: string; title: string | null; event_date: string }[];
      next_offset: number | null;
    }>(await fetchCloseout(`/api/v1/closeout?${query}`, request));
    if (request.signal.aborted) return;
    for (const gig of result.gigs) {
      closeoutGig.add(new Option(`${gig.event_date} · ${gig.title || 'Untitled gig'}`, gig.id));
    }
    closeoutOffset = result.next_offset;
    moreCloseout.hidden = closeoutOffset === null;
    closeoutGig.disabled = closeoutGig.options.length === 1;
    if (closeoutGig.disabled) closeoutSummary.textContent = 'No gigs found.';
  } catch (error) {
    if (!request.signal.aborted) closeoutSummary.textContent = error instanceof Error ? error.message : 'Unable to load gigs.';
  } finally {
    if (!request.signal.aborted) moreCloseout.disabled = loadCloseout.disabled = false;
  }
}

closeoutStatus.addEventListener('change', clearCloseout);
loadCloseout.addEventListener('click', () => loadCloseoutPage(0));
moreCloseout.addEventListener('click', () => { if (closeoutOffset !== null) void loadCloseoutPage(closeoutOffset); });
closeoutGig.addEventListener('change', async () => {
  clearCloseoutAction();
  closeoutDetail?.abort();
  closeoutSummary.textContent = '';
  if (!closeoutGig.value) return;
  const request = new AbortController();
  closeoutDetail = request;
  closeoutSummary.textContent = 'Loading closeout totals…';
  try {
    const result = await readResponse<Record<string, string | null>>(
      await fetchCloseout(`/api/v1/closeout/${encodeURIComponent(closeoutGig.value)}`, request));
    if (request.signal.aborted) return;
    const status = result.status;
    closeoutRecords.hidden = closeoutNotesForm.hidden = false;
    originalCloseoutNotes = result.notes;
    closeoutNotes.value = result.notes ?? '';
    if (status === 'open' || status === 'draft' || status === 'closed') {
      selectedCloseoutStatus = status;
      receiptForm.hidden = status === 'closed';
      loadPayees.hidden = status === 'closed';
      closeoutAction.textContent = status === 'closed' ? 'Reopen staging gig' : 'Close staging gig';
      closeoutAction.hidden = false;
    }
    closeoutSummary.textContent = Object.entries({
      Expected: result.expected, Received: result.received, 'Gross payments': result.paid, Outstanding: result.outstanding,
    }).map(([label, value]) => `${label}: ${value === null ? '—' : usd.format(Number(value))}`).join(' · ');
  } catch (error) {
    if (!request.signal.aborted) closeoutSummary.textContent = error instanceof Error ? error.message : 'Unable to load totals.';
  }
});

function clearCloseoutAction() {
  resetReconciliation();
  resetPaymentEditor();
  receiptRequest?.abort();
  receiptKey = undefined;
  receiptForm.reset();
  receiptForm.hidden = true;
  receiptButton.disabled = false;
  receiptFeedback.textContent = '';
  closeoutWrite?.abort();
  selectedCloseoutStatus = undefined;
  closeoutAction.hidden = true;
  closeoutAction.disabled = false;
  closeoutFeedback.textContent = '';
}

closeoutAction.addEventListener('click', async () => {
  const previous = selectedCloseoutStatus;
  if (!previous || !closeoutGig.value) return;
  const status = previous === 'closed' ? 'open' : 'closed';
  const request = new AbortController();
  closeoutWrite = request;
  closeoutAction.disabled = receiptButton.disabled = true;
  closeoutFeedback.textContent = 'Saving staging status…';
  try {
    const response = await fetch(`/api/v1/closeout/${encodeURIComponent(closeoutGig.value)}/status`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ previous, status }), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    await readResponse<{ status: string }>(response);
    if (request.signal.aborted) return;
    clearCloseout();
    closeoutFeedback.textContent = status === 'closed' ? 'Staging gig closed.' : 'Staging gig reopened.';
  } catch (error) {
    if (!request.signal.aborted) closeoutFeedback.textContent = error instanceof Error ? error.message : 'Unable to change status.';
  } finally {
    if (!request.signal.aborted) closeoutAction.disabled = receiptButton.disabled = false;
  }
});

receiptForm.addEventListener('input', () => {
  if (receiptButton.disabled) return;
  receiptKey = undefined;
  receiptFeedback.textContent = '';
});

receiptForm.addEventListener('submit', async event => {
  event.preventDefault();
  const gig = closeoutGig.value;
  if (!gig || receiptButton.disabled) return;
  const request = new AbortController();
  receiptRequest = request;
  receiptKey ??= crypto.randomUUID();
  const body = { ...Object.fromEntries(new FormData(receiptForm)), request_id: receiptKey };
  const fields = Array.from(receiptForm.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select'));
  for (const field of fields) field.disabled = true;
  closeoutAction.disabled = receiptButton.disabled = true;
  receiptFeedback.textContent = 'Saving receipt…';
  try {
    const response = await fetch(`/api/v1/closeout/${encodeURIComponent(gig)}/receipts`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    await readResponse<{ receipt_id: string }>(response);
    if (request.signal.aborted) return;
    closeoutGig.dispatchEvent(new Event('change'));
    receiptFeedback.textContent = 'Receipt recorded.';
  } catch (error) {
    if (!request.signal.aborted) receiptFeedback.textContent = error instanceof Error ? error.message : 'Unable to save the receipt.';
  } finally {
    for (const field of fields) field.disabled = false;
    if (!request.signal.aborted) closeoutAction.disabled = receiptButton.disabled = false;
  }
});

const contractTools = document.querySelector<HTMLDetailsElement>('#contract-tools')!;
const contractGig = document.querySelector<HTMLSelectElement>('#contract-gig')!;
const contractStatus = document.querySelector<HTMLParagraphElement>('#contract-status')!;
const loadContracts = document.querySelector<HTMLButtonElement>('#load-contracts')!;
const moreContracts = document.querySelector<HTMLButtonElement>('#more-contracts')!;
const downloadContract = document.querySelector<HTMLButtonElement>('#download-contract')!;
let contractsRequest: AbortController | undefined;
let contractOffset: number | null = null;

function resetContracts() {
  contractsRequest?.abort();
  contractTools.hidden = true;
  contractTools.open = false;
  contractGig.replaceChildren(new Option('Select a gig', ''));
  contractGig.disabled = downloadContract.disabled = true;
  loadContracts.disabled = moreContracts.disabled = false;
  moreContracts.hidden = true;
  contractStatus.textContent = '';
  contractOffset = null;
}

async function listContractGigs(offset: number) {
  contractsRequest?.abort();
  const request = new AbortController();
  contractsRequest = request;
  loadContracts.disabled = moreContracts.disabled = downloadContract.disabled = true;
  contractStatus.textContent = 'Loading private gigs…';
  try {
    const result = await readResponse<{
      gigs: { gig_id: string; gigs: { title: string | null; event_date: string } | null }[];
      next_offset: number | null;
    }>(await fetchCloseout(`/api/v1/contracts?offset=${offset}`, request));
    if (request.signal.aborted) return;
    if (!offset) contractGig.replaceChildren(new Option('Select a gig', ''));
    for (const row of result.gigs) {
      if (row.gigs) contractGig.add(new Option(`${row.gigs.event_date} · ${row.gigs.title || 'Untitled gig'}`, row.gig_id));
    }
    contractGig.disabled = contractGig.options.length === 1;
    contractOffset = result.next_offset;
    moreContracts.hidden = contractOffset === null;
    contractStatus.textContent = contractGig.disabled ? 'No private gigs found.' : '';
  } catch (error) {
    if (!request.signal.aborted) contractStatus.textContent = error instanceof Error ? error.message : 'Unable to load private gigs.';
  } finally {
    if (!request.signal.aborted) {
      loadContracts.disabled = moreContracts.disabled = false;
      downloadContract.disabled = !contractGig.value;
    }
  }
}

loadContracts.addEventListener('click', () => listContractGigs(0));
moreContracts.addEventListener('click', () => { if (contractOffset !== null) void listContractGigs(contractOffset); });
contractGig.addEventListener('change', () => { downloadContract.disabled = !contractGig.value || loadContracts.disabled; });
downloadContract.addEventListener('click', async () => {
  if (!contractGig.value) return;
  const request = new AbortController();
  contractsRequest = request;
  contractGig.disabled = downloadContract.disabled = loadContracts.disabled = moreContracts.disabled = true;
  contractStatus.textContent = 'Generating unsigned draft…';
  try {
    const response = await fetchCloseout(`/api/v1/contracts/${encodeURIComponent(contractGig.value)}/draft`, request);
    if (request.signal.aborted) return;
    if (!response.ok) await readResponse(response);
    const draft = await response.blob();
    if (request.signal.aborted) return;
    const link = document.createElement('a');
    const url = URL.createObjectURL(draft);
    link.href = url;
    link.download = 'PRS-Contract-Draft.docx';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    contractStatus.textContent = 'Unsigned draft downloaded.';
  } catch (error) {
    if (!request.signal.aborted) contractStatus.textContent = error instanceof Error ? error.message : 'Unable to generate draft.';
  } finally {
    if (!request.signal.aborted) contractGig.disabled = downloadContract.disabled = loadContracts.disabled = moreContracts.disabled = false;
  }
});

type GigReference = { id: string; label: string | null };
type EditableGig = {
  id: string; version: string; venue_id: string | null; agent_id: string | null;
  venues: GigReference[]; agents: GigReference[];
} & Record<string, string | boolean | number | GigReference[] | null>;
const gigEditor = document.querySelector<HTMLFormElement>('#gig-editor')!;
const gigEditStatus = document.querySelector<HTMLParagraphElement>('#gig-edit-status')!;
const calendarSync = document.querySelector<HTMLButtonElement>('#sync-staging-calendar')!;
const deleteGig = document.querySelector<HTMLButtonElement>('#delete-staging-gig')!;
const saveGigEdit = gigEditor.querySelector<HTMLButtonElement>('button[type=submit]')!;
let gigEditRequest: AbortController | undefined;
let editingGig: EditableGig | undefined;

function resetGigEditor() {
  resetStaffingEditor();
  resetPrivateEvent();
  resetDepositEditor();
  resetNotifications();
  gigEditRequest?.abort();
  editingGig = undefined;
  gigEditor.reset();
  gigEditor.hidden = true;
  deleteGig.disabled = calendarSync.disabled = true;
  gigEditStatus.textContent = '';
}

async function openGigEditor(id: string) {
  resetGigEditor();
  const request = new AbortController();
  gigEditRequest = request;
  gigEditor.hidden = false;
  saveGigEdit.disabled = true;
  gigEditStatus.textContent = 'Loading gig…';
  try {
    const result = await readResponse<EditableGig>(
      await fetchCloseout(`/api/v1/gig-editor/${encodeURIComponent(id)}`, request));
    if (request.signal.aborted) return;
    fillGigReference('venue_id', result.venues, result.venue_id);
    fillGigReference('agent_id', result.agents, result.agent_id);
    for (const field of Array.from(gigEditor.elements)) {
      if (field instanceof HTMLInputElement && field.type === 'checkbox') {
        field.checked = result[field.name] === true;
      } else if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement) {
        field.value = String(result[field.name] ?? '');
      }
    }
    editingGig = result;
    staffingEditor.hidden = false;
    privateEventEditor.hidden = result.is_private !== true;
    depositEditor.hidden = false;
    notificationPreviews.hidden = false;
    saveGigEdit.disabled = deleteGig.disabled = calendarSync.disabled = false;
    gigEditStatus.textContent = 'Staging changes do not update calendars or send email.';
    gigEditor.querySelector('input')?.focus();
  } catch (error) {
    if (!request.signal.aborted) gigEditStatus.textContent = error instanceof Error ? error.message : 'Unable to load gig.';
  }
}

function fillGigReference(name: string, choices: GigReference[], selected: string | null) {
  const field = gigEditor.elements.namedItem(name);
  if (!(field instanceof HTMLSelectElement)) return;
  field.replaceChildren(new Option('Unassigned', ''), ...choices.map(choice =>
    new Option(choice.label || 'Unnamed', String(choice.id))));
  if (selected && !choices.some(choice => String(choice.id) === String(selected))) {
    field.add(new Option('Current selection', String(selected)));
  }
}

document.querySelector('#cancel-gig-edit')?.addEventListener('click', resetGigEditor);
gigEditor.addEventListener('submit', async event => {
  event.preventDefault();
  if (!editingGig || saveGigEdit.disabled) return;
  const request = new AbortController();
  gigEditRequest = request;
  const form = new FormData(gigEditor);
  const body = { ...Object.fromEntries(form), version: editingGig.version,
    fee: form.get('fee') || null, venue_id: form.get('venue_id') || null,
    agent_id: form.get('agent_id') || null, is_private: form.has('is_private') };
  saveGigEdit.disabled = deleteGig.disabled = calendarSync.disabled = true;
  gigEditStatus.textContent = 'Saving staging changes…';
  try {
    const response = await fetch(`/api/v1/gig-editor/${encodeURIComponent(editingGig.id)}`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    await readResponse<EditableGig>(response);
    if (!request.signal.aborted) await loadSchedule();
  } catch (error) {
    if (!request.signal.aborted) {
      gigEditStatus.textContent = error instanceof Error ? error.message : 'Unable to save changes.';
      saveGigEdit.disabled = deleteGig.disabled = calendarSync.disabled = false;
    }
  }
});

const rosterEditor = document.querySelector<HTMLFormElement>('#roster-editor')!;
const rosterSpecial = document.querySelector<HTMLInputElement>('#roster-special')!;
const rosterSpecialLabel = document.querySelector<HTMLSpanElement>('#roster-special-label span')!;
const rosterSave = rosterEditor.querySelector<HTMLButtonElement>('button[type=submit]')!;
let newRosterDraft: { request_id: string; fingerprint: string } | undefined;
let editingPerson: RosterPerson | undefined;
let rosterEditRequest: AbortController | undefined;

function resetRosterEditor() {
  rosterEditRequest?.abort();
  editingPerson = undefined;
  newRosterDraft = undefined;
  rosterEditor.reset();
  rosterEditor.hidden = true;
  rosterSave.disabled = false;
}

function openRosterEditor(person?: RosterPerson) {
  resetRosterEditor();
  editingPerson = person;
  rosterEditor.hidden = false;
  const original = { first_name: person?.first_name, last_name: person?.last_name, email: person?.email,
    phone: person?.phone, active: person ? person.active : true };
  for (const [name, value] of Object.entries(original)) {
    const field = rosterEditor.elements.namedItem(name);
    if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) {
      field.value = value == null ? '' : String(value);
    }
  }
  const isMusician = rosterGroup.value === 'musicians';
  rosterSpecialLabel.textContent = isMusician ? 'Instrument' : 'Company';
  rosterSpecial.maxLength = isMusician ? 120 : 240;
  rosterSpecial.value = (isMusician ? person?.instrument : person?.company) ?? '';
  rosterStatus.textContent = '';
  rosterEditor.querySelector('input')?.focus();
}

document.querySelector('#new-roster')?.addEventListener('click', () => openRosterEditor());
document.querySelector('#cancel-roster-edit')?.addEventListener('click', resetRosterEditor);
rosterEditor.addEventListener('submit', async event => {
  event.preventDefault();
  const person = editingPerson;
  if (rosterSave.disabled) return;
  const group = rosterGroup.value;
  const request = new AbortController();
  rosterEditRequest = request;
  const form = new FormData(rosterEditor);
  const active = form.get('active');
  const special = group === 'musicians' ? 'instrument' : 'company';
  const fields = { ...Object.fromEntries(form), active: active === '' ? null : active === 'true',
    [special]: rosterSpecial.value };
  const fingerprint = JSON.stringify(fields);
  if (!person && newRosterDraft?.fingerprint !== fingerprint) {
    newRosterDraft = { request_id: crypto.randomUUID(), fingerprint };
  }
  const body = person ? {
    original: { first_name: person.first_name, last_name: person.last_name, email: person.email,
      phone: person.phone, active: person.active, [special]: person[special] },
    changes: fields,
  } : { request_id: newRosterDraft?.request_id, fields };
  rosterSave.disabled = true;
  rosterStatus.textContent = 'Saving staging roster entry…';
  try {
    const path = `/api/v1/roster/${group}`;
    const response = await fetch(person ? `${path}/${encodeURIComponent(person.id)}` : path, {
      method: person ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    await readResponse<{ id: string }>(response);
    if (!request.signal.aborted) await fetchRoster(0);
  } catch (error) {
    if (!request.signal.aborted) {
      rosterStatus.textContent = error instanceof Error ? error.message : 'Unable to save roster entry.';
      rosterSave.disabled = false;
    }
  }
});

deleteGig.addEventListener('click', async () => {
  const gig = editingGig;
  if (!gig || deleteGig.disabled) return;
  if (!window.confirm('Permanently delete this gig and its related staging records?')) return;
  const request = new AbortController();
  gigEditRequest = request;
  saveGigEdit.disabled = deleteGig.disabled = calendarSync.disabled = true;
  gigEditStatus.textContent = 'Deleting pilot gig…';
  try {
    const response = await fetch(`/api/v1/gig-editor/${encodeURIComponent(gig.id)}/delete`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: gig.version }), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    await readResponse<{ deleted: boolean }>(response);
    if (!request.signal.aborted) await loadSchedule();
  } catch (error) {
    if (!request.signal.aborted) {
      gigEditStatus.textContent = error instanceof Error ? error.message : 'Unable to delete gig.';
      saveGigEdit.disabled = deleteGig.disabled = calendarSync.disabled = false;
    }
  }
});

type StaffingPerson = { id: string; display_name: string | null; active: boolean | null };
type GigStaffing = {
  roles: string[]; assignments: { role: string; musician_id: string | null }[];
  musicians: StaffingPerson[]; sound_techs: StaffingPerson[]; venue_sound: boolean;
};
const staffingEditor = document.querySelector<HTMLDetailsElement>('#staffing-editor')!;
const staffingForm = document.querySelector<HTMLFormElement>('#staffing-form')!;
const staffingRole = document.querySelector<HTMLSelectElement>('#staffing-role')!;
const staffingPerson = document.querySelector<HTMLSelectElement>('#staffing-person')!;
const staffingResult = document.querySelector<HTMLParagraphElement>('#staffing-result')!;
const staffingLoad = document.querySelector<HTMLButtonElement>('#load-gig-staffing')!;
const staffingSave = staffingForm.querySelector<HTMLButtonElement>('button')!;
let staffingRequest: AbortController | undefined;
let gigStaffing: GigStaffing | undefined;

function resetStaffingEditor() {
  staffingRequest?.abort();
  gigStaffing = undefined;
  staffingEditor.hidden = staffingForm.hidden = true;
  staffingEditor.open = false;
  staffingSave.disabled = staffingLoad.disabled = staffingRole.disabled = staffingPerson.disabled = false;
  staffingRole.replaceChildren();
  staffingPerson.replaceChildren();
  staffingResult.textContent = '';
}

function updateStaffingChoices() {
  const data = gigStaffing;
  if (!data) return;
  const role = staffingRole.value;
  const assignments = data.assignments.filter(row => row.role === role);
  const selected = assignments[0]?.musician_id ?? '';
  const sound = role === 'Sound Tech';
  staffingPerson.replaceChildren(new Option('Unassigned', ''));
  for (const person of sound ? data.sound_techs : data.musicians) {
    if (person.id === selected || (person.active !== false && (!sound || !data.venue_sound))) {
      staffingPerson.add(new Option(person.display_name || 'Unnamed', person.id));
    }
  }
  if (selected && !Array.from(staffingPerson.options).some(option => option.value === selected)) {
    staffingPerson.add(new Option('Current assignment', selected));
  }
  staffingPerson.value = selected;
  staffingSave.disabled = assignments.length > 1;
  staffingResult.textContent = assignments.length > 1 ? 'This role has multiple assignments. Use Streamlit to resolve them.'
    : sound && data.venue_sound ? 'The venue provides sound for this gig.' : '';
}

async function loadGigStaffing(selectedRole?: string) {
  if (!editingGig) return;
  staffingRequest?.abort();
  const request = new AbortController();
  staffingRequest = request;
  staffingLoad.disabled = true;
  staffingForm.hidden = true;
  staffingResult.textContent = 'Loading gig staffing…';
  try {
    const data = await readResponse<GigStaffing>(
      await fetchCloseout(`/api/v1/gig-editor/${encodeURIComponent(editingGig.id)}/staffing`, request));
    if (request.signal.aborted) return;
    gigStaffing = data;
    staffingRole.replaceChildren(...data.roles.map(role => new Option(role, role)));
    if (selectedRole && data.roles.includes(selectedRole)) staffingRole.value = selectedRole;
    updateStaffingChoices();
    staffingForm.hidden = false;
  } catch (error) {
    if (!request.signal.aborted) staffingResult.textContent = error instanceof Error ? error.message : 'Unable to load staffing.';
  } finally {
    if (!request.signal.aborted) staffingLoad.disabled = false;
  }
}

staffingLoad.addEventListener('click', () => loadGigStaffing());
staffingRole.addEventListener('change', updateStaffingChoices);
staffingForm.addEventListener('submit', async event => {
  event.preventDefault();
  const gig = editingGig;
  const role = staffingRole.value;
  if (!gig || !gigStaffing || staffingSave.disabled) return;
  const previous = gigStaffing.assignments.find(row => row.role === role)?.musician_id ?? null;
  const person = staffingPerson.value || null;
  const request = new AbortController();
  staffingRequest = request;
  staffingSave.disabled = staffingLoad.disabled = staffingRole.disabled = staffingPerson.disabled = true;
  staffingResult.textContent = 'Saving staging assignment…';
  try {
    const response = await fetch(`/api/v1/gig-editor/${encodeURIComponent(gig.id)}/staffing`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, previous, person }), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    await readResponse(response);
    if (request.signal.aborted) return;
    staffingRole.disabled = staffingPerson.disabled = false;
    await loadGigStaffing(role);
  } catch (error) {
    if (!request.signal.aborted) {
      staffingResult.textContent = error instanceof Error ? error.message : 'Unable to save staffing.';
      staffingSave.disabled = staffingLoad.disabled = staffingRole.disabled = staffingPerson.disabled = false;
    }
  }
});

type Payee = { id: string; display_name: string; kind: string; role: string | null };
const loadPayees = document.querySelector<HTMLButtonElement>('#load-payees')!;
const paymentForm = document.querySelector<HTMLFormElement>('#payment-form')!;
const paymentPayee = document.querySelector<HTMLSelectElement>('#payment-payee')!;
const paymentFeedback = document.querySelector<HTMLParagraphElement>('#payment-feedback')!;
const paymentSave = paymentForm.querySelector<HTMLButtonElement>('button')!;
let paymentRequest: AbortController | undefined;
let paymentDraft: { requestIds: string[]; fingerprint: string } | undefined;
let payees: Payee[] = [];

function resetPaymentEditor() {
  paymentRequest?.abort();
  paymentDraft = undefined;
  payees = [];
  loadPayees.hidden = paymentForm.hidden = true;
  loadPayees.disabled = paymentSave.disabled = false;
  paymentForm.reset();
  paymentPayee.replaceChildren();
  paymentFeedback.textContent = '';
}

loadPayees.addEventListener('click', async () => {
  if (!closeoutGig.value) return;
  paymentRequest?.abort();
  const request = new AbortController();
  paymentRequest = request;
  loadPayees.disabled = paymentSave.disabled = true;
  paymentFeedback.textContent = 'Loading payees…';
  try {
    const result = await readResponse<{ payees: Payee[] }>(
      await fetchCloseout(`/api/v1/closeout/${encodeURIComponent(closeoutGig.value)}/payees`, request));
    if (request.signal.aborted) return;
    payees = result.payees;
    paymentPayee.replaceChildren(...payees.map((payee, index) =>
      new Option([payee.display_name, payee.role ?? payee.kind].join(' · '), String(index))));
    paymentForm.hidden = !payees.length;
    paymentFeedback.textContent = payees.length ? '' : 'No payees are assigned to this gig.';
  } catch (error) {
    if (!request.signal.aborted) paymentFeedback.textContent = error instanceof Error ? error.message : 'Unable to load payees.';
  } finally {
    if (!request.signal.aborted) loadPayees.disabled = paymentSave.disabled = false;
  }
});

paymentForm.addEventListener('submit', async event => {
  event.preventDefault();
  const gig = closeoutGig.value;
  if (!gig || paymentSave.disabled) return;
  const selected = Array.from(paymentPayee.selectedOptions, option => payees[Number(option.value)]).filter(Boolean);
  if (!selected.length || selected.length > 20) {
    paymentFeedback.textContent = 'Select one to twenty payees.';
    return;
  }
  const fields = new FormData(paymentForm);
  const common = { ...Object.fromEntries(fields), allow_additional: fields.has('allow_additional') };
  const drafts = selected.map(payee => ({ ...common, kind: payee.kind, payee_id: payee.id, role: payee.role }));
  const fingerprint = JSON.stringify(drafts);
  if (paymentDraft?.fingerprint !== fingerprint) {
    paymentDraft = { requestIds: drafts.map(() => crypto.randomUUID()), fingerprint };
  }
  const ids = paymentDraft.requestIds;
  const entries = drafts.map((draft, index) => ({ ...draft, request_id: ids[index] }));
  const request = new AbortController();
  paymentRequest = request;
  loadPayees.disabled = paymentSave.disabled = true;
  paymentFeedback.textContent = 'Recording payments…';
  try {
    const response = await fetch(`/api/v1/closeout/${encodeURIComponent(gig)}/payments/bulk`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries }), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const result = await readResponse<{ payment_ids: string[] }>(response);
    if (request.signal.aborted) return;
    closeoutGig.dispatchEvent(new Event('change'));
    const count = result.payment_ids.length;
    paymentFeedback.textContent = `${count} ${count === 1 ? 'payment' : 'payments'} recorded.`;
  } catch (error) {
    if (!request.signal.aborted) paymentFeedback.textContent = error instanceof Error ? error.message : 'Unable to record payment.';
  } finally {
    if (!request.signal.aborted) loadPayees.disabled = paymentSave.disabled = false;
  }
});

type PrivateEvent = { version: string } & Record<string, string | null>;
const privateEventEditor = document.querySelector<HTMLDetailsElement>('#private-event-editor')!;
const privateEventForm = document.querySelector<HTMLFormElement>('#private-event-form')!;
const privateEventLoad = document.querySelector<HTMLButtonElement>('#load-private-event')!;
const privateEventStatus = document.querySelector<HTMLParagraphElement>('#private-event-result')!;
const privateEventSave = privateEventForm.querySelector<HTMLButtonElement>('button')!;
let privateEventRequest: AbortController | undefined;
let privateEventVersion: string | undefined;

function resetPrivateEvent() {
  privateEventRequest?.abort();
  privateEventVersion = undefined;
  privateEventForm.reset();
  privateEventEditor.open = false;
  privateEventEditor.hidden = privateEventForm.hidden = true;
  privateEventSave.disabled = privateEventLoad.disabled = false;
  privateEventStatus.textContent = '';
}

async function requestPrivateEvent(changes?: Record<string, FormDataEntryValue | undefined>) {
  if (!editingGig) return;
  privateEventRequest?.abort();
  const request = new AbortController();
  privateEventRequest = request;
  privateEventSave.disabled = privateEventLoad.disabled = true;
  privateEventStatus.textContent = changes ? 'Saving details…' : 'Loading details…';
  try {
    const response = await fetch(`/api/v1/gig-editor/${encodeURIComponent(editingGig.id)}/private-event`, {
      method: changes ? 'PUT' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: changes ? JSON.stringify(changes) : undefined, signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const data = await readResponse<PrivateEvent>(response);
    if (request.signal.aborted) return;
    privateEventVersion = data.version;
    for (const field of Array.from(privateEventForm.elements)) {
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.value = data[field.name] ?? '';
    }
    privateEventForm.hidden = false;
    privateEventStatus.textContent = changes ? 'Private-event details saved.' : '';
  } catch (error) {
    if (!request.signal.aborted) privateEventStatus.textContent = error instanceof Error ? error.message : 'Unable to load or save details.';
  } finally {
    if (!request.signal.aborted) privateEventSave.disabled = privateEventLoad.disabled = false;
  }
}

privateEventLoad.addEventListener('click', () => requestPrivateEvent());
privateEventForm.addEventListener('submit', event => {
  event.preventDefault();
  if (privateEventVersion && !privateEventSave.disabled) {
    void requestPrivateEvent({ ...Object.fromEntries(new FormData(privateEventForm)), version: privateEventVersion });
  }
});

type GigDeposit = { seq?: number; due_date: string; amount: string | number; is_percentage: boolean };
const depositEditor = document.querySelector<HTMLDetailsElement>('#deposit-editor')!;
const depositLoad = document.querySelector<HTMLButtonElement>('#load-deposits')!;
const depositForm = document.querySelector<HTMLFormElement>('#deposit-form')!;
const depositRows = document.querySelector<HTMLDivElement>('#deposit-rows')!;
const depositAdd = document.querySelector<HTMLButtonElement>('#add-deposit')!;
const depositRemove = document.querySelector<HTMLButtonElement>('#remove-deposit')!;
const depositSave = depositForm.querySelector<HTMLButtonElement>('button[type=submit]')!;
const depositResult = document.querySelector<HTMLParagraphElement>('#deposit-result')!;
let depositRequest: AbortController | undefined;
let depositVersion: string | undefined;

function updateDepositButtons(busy = false) {
  depositLoad.disabled = depositSave.disabled = busy;
  depositAdd.disabled = busy || depositRows.children.length >= 4;
  depositRemove.disabled = busy || depositRows.children.length === 0;
}

function resetDepositEditor() {
  depositRequest?.abort();
  depositVersion = undefined;
  depositRows.replaceChildren();
  depositEditor.hidden = depositForm.hidden = true;
  depositEditor.open = false;
  depositResult.textContent = '';
  updateDepositButtons();
}

function addDepositRow(deposit?: GigDeposit) {
  const row = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = `Deposit ${depositRows.children.length + 1}`;
  row.append(legend);
  const fields = [
    { name: 'due_date', label: 'Due date', type: 'date', value: deposit?.due_date ?? '' },
    { name: 'amount', label: 'Amount', type: 'number', value: String(deposit?.amount ?? '') },
    { name: 'is_percentage', label: 'Percentage of fee', type: 'checkbox', value: '' },
  ];
  for (const field of fields) {
    const label = document.createElement('label');
    label.textContent = field.label;
    const input = document.createElement('input');
    input.name = field.name;
    input.type = field.type;
    input.value = field.value;
    if (field.type === 'checkbox') input.checked = deposit?.is_percentage ?? false;
    else input.required = true;
    if (field.type === 'number') {
      input.min = '0';
      input.step = '0.01';
    }
    label.append(input);
    row.append(label);
  }
  depositRows.append(row);
}

async function requestDepositSchedule(changes?: GigDeposit[]) {
  if (!editingGig) return;
  depositRequest?.abort();
  const request = new AbortController();
  depositRequest = request;
  updateDepositButtons(true);
  depositResult.textContent = changes ? 'Saving deposit schedule…' : 'Loading deposit schedule…';
  try {
    const response = await fetch(`/api/v1/gig-editor/${encodeURIComponent(editingGig.id)}/deposits`, {
      method: changes ? 'PUT' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: changes ? JSON.stringify({ version: depositVersion, deposits: changes }) : undefined,
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const schedule = await readResponse<{ version: string; deposits: GigDeposit[] }>(response);
    if (request.signal.aborted) return;
    depositVersion = schedule.version;
    depositRows.replaceChildren();
    for (const deposit of schedule.deposits) addDepositRow(deposit);
    depositForm.hidden = false;
    depositResult.textContent = changes ? 'Deposit schedule saved.' : '';
  } catch (error) {
    if (!request.signal.aborted) depositResult.textContent = error instanceof Error ? error.message : 'Unable to load or save deposits.';
  } finally {
    if (!request.signal.aborted) updateDepositButtons();
  }
}

depositLoad.addEventListener('click', () => requestDepositSchedule());
depositAdd.addEventListener('click', () => { addDepositRow(); updateDepositButtons(); });
depositRemove.addEventListener('click', () => { depositRows.lastElementChild?.remove(); updateDepositButtons(); });
depositForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!depositVersion || depositSave.disabled) return;
  const changes = Array.from(depositRows.children).map(row => ({
    due_date: row.querySelector<HTMLInputElement>('[name=due_date]')!.value,
    amount: row.querySelector<HTMLInputElement>('[name=amount]')!.value,
    is_percentage: row.querySelector<HTMLInputElement>('[name=is_percentage]')!.checked,
  }));
  void requestDepositSchedule(changes);
});

calendarSync.addEventListener('click', async () => {
  const gig = editingGig;
  if (!gig || calendarSync.disabled) return;
  const request = new AbortController();
  gigEditRequest = request;
  saveGigEdit.disabled = deleteGig.disabled = calendarSync.disabled = true;
  gigEditStatus.textContent = 'Syncing saved gig to the staging calendar…';
  try {
    const response = await fetch(`/api/v1/gig-editor/${encodeURIComponent(gig.id)}/calendar`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const result = await readResponse<{ action: 'created' | 'updated' }>(response);
    if (!request.signal.aborted) gigEditStatus.textContent = `Staging calendar event ${result.action}.`;
  } catch (error) {
    if (!request.signal.aborted) gigEditStatus.textContent = error instanceof Error ? error.message : 'Unable to sync the calendar.';
  } finally {
    if (!request.signal.aborted) saveGigEdit.disabled = deleteGig.disabled = calendarSync.disabled = false;
  }
});

type NotificationPreview = { id: string; kind: string; name: string; email: string | null; subject: string; body: string };
const notificationPreviews = document.querySelector<HTMLDetailsElement>('#notification-previews')!;
const notificationLoad = document.querySelector<HTMLButtonElement>('#load-notification-previews')!;
const notificationTest = document.querySelector<HTMLButtonElement>('#send-notification-test')!;
const notificationRecipient = document.querySelector<HTMLSelectElement>('#notification-recipient')!;
const notificationMessage = document.querySelector<HTMLElement>('#notification-message')!;
const notificationSubject = document.querySelector<HTMLHeadingElement>('#notification-subject')!;
const notificationBody = document.querySelector<HTMLPreElement>('#notification-body')!;
const notificationResult = document.querySelector<HTMLParagraphElement>('#notification-result')!;
let notificationRequest: AbortController | undefined;
let notificationMessages: NotificationPreview[] = [];

function clearNotificationMessages() {
  notificationMessages = [];
  notificationRecipient.replaceChildren();
  notificationRecipient.disabled = true;
  notificationMessage.hidden = true;
  notificationSubject.textContent = notificationBody.textContent = '';
}

function resetNotifications() {
  notificationRequest?.abort();
  clearNotificationMessages();
  notificationPreviews.hidden = true;
  notificationPreviews.open = false;
  notificationLoad.disabled = notificationTest.disabled = false;
  notificationResult.textContent = '';
}

function showNotification() {
  const preview = notificationMessages[notificationRecipient.selectedIndex];
  notificationMessage.hidden = !preview;
  if (!preview) return;
  notificationSubject.textContent = preview.subject;
  notificationBody.textContent = preview.body;
  notificationResult.textContent = preview.email ? `Preview for ${preview.email}.` : 'No valid email address on file.';
}

notificationRecipient.addEventListener('change', showNotification);
notificationLoad.addEventListener('click', async () => {
  if (!editingGig) return;
  notificationRequest?.abort();
  clearNotificationMessages();
  const request = new AbortController();
  notificationRequest = request;
  notificationLoad.disabled = true;
  notificationResult.textContent = 'Loading notification previews…';
  try {
    const result = await readResponse<{ messages: NotificationPreview[] }>(
      await fetchCloseout(`/api/v1/gig-editor/${encodeURIComponent(editingGig.id)}/notifications`, request));
    if (request.signal.aborted) return;
    notificationMessages = result.messages;
    for (const [index, item] of notificationMessages.entries()) {
      notificationRecipient.add(new Option(`${item.kind} · ${item.name}`, String(index)));
    }
    notificationRecipient.disabled = !notificationMessages.length;
    if (notificationMessages.length) showNotification();
    else notificationResult.textContent = 'No recipients are assigned to this gig.';
  } catch (error) {
    if (!request.signal.aborted) notificationResult.textContent = error instanceof Error ? error.message : 'Unable to load previews.';
  } finally {
    if (!request.signal.aborted) notificationLoad.disabled = false;
  }
});

notificationTest.addEventListener('click', async () => {
  const preview = notificationMessages[notificationRecipient.selectedIndex];
  if (!editingGig || !preview || notificationTest.disabled) return;
  const request = new AbortController();
  notificationRequest = request;
  notificationTest.disabled = notificationLoad.disabled = notificationRecipient.disabled = true;
  notificationResult.textContent = 'Sending to the staging mailbox…';
  try {
    const response = await fetch(`/api/v1/gig-editor/${encodeURIComponent(editingGig.id)}/notifications/test`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ preview_id: preview.id }), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const result = await readResponse<{ status: 'sent' | 'already_sent' }>(response);
    if (!request.signal.aborted) notificationResult.textContent = result.status === 'already_sent'
      ? 'This preview was already sent to the staging mailbox.' : 'Preview sent to the staging mailbox.';
  } catch (error) {
    if (!request.signal.aborted) notificationResult.textContent = error instanceof Error ? error.message : 'Unable to send the preview.';
  } finally {
    if (!request.signal.aborted) notificationTest.disabled = notificationLoad.disabled = notificationRecipient.disabled = false;
  }
});

type CloseoutEntry = {
  id: string | number; amount: string | number | null; received_on?: string; paid_on?: string; receipt_type?: string;
  kind?: string; payee_name?: string; role?: string; method?: string; reference?: string; notes?: string;
};
const closeoutRecords = document.querySelector<HTMLDetailsElement>('#closeout-records')!;
const closeoutRecordKind = document.querySelector<HTMLSelectElement>('#closeout-record-kind')!;
const closeoutRecordList = document.querySelector<HTMLUListElement>('#closeout-record-list')!;
const closeoutRecordStatus = document.querySelector<HTMLParagraphElement>('#closeout-record-status')!;
const loadCloseoutRecords = document.querySelector<HTMLButtonElement>('#load-closeout-records')!;
const moreCloseoutRecords = document.querySelector<HTMLButtonElement>('#more-closeout-records')!;
const closeoutNotesForm = document.querySelector<HTMLFormElement>('#closeout-notes-form')!;
const closeoutNotes = closeoutNotesForm.querySelector<HTMLTextAreaElement>('textarea')!;
const closeoutNotesSave = closeoutNotesForm.querySelector<HTMLButtonElement>('button')!;
const closeoutNotesStatus = document.querySelector<HTMLParagraphElement>('#closeout-notes-status')!;
let closeoutRecordsRequest: AbortController | undefined;
let closeoutNotesRequest: AbortController | undefined;
let nextCloseoutRecord: number | null = null;
let originalCloseoutNotes: string | null;

function clearCloseoutRecords() {
  closeoutRecordsRequest?.abort();
  nextCloseoutRecord = null;
  closeoutRecordList.replaceChildren();
  closeoutRecordStatus.textContent = '';
  loadCloseoutRecords.disabled = moreCloseoutRecords.disabled = false;
  moreCloseoutRecords.hidden = true;
}

function resetReconciliation() {
  clearCloseoutRecords();
  closeoutNotesRequest?.abort();
  closeoutNotesForm.reset();
  closeoutNotesStatus.textContent = '';
  closeoutNotesSave.disabled = false;
  closeoutRecords.hidden = closeoutNotesForm.hidden = true;
  closeoutRecords.open = false;
}

async function fetchCloseoutRecords(offset: number) {
  if (!closeoutGig.value) return;
  if (!offset) clearCloseoutRecords();
  closeoutRecordsRequest?.abort();
  const request = new AbortController();
  closeoutRecordsRequest = request;
  loadCloseoutRecords.disabled = moreCloseoutRecords.disabled = true;
  closeoutRecordStatus.textContent = 'Loading records…';
  try {
    const query = new URLSearchParams({ kind: closeoutRecordKind.value, offset: String(offset) });
    const result = await readResponse<{ entries: CloseoutEntry[]; next_offset: number | null }>(
      await fetchCloseout(`/api/v1/closeout/${encodeURIComponent(closeoutGig.value)}/entries?${query}`, request));
    if (request.signal.aborted) return;
    for (const entry of result.entries) {
      const item = document.createElement('li');
      const title = document.createElement('h2');
      title.textContent = [entry.received_on ?? entry.paid_on, entry.payee_name ?? entry.receipt_type ?? entry.kind,
        entry.amount == null ? null : usd.format(Number(entry.amount))].filter(Boolean).join(' · ');
      const details = document.createElement('p');
      details.textContent = [entry.role, entry.method, entry.reference, entry.notes].filter(Boolean).join(' · ');
      item.append(title, details);
      if (selectedCloseoutStatus === 'open' || selectedCloseoutStatus === 'draft') {
        const action = document.createElement('button');
        action.type = 'button';
        action.textContent = 'Delete pilot entry';
        action.setAttribute('aria-label', `Delete pilot entry: ${title.textContent}`);
        action.addEventListener('click', () => deleteCloseoutRecord(entry, action));
        item.append(action);
      }
      closeoutRecordList.append(item);
    }
    nextCloseoutRecord = result.next_offset;
    moreCloseoutRecords.hidden = nextCloseoutRecord === null;
    closeoutRecordStatus.textContent = closeoutRecordList.children.length ? '' : 'No records found.';
  } catch (error) {
    if (!request.signal.aborted) closeoutRecordStatus.textContent = error instanceof Error ? error.message : 'Unable to load records.';
  } finally {
    if (!request.signal.aborted) loadCloseoutRecords.disabled = moreCloseoutRecords.disabled = false;
  }
}

closeoutRecordKind.addEventListener('change', clearCloseoutRecords);
loadCloseoutRecords.addEventListener('click', () => fetchCloseoutRecords(0));
moreCloseoutRecords.addEventListener('click', () => { if (nextCloseoutRecord !== null) void fetchCloseoutRecords(nextCloseoutRecord); });
closeoutNotesForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!closeoutGig.value || closeoutNotesSave.disabled) return;
  const request = new AbortController();
  closeoutNotesRequest = request;
  closeoutNotesSave.disabled = true;
  closeoutNotesStatus.textContent = 'Saving closeout notes…';
  try {
    const response = await fetch(`/api/v1/closeout/${encodeURIComponent(closeoutGig.value)}/notes`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ previous: originalCloseoutNotes, notes: closeoutNotes.value }), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const data = await readResponse<{ notes: string }>(response);
    if (request.signal.aborted) return;
    originalCloseoutNotes = data.notes;
    closeoutNotesStatus.textContent = 'Closeout notes saved.';
  } catch (error) {
    if (!request.signal.aborted) closeoutNotesStatus.textContent = error instanceof Error ? error.message : 'Unable to save notes.';
  } finally {
    if (!request.signal.aborted) closeoutNotesSave.disabled = false;
  }
});

async function deleteCloseoutRecord(entry: CloseoutEntry, button: HTMLButtonElement) {
  const gig = closeoutGig.value;
  const kind = closeoutRecordKind.value;
  if (!gig || button.disabled) return;
  if (!window.confirm(`Permanently delete this staging ${kind === 'receipts' ? 'receipt' : 'payment'}?`)) return;
  closeoutRecordsRequest?.abort();
  const request = new AbortController();
  closeoutRecordsRequest = request;
  button.disabled = loadCloseoutRecords.disabled = moreCloseoutRecords.disabled = true;
  closeoutRecordStatus.textContent = 'Deleting staging entry…';
  try {
    const response = await fetch(`/api/v1/closeout/${encodeURIComponent(gig)}/entries/${kind}/${encodeURIComponent(entry.id)}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    await readResponse(response);
    if (request.signal.aborted) return;
    closeoutGig.dispatchEvent(new Event('change'));
    closeoutFeedback.textContent = 'Staging entry deleted.';
  } catch (error) {
    if (!request.signal.aborted) closeoutRecordStatus.textContent = error instanceof Error ? error.message : 'Unable to delete entry.';
  } finally {
    if (!request.signal.aborted) button.disabled = loadCloseoutRecords.disabled = moreCloseoutRecords.disabled = false;
  }
}

type TaxReviewTotal = { payee_type: string; payee_name: string; net_total: string };
const taxReviewTools = document.querySelector<HTMLDetailsElement>('#tax-review-tools')!;
const taxReviewForm = document.querySelector<HTMLFormElement>('#tax-review-form')!;
const taxReviewYear = taxReviewForm.querySelector<HTMLInputElement>('[name=year]')!;
const taxReviewLoad = taxReviewForm.querySelector<HTMLButtonElement>('button')!;
const taxReviewResults = document.querySelector<HTMLUListElement>('#tax-review-results')!;
const taxReviewExport = document.querySelector<HTMLButtonElement>('#tax-review-export')!;
const taxReviewStatus = document.querySelector<HTMLParagraphElement>('#tax-review-status')!;
let taxReviewRequest: AbortController | undefined;
let taxReviewData: { year: string; totals: TaxReviewTotal[] } | undefined;

function clearTaxReview() {
  resetTrack1099Export();
  taxReviewRequest?.abort();
  taxReviewData = undefined;
  taxReviewResults.replaceChildren();
  taxReviewExport.hidden = true;
  taxReviewLoad.disabled = false;
  taxReviewStatus.textContent = '';
}

function resetTaxReview() {
  clearTaxReview();
  taxReviewTools.hidden = true;
  taxReviewTools.open = false;
  taxReviewYear.value = String(new Date().getFullYear() - 1);
}

taxReviewYear.addEventListener('input', clearTaxReview);
taxReviewForm.addEventListener('submit', async event => {
  event.preventDefault();
  clearTaxReview();
  const request = new AbortController();
  taxReviewRequest = request;
  const year = taxReviewYear.value;
  taxReviewLoad.disabled = true;
  taxReviewStatus.textContent = 'Loading payment totals…';
  try {
    const result = await readResponse<{ totals: TaxReviewTotal[] }>(
      await fetchCloseout(`/api/v1/tax-review/${encodeURIComponent(year)}`, request));
    if (request.signal.aborted) return;
    taxReviewData = { year, totals: result.totals };
    for (const total of result.totals) {
      const item = document.createElement('li');
      item.textContent = [total.payee_name, total.payee_type.replace('_', ' '), usd.format(Number(total.net_total))].join(' · ');
      taxReviewResults.append(item);
    }
    taxReviewExport.hidden = !result.totals.length;
    taxReviewStatus.textContent = result.totals.length ? '' : 'No eligible recorded payments found for this year.';
  } catch (error) {
    if (!request.signal.aborted) taxReviewStatus.textContent = error instanceof Error ? error.message : 'Unable to load totals.';
  } finally {
    if (!request.signal.aborted) taxReviewLoad.disabled = false;
  }
});

taxReviewExport.addEventListener('click', () => {
  if (!taxReviewData) return;
  const quote = (text: string) => {
    const safe = /^[\s]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const csv = ['Payee type,Payee name,Net payment total', ...taxReviewData.totals.map(total =>
    [quote(total.payee_type), quote(total.payee_name), String(Number(total.net_total).toFixed(2))].join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `PRS-1099-Review-${taxReviewData.year}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});

type TaxRecord = { version: string; tin_last4: string | null; w9_received: boolean };
const taxRecordTools = document.querySelector<HTMLDetailsElement>('#tax-record-tools')!;
const taxPayeeType = document.querySelector<HTMLSelectElement>('#tax-payee-type')!;
const taxPayee = document.querySelector<HTMLSelectElement>('#tax-payee')!;
const taxPayeeLoad = document.querySelector<HTMLButtonElement>('#load-tax-payees')!;
const taxRecordForm = document.querySelector<HTMLFormElement>('#tax-record-form')!;
const taxRecordSummary = document.querySelector<HTMLParagraphElement>('#tax-record-summary')!;
const taxRecordStatus = document.querySelector<HTMLParagraphElement>('#tax-record-status')!;
const taxRecordSave = taxRecordForm.querySelector<HTMLButtonElement>('button')!;
let taxRecordRequest: AbortController | undefined;
let taxRecordVersion: string | undefined;

function clearTaxRecord() {
  taxRecordRequest?.abort();
  taxRecordForm.reset();
  taxRecordForm.hidden = true;
  taxRecordVersion = undefined;
  taxRecordSave.disabled = false;
  taxRecordSummary.textContent = taxRecordStatus.textContent = '';
}

function clearTaxPayees() {
  clearTaxRecord();
  taxPayee.replaceChildren(new Option('Select a payee', ''));
  taxPayee.disabled = true;
  taxPayeeLoad.disabled = false;
}

function resetTaxRecords() {
  clearTaxPayees();
  taxRecordTools.hidden = true;
  taxRecordTools.open = false;
  taxPayeeType.selectedIndex = 0;
}

function showTaxRecord(record: TaxRecord) {
  taxRecordVersion = record.version;
  taxRecordForm.reset();
  const w9 = taxRecordForm.elements.namedItem('w9_received') as HTMLInputElement;
  w9.checked = record.w9_received;
  taxRecordSummary.textContent = record.tin_last4
    ? `Tax ID on file ending in ${record.tin_last4}. Leave both tax ID fields blank to update only W-9 status.`
    : 'No tax ID on file.';
  taxRecordForm.hidden = false;
}

taxPayeeType.addEventListener('change', clearTaxPayees);
taxPayeeLoad.addEventListener('click', async () => {
  clearTaxPayees();
  const request = new AbortController();
  taxRecordRequest = request;
  taxPayeeLoad.disabled = true;
  taxRecordStatus.textContent = 'Loading payees…';
  try {
    const result = await readResponse<{ payees: GigReference[] }>(
      await fetchCloseout(`/api/v1/tax-records/${taxPayeeType.value}`, request));
    if (request.signal.aborted) return;
    for (const item of result.payees) taxPayee.add(new Option(item.label || 'Unnamed payee', item.id));
    taxPayee.disabled = !result.payees.length;
    taxRecordStatus.textContent = result.payees.length ? '' : 'No payees found.';
  } catch (error) {
    if (!request.signal.aborted) taxRecordStatus.textContent = error instanceof Error ? error.message : 'Unable to load payees.';
  } finally {
    if (!request.signal.aborted) taxPayeeLoad.disabled = false;
  }
});

async function requestTaxRecord(changes?: Record<string, FormDataEntryValue | boolean>) {
  if (!taxPayee.value) return;
  taxRecordRequest?.abort();
  const request = new AbortController();
  taxRecordRequest = request;
  taxRecordSave.disabled = true;
  taxRecordStatus.textContent = changes ? 'Saving tax record…' : 'Loading tax record…';
  try {
    const response = await fetch(`/api/v1/tax-records/${taxPayeeType.value}/${encodeURIComponent(taxPayee.value)}`, {
      method: changes ? 'PUT' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: changes ? JSON.stringify(changes) : undefined, signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    const record = await readResponse<TaxRecord>(response);
    if (request.signal.aborted) return;
    showTaxRecord(record);
    taxRecordStatus.textContent = changes ? 'Tax record saved.' : '';
  } catch (error) {
    if (!request.signal.aborted) taxRecordStatus.textContent = error instanceof Error ? error.message : 'Unable to load or save the tax record.';
  } finally {
    if (!request.signal.aborted) taxRecordSave.disabled = false;
  }
}

taxPayee.addEventListener('change', () => { clearTaxRecord(); void requestTaxRecord(); });
taxRecordForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!taxRecordVersion || taxRecordSave.disabled) return;
  const form = new FormData(taxRecordForm);
  for (const input of taxRecordForm.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = '';
  void requestTaxRecord({ ...Object.fromEntries(form), version: taxRecordVersion, w9_received: form.has('w9_received') });
});

type TaxBulkApproval = {
  proof: string; versions: string[];
  rows: { row: number; payee_type: string; payee_id: string; tin_last4: string; w9_received: boolean }[];
};
const taxBulkTools = document.querySelector<HTMLDetailsElement>('#tax-bulk-tools')!;
const taxBulkFile = document.querySelector<HTMLInputElement>('#tax-bulk-file')!;
const taxBulkPreview = document.querySelector<HTMLButtonElement>('#tax-bulk-preview')!;
const taxBulkSave = document.querySelector<HTMLButtonElement>('#tax-bulk-save')!;
const taxBulkResults = document.querySelector<HTMLUListElement>('#tax-bulk-results')!;
const taxBulkStatus = document.querySelector<HTMLParagraphElement>('#tax-bulk-status')!;
let taxBulkRequest: AbortController | undefined;
let taxBulkApproval: TaxBulkApproval | undefined;

function clearTaxBulkPreview() {
  taxBulkRequest?.abort();
  taxBulkApproval = undefined;
  taxBulkSave.hidden = true;
  taxBulkPreview.disabled = taxBulkSave.disabled = false;
  taxBulkResults.replaceChildren();
  taxBulkStatus.textContent = '';
}

function resetTaxBulk() {
  clearTaxBulkPreview();
  taxBulkFile.value = '';
  taxBulkTools.open = false;
  taxBulkTools.hidden = true;
}

async function uploadTaxBulk(save: boolean) {
  const file = taxBulkFile.files?.[0];
  if (!file || file.size > 100000) {
    taxBulkStatus.textContent = 'Select a CSV file of up to 100 KB.';
    return;
  }
  const approval = taxBulkApproval;
  if (save && !approval) return;
  if (!save) clearTaxBulkPreview();
  taxBulkRequest?.abort();
  const request = new AbortController();
  taxBulkRequest = request;
  taxBulkPreview.disabled = taxBulkSave.disabled = true;
  taxBulkStatus.textContent = save ? 'Saving tax records…' : 'Validating CSV…';
  try {
    const csv = await file.text();
    if (request.signal.aborted) return;
    const response = await fetch(`/api/v1/tax-bulk/${save ? 'save' : 'preview'}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(save && approval ? { csv, proof: approval.proof, versions: approval.versions } : { csv }),
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    if (save) {
      const result = await readResponse<{ saved: number }>(response);
      if (request.signal.aborted) return;
      clearTaxBulkPreview();
      taxBulkFile.value = '';
      taxBulkStatus.textContent = `${result.saved} staging tax records saved.`;
    } else {
      const result = await readResponse<TaxBulkApproval>(response);
      if (request.signal.aborted) return;
      taxBulkApproval = result;
      for (const row of result.rows) {
        const item = document.createElement('li');
        item.textContent = `Row ${row.row} · ${row.payee_type} · ${row.payee_id} · Tax ID ending ${row.tin_last4} · W-9 ${row.w9_received ? 'received' : 'missing'}`;
        taxBulkResults.append(item);
      }
      taxBulkSave.hidden = false;
      taxBulkStatus.textContent = `${result.rows.length} rows validated. Review before saving.`;
    }
  } catch (error) {
    if (!request.signal.aborted) taxBulkStatus.textContent = error instanceof Error ? error.message : 'Unable to process the upload.';
  } finally {
    if (!request.signal.aborted) taxBulkPreview.disabled = taxBulkSave.disabled = false;
  }
}

taxBulkFile.addEventListener('change', clearTaxBulkPreview);
taxBulkPreview.addEventListener('click', () => uploadTaxBulk(false));
taxBulkSave.addEventListener('click', () => uploadTaxBulk(true));

const track1099Form = document.querySelector<HTMLFormElement>('#track1099-form')!;
const track1099Status = document.querySelector<HTMLParagraphElement>('#track1099-status')!;
const track1099Download = track1099Form.querySelector<HTMLButtonElement>('button')!;
let track1099Request: AbortController | undefined;

function resetTrack1099Export() {
  track1099Request?.abort();
  track1099Form.reset();
  track1099Download.disabled = false;
  track1099Status.textContent = '';
}

track1099Form.addEventListener('submit', async event => {
  event.preventDefault();
  if (track1099Download.disabled || !taxReviewYear.reportValidity()) return;
  const fields = new FormData(track1099Form);
  if (!fields.has('confirm_full_tin')) return;
  const request = new AbortController();
  track1099Request = request;
  const year = taxReviewYear.value;
  const confirmation = track1099Form.elements.namedItem('confirm_full_tin') as HTMLInputElement;
  confirmation.checked = false;
  track1099Download.disabled = true;
  track1099Status.textContent = 'Building export…';
  try {
    const response = await fetch(`/api/v1/tax-review/${encodeURIComponent(year)}/track1099`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ minimum: fields.get('minimum') || '0',
        active_only: fields.has('active_only'), confirm_full_tin: true }), signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      signOut();
      message.textContent = 'Your session expired. Sign in again.';
      return;
    }
    if (!response.ok) await readResponse(response);
    const file = await response.blob();
    if (request.signal.aborted) return;
    const link = document.createElement('a');
    const url = URL.createObjectURL(file);
    link.href = url;
    link.download = `PRS-Staging-Track1099-${year}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    track1099Status.textContent = 'Staging export downloaded.';
  } catch (error) {
    if (!request.signal.aborted) track1099Status.textContent = error instanceof Error ? error.message : 'Unable to generate export.';
  } finally {
    if (!request.signal.aborted) track1099Download.disabled = false;
  }
});
