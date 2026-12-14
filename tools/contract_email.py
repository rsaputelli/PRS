# tools/contract_email.py
from __future__ import annotations
import hashlib
from pathlib import Path
from typing import Any, Dict

from lib import email_utils as mail_transport
from lib.email_utils import gmail_send

CONTRACT_DELIVERY_VERSION = "2026-12-14.2"


def delivery_is_ready():
    return getattr(mail_transport, "EMAIL_TRANSPORT_VERSION", None) == "fresh-client-v1"
from supabase import create_client, Client

# ----------------------------------------------------
# Secrets and Supabase wiring (mirrors send_player_confirms)
# ----------------------------------------------------
import os

def _get_secret(name: str, default=None):
    try:
        import streamlit as st
        if hasattr(st, "secrets") and name in st.secrets:
            return st.secrets[name]
    except Exception:
        pass
    return os.environ.get(name, default)

SUPABASE_URL = _get_secret("SUPABASE_URL")
SUPABASE_KEY = (
    _get_secret("SUPABASE_SERVICE_ROLE")
    or _get_secret("SUPABASE_SERVICE_KEY")
    or _get_secret("supabase_service_key")
    or _get_secret("SUPABASE_KEY")
    or _get_secret("SUPABASE_ANON_KEY")
)

def _sb_admin() -> Client:
    return create_client(SUPABASE_URL, SUPABASE_KEY)

def _delivery_state(client, action, delivery, message_id=None):
    response = client.rpc("contract_delivery_state", {
        "p_action": action, **delivery, "p_message_id": message_id,
    }).execute()
    result = response.data
    expected = "sent" if action == "accepted" else ("pending" if action == "claim" else action)
    if not isinstance(result, dict) or result.get("status") != expected:
        raise RuntimeError("Contract delivery state was not verified")
    return result


def _definitely_rejected(error):
    # Gmail HTTP rejections are different from timeouts/5xx with unknown outcomes.
    status = getattr(getattr(error, "resp", None), "status", None)
    return isinstance(status, int) and 400 <= status < 500 and status != 408


# ----------------------------------------------------
# Public API: send_contract_email(...)
# ----------------------------------------------------
def send_contract_email(*, recipient_email: str, ctx: Dict[str, Any], docx_path: Path):
    """
    Sends the finalized contract DOCX to the organizer using gmail_send,
    and atomically records Gmail acceptance and private contract sent metadata.
    """

    if not delivery_is_ready():
        raise RuntimeError("Contract email code is out of date. Reboot the Streamlit app before sending.")
    docx_path = Path(docx_path)
    gig_id = ctx.get("gig_id")
    if not gig_id or not recipient_email or "@" not in recipient_email:
        raise ValueError("A gig ID and organizer email are required")
    event_type = ctx.get("private_event_type") or ctx.get("gig_title") or "Your Event"
    event_date = ctx.get("event_date_long") or ctx.get("computed_event_date_formatted") or ""
    organizer_name = ctx.get("private_client_name") or ctx.get("private_organizer") or "there"

    subject = f"Philly Rock and Soul Contract – {event_type}"

    body_html = f"""
    <p>Dear {organizer_name},</p>

    <p>Thank you for choosing Philly Rock and Soul as the entertainment for your:</p>

    <ul>
        <li><b>Event:</b> {event_type}</li>
        <li><b>Date:</b> {event_date}</li>
    </ul>

    <p>Please review the attached contract, and let me know if anything needs to be adjusted.
    When ready, simply sign and return the contract.</p>

    <p>We're looking forward to making this an event you and your guests will remember for a long time!</p>
    <p>Ray</p>

    <p>Ray Saputelli<br/>
    Philly Rock and Soul<br/>
    484-639-9511<br/>
    <a href="https://www.phillyrockandsoul.com">www.phillyrockandsoul.com</a><br/>
    <a href="https://www.facebook.com/phillyrockandsoul">facebook.com/phillyrockandsoul</a>
    </p>
    <p>
    <img src="https://ghcaopwbuhyslvtqlgsw.supabase.co/storage/v1/object/public/prs-assets/prs_logo.png" 
         alt="Philly Rock and Soul" 
         style="width:180px; margin-top:10px;" />
    </p>

    """
    doc_bytes = docx_path.read_bytes()
    if not doc_bytes:
        raise ValueError("Contract document is empty")
    filename = f"PRS_Contract_{gig_id}.docx"
    delivery = {
        "p_gig_id": str(gig_id), "p_recipient": recipient_email.strip(),
        "p_version": int(ctx["private_contract_version"]),
        "p_sha256": hashlib.sha256(doc_bytes).hexdigest(), "p_filename": filename,
    }
    client = _sb_admin()
    # Committed before Gmail is called: a lost response/crash blocks a blind resend.
    _delivery_state(client, "claim", delivery)
    try:
        receipt = gmail_send(
            subject=subject, to_email=recipient_email, html_body=body_html,
            cc=["ray@lutinemanagement.com"],
            attachments=[{"filename": filename, "content": doc_bytes,
                          "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}],
            retry_errors=False,
        )
    except Exception as error:
        state = "failed" if _definitely_rejected(error) else "uncertain"
        try:
            _delivery_state(client, state, delivery)
        except Exception:
            # The durable pending claim still prevents resending if persistence fails.
            pass
        if state == "failed":
            raise RuntimeError("Gmail rejected the contract; it was not marked sent. "
                               "Resolve the rejection before trying again.") from error
        raise RuntimeError("Contract submission is uncertain. Do not resend; "
                           "check Sent Mail and reconcile the pending delivery record.") from error

    message_id = receipt.get("id") if isinstance(receipt, dict) else None
    if not isinstance(message_id, str) or not message_id.strip():
        try:
            _delivery_state(client, "uncertain", delivery)
        except Exception:
            pass
        raise RuntimeError("Gmail returned no message ID. Do not resend; check Sent Mail "
                           "and reconcile the pending delivery record.")
    try:
        _delivery_state(client, "accepted", delivery, message_id)
    except Exception as error:
        raise RuntimeError(
            f"Gmail accepted the contract (message ID: {message_id}), but saving the "
            "delivery result was not verified. Do not resend; reconcile this receipt "
            "with the pending delivery record and contract metadata."
        ) from error
    return receipt
