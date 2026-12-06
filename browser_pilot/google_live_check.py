"""Run one fictional PRS Calendar and Gmail smoke test using local OAuth credentials."""
import argparse
from datetime import date, timedelta
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

from googleapiclient.errors import HttpError

from browser_pilot.calendar_sync import calendar_service, sync_gig_event
from browser_pilot.notification_preview import _EMAIL
from browser_pilot.test_delivery import TestMailSettings, deliver_test_notification
from browser_pilot.google_oauth import PRS_GOOGLE_ACCOUNT


def run_check(credentials, calendar_id, recipient):
    gig_id = str(uuid4())
    event_id = sha256(f"prs-browser-staging:{gig_id}".encode()).hexdigest()
    gig = {
        "title": "Fictional booking",
        "event_date": (date.today() + timedelta(days=30)).isoformat(),
        "start_time": "18:00",
        "end_time": "18:15",
    }
    service = calendar_service(credentials, oauth=True)
    events = service.events()
    event_key = {"calendarId": calendar_id, "eventId": event_id}
    try:
        if sync_gig_event(service, calendar_id, gig, gig_id) != "created":
            raise RuntimeError("Calendar create check failed.")
        changed = {**gig, "title": "Fictional booking (sync verified)"}
        if sync_gig_event(service, calendar_id, changed, gig_id) != "updated":
            raise RuntimeError("Calendar update check failed.")
        saved = events.get(**event_key).execute()
        if saved.get("summary") != "TEST — PRS Booking Pilot — " + changed["title"]:
            raise RuntimeError("Calendar read-back did not match.")
        print("Calendar test passed: the second sync updated the same event.", flush=True)
        settings = TestMailSettings(PRS_GOOGLE_ACCOUNT, recipient, oauth_path=credentials)
        try:
            deliver_test_notification(settings, {
                "subject": "PRS booking pilot player test",
                "body": "This is the single PRS pilot test email for a fictional gig. No booking is being made.",
            })
        except Exception as exc:
            raise RuntimeError("Gmail delivery could not be verified. Check the inbox before retrying.") from exc
        print("Gmail accepted one test message for the configured recipient.", flush=True)
    finally:
        try:
            current = events.get(**event_key).execute()
            if current.get("extendedProperties", {}).get("private", {}).get("gig_id") != gig_id:
                raise RuntimeError("Calendar cleanup stopped because the event identity did not match.")
            events.delete(**event_key, sendUpdates="none").execute()
        except HttpError as exc:
            if exc.resp.status not in (404, 410):
                raise RuntimeError("Calendar cleanup could not be verified. Check for the labeled test event.") from exc
        try:
            remaining = events.get(**event_key).execute()
        except HttpError as exc:
            if exc.resp.status not in (404, 410):
                raise RuntimeError("Calendar cleanup could not be verified.") from exc
        else:
            if remaining.get("status") != "cancelled":
                raise RuntimeError("Calendar cleanup could not be verified. Check for the labeled test event.")
        print("Calendar cleanup verified.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--credentials", required=True, type=Path)
    parser.add_argument("--calendar-id", required=True)
    parser.add_argument("--send-to", required=True)
    args = parser.parse_args()
    if not args.credentials.is_file():
        parser.error("The authorized credentials file was not found.")
    if not args.calendar_id.endswith("@group.calendar.google.com") or not _EMAIL.fullmatch(args.send_to):
        parser.error("Use the shared calendar ID and one test recipient address.")
    try:
        run_check(str(args.credentials), args.calendar_id, args.send_to)
    except RuntimeError as exc:
        raise SystemExit(str(exc)) from None
    except HttpError as exc:
        raise SystemExit(f"Google rejected the test request (HTTP {exc.resp.status}).") from None


if __name__ == "__main__":
    main()
