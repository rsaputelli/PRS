"""Deliver saved notification previews to the configured staging mailbox."""
from base64 import urlsafe_b64encode
from dataclasses import dataclass
import os
import smtplib
import ssl
from email.message import EmailMessage

from fastapi import HTTPException

from browser_pilot.notification_preview import _EMAIL


@dataclass(frozen=True, repr=False)
class TestMailSettings:
    sender: str
    destination: str
    host: str = ""
    user: str = ""
    password: str = ""
    oauth_path: str = ""


def staging_mail_settings():
    if os.getenv("PRS_BROWSER_STAGING_GMAIL_ENABLED") == "1":
        from browser_pilot.google_oauth import PRS_GOOGLE_ACCOUNT

        destination = os.getenv("PRS_BROWSER_STAGING_GMAIL_DESTINATION", "").strip()
        oauth_path = os.getenv("PRS_BROWSER_GOOGLE_OAUTH_CREDENTIALS", "").strip()
        if not _EMAIL.fullmatch(destination) or not oauth_path:
            raise HTTPException(503, "Staging Gmail delivery is awaiting configuration.")
        return TestMailSettings(PRS_GOOGLE_ACCOUNT, destination, oauth_path=oauth_path)
    host = os.getenv("PRS_BROWSER_STAGING_SMTP_HOST", "").strip()
    sender = os.getenv("PRS_BROWSER_STAGING_SMTP_SENDER", "").strip()
    destination = os.getenv("PRS_BROWSER_STAGING_SMTP_DESTINATION", "").strip()
    user = os.getenv("PRS_BROWSER_STAGING_SMTP_USER", "").strip()
    password = os.getenv("PRS_BROWSER_STAGING_SMTP_PASSWORD", "")
    if (os.getenv("PRS_BROWSER_STAGING_SMTP_ENABLED") != "1" or not host
            or not _EMAIL.fullmatch(sender) or not _EMAIL.fullmatch(destination) or not user or not password):
        raise HTTPException(503, "Staging email delivery is disabled or awaiting configuration.")
    return TestMailSettings(sender, destination, host=host, user=user, password=password)


def deliver_test_notification(settings, preview):
    message = EmailMessage()
    message["From"] = settings.sender
    message["To"] = settings.destination
    message["Subject"] = "[PRS STAGING] " + " ".join(preview["subject"].splitlines())
    message.set_content(preview["body"])
    if settings.oauth_path:
        from browser_pilot.google_oauth import GMAIL_SCOPE, google_service

        raw = urlsafe_b64encode(message.as_bytes()).decode("ascii")
        service = google_service("gmail", "v1", settings.oauth_path, GMAIL_SCOPE)
        service.users().messages().send(userId="me", body={"raw": raw}).execute()
        return
    with smtplib.SMTP_SSL(settings.host, 465, timeout=10, context=ssl.create_default_context()) as smtp:
        smtp.login(settings.user, settings.password)
        smtp.send_message(message, from_addr=settings.sender, to_addrs=[settings.destination])
