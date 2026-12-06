"""Deliver saved notification previews to the configured staging mailbox."""
import os
import smtplib
import ssl
from email.message import EmailMessage

from fastapi import HTTPException

from browser_pilot.notification_preview import _EMAIL


def staging_mail_settings():
    host = os.getenv("PRS_BROWSER_STAGING_SMTP_HOST", "").strip()
    sender = os.getenv("PRS_BROWSER_STAGING_SMTP_SENDER", "").strip()
    destination = os.getenv("PRS_BROWSER_STAGING_SMTP_DESTINATION", "").strip()
    user = os.getenv("PRS_BROWSER_STAGING_SMTP_USER", "").strip()
    password = os.getenv("PRS_BROWSER_STAGING_SMTP_PASSWORD", "")
    if (os.getenv("PRS_BROWSER_STAGING_SMTP_ENABLED") != "1" or not host
            or not _EMAIL.fullmatch(sender) or not _EMAIL.fullmatch(destination) or not user or not password):
        raise HTTPException(503, "Staging email delivery is disabled or awaiting configuration.")
    return host, sender, destination, user, password


def deliver_test_notification(settings, preview):
    host, sender, destination, user, password = settings
    message = EmailMessage()
    message["From"] = sender
    message["To"] = destination
    message["Subject"] = "[PRS STAGING] " + " ".join(preview["subject"].splitlines())
    message.set_content(preview["body"])
    with smtplib.SMTP_SSL(host, 465, timeout=10, context=ssl.create_default_context()) as smtp:
        smtp.login(user, password)
        smtp.send_message(message, from_addr=sender, to_addrs=[destination])
