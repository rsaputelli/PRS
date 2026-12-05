"""Google Calendar adapter for the browser pilot."""
from hashlib import sha256

from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

from lib.calendar_utils import _compose_event_body


def calendar_service(credential_path):
    credentials = service_account.Credentials.from_service_account_file(
        credential_path, scopes=["https://www.googleapis.com/auth/calendar.events"]
    )
    return build("calendar", "v3", credentials=credentials, cache_discovery=False)


def sync_gig_event(service, calendar_id, gig, gig_id):
    events = service.events()
    event_id = sha256(f"prs-browser-staging:{gig_id}".encode()).hexdigest()
    body = _compose_event_body(gig, "PRS staging", gig_id)
    body["visibility"] = "private"
    common = {"calendarId": calendar_id, "sendUpdates": "none"}

    try:
        current = events.get(calendarId=calendar_id, eventId=event_id).execute()
    except HttpError as exc:
        if exc.resp.status != 404:
            raise
        try:
            events.insert(**common, body={**body, "id": event_id}).execute()
            return "created"
        except HttpError as insert_error:
            if insert_error.resp.status != 409:
                raise
        current = events.get(calendarId=calendar_id, eventId=event_id).execute()

    if current.get("extendedProperties", {}).get("private", {}).get("gig_id") != gig_id:
        raise ValueError("Calendar event identity does not match the gig.")
    events.patch(**common, eventId=event_id, body=body).execute()
    return "updated"
