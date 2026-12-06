"""Read-only browser adapter for the PRS schedule."""
import hmac
import os
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from hashlib import sha256
from pathlib import Path
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StrictBool

app = FastAPI(title="PRS Schedule", docs_url=None, redoc_url=None, openapi_url=None)
BAND_TIME_ZONE = ZoneInfo("America/New_York")
GIG_FIELDS = "id,title,event_date,start_time,end_time,venue_id,contract_status"


STAFFING_ROLES = (
    "Male Vocals", "Female Vocals", "Keyboard", "Drums", "Guitar", "Bass",
    "Trumpet", "Saxophone", "Trombone",
)


def staffing_gaps(gig):
    assigned = {row["role"] for row in gig["gig_musicians"] if row.get("musician_id")}
    gaps = [role for role in STAFFING_ROLES if role not in assigned]
    if not any(str(gig.get(field) or "").strip() for field in (
        "sound_tech_id", "sound_by_venue_name", "sound_by_venue_phone",
    )):
        gaps.append("Sound coverage")
    gaps.extend(label for field, label in (
        ("venue_id", "Venue"), ("start_time", "Start time"), ("end_time", "End time"),
    ) if not gig.get(field))
    return gaps


class BookingInput(BaseModel):
    title: str = Field(default="", max_length=200)
    event_date: date
    start_time: time
    end_time: time
    contract_status: Literal["Pending", "Hold", "Confirmed"] = "Hold"
    is_private: bool = False
    notify_players: bool = False


class DraftInput(BaseModel):
    id: UUID
    booking: BookingInput


class VenueFields(BaseModel):
    name: str = Field(min_length=1, max_length=240)
    address_line1: str = Field(default="", max_length=240)
    address_line2: str = Field(default="", max_length=240)
    city: str = Field(default="", max_length=120)
    state: str = Field(default="", max_length=120)
    postal_code: str = Field(default="", max_length=40)
    country: str = Field(default="", max_length=120)
    contact_name: str = Field(default="", max_length=240)
    contact_phone: str = Field(default="", max_length=80)
    contact_email: str = Field(default="", max_length=320)
    notes: str = Field(default="", max_length=5000)


class VenueUpdate(VenueFields):
    updated_at: datetime | None


VENUE_FIELDS = "id," + ",".join(VenueUpdate.model_fields)


class Credentials(BaseModel):
    email: str = Field(min_length=1, max_length=320)
    password: str = Field(min_length=1, max_length=1024)


@app.middleware("http")
async def prevent_api_caching(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, error: RequestValidationError):
    return JSONResponse({"detail": "Check the information provided and try again."}, status_code=422)


def supabase():
    url = os.getenv("SUPABASE_URL", "").rstrip("/")
    key = os.getenv("SUPABASE_ANON_KEY", "")
    if not url.startswith("https://") or not key:
        raise HTTPException(503, "Schedule service is awaiting configuration.")
    return httpx.Client(base_url=url, headers={"apikey": key}, timeout=10)


def upstream(client, method, path, **kwargs):
    try:
        result = client.request(method, path, **kwargs)
        if result.status_code in (400, 401, 403) and path.startswith("/auth/"):
            raise HTTPException(401, "Sign-in failed or your session expired.")
        result.raise_for_status()
        return result.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, "The booking service could not complete the request.") from exc


def rows(client, table, token, **params):
    return upstream(client, "GET", f"/rest/v1/{table}",
                    headers={"Authorization": token}, params=params)


@app.post("/api/v1/session")
def sign_in(credentials: Credentials):
    with supabase() as client:
        result = upstream(client, "POST", "/auth/v1/token", params={"grant_type": "password"},
                          json=credentials.model_dump())
    return {"access_token": result["access_token"]}


def calendar_times(gig):
    if not gig.get("start_time") or not gig.get("end_time"):
        return None
    try:
        day = date.fromisoformat(gig["event_date"])
        start = datetime.combine(day, time.fromisoformat(gig["start_time"]), BAND_TIME_ZONE)
        end = datetime.combine(day, time.fromisoformat(gig["end_time"]), BAND_TIME_ZONE)
    except (TypeError, ValueError):
        return None
    if end < start:
        end += timedelta(days=1)
    if end == start:
        return None
    return {"start": start.astimezone(UTC).isoformat(), "end": end.astimezone(UTC).isoformat()}


def require_admin(client, authorization, actor):
    profiles = rows(client, "profiles", authorization, select="role", id=actor)
    if not any(profile["role"] == "admin" for profile in profiles):
        raise HTTPException(403, "This action is available to administrators only.")


def validate_booking(booking: BookingInput):
    if any(value.tzinfo is not None for value in (booking.start_time, booking.end_time)):
        raise HTTPException(422, "Enter local Eastern start and end times.")
    if calendar_times(booking.model_dump(mode="json")) is None:
        raise HTTPException(422, "Start and end times must be different.")


@app.post("/api/v1/bookings/preview")
def preview_booking(booking: BookingInput, authorization: str | None = Header(default=None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in to preview the booking.")
    with supabase() as client:
        user = upstream(client, "GET", "/auth/v1/user", headers={"Authorization": authorization})
        require_admin(client, authorization, f"eq.{user['id']}")

    validate_booking(booking)
    return {
        "title": booking.title.strip() or "Untitled gig",
        "date": booking.event_date,
        "start_time": booking.start_time,
        "end_time": booking.end_time,
        "contract_status": booking.contract_status,
        "is_private": booking.is_private,
        "notify_players": booking.notify_players,
        "ends_next_day": booking.end_time < booking.start_time,
    }


def authorize_draft_access(client, authorization):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in to access booking drafts.")
    user = upstream(client, "GET", "/auth/v1/user", headers={"Authorization": authorization})
    require_admin(client, authorization, f"eq.{user['id']}")
    if os.getenv("PRS_BROWSER_DRAFTS_ENABLED") != "1":
        raise HTTPException(503, "Booking drafts are disabled in this environment.")
    return user["id"]


@app.get("/api/v1/bookings/drafts")
def list_booking_drafts(authorization: str | None = Header(default=None)):
    with supabase() as client:
        actor = authorize_draft_access(client, authorization)
        drafts = rows(client, "prs_browser_booking_drafts", authorization, select="id,booking,created_at",
                      owner_id=f"eq.{actor}", order="created_at.desc,id", limit=50)
    return {"drafts": drafts}


@app.post("/api/v1/bookings/drafts")
def save_booking_draft(draft: DraftInput, authorization: str | None = Header(default=None)):
    with supabase() as client:
        actor = authorize_draft_access(client, authorization)
        validate_booking(draft.booking)
        booking = draft.booking.model_dump(mode="json")
        identifier = str(draft.id)
        upstream(client, "POST", "/rest/v1/prs_browser_booking_drafts", params={"on_conflict": "id"},
                 headers={"Authorization": authorization, "Prefer": "resolution=ignore-duplicates,return=representation"},
                 json={"id": identifier, "owner_id": actor, "booking": booking})
        saved = rows(client, "prs_browser_booking_drafts", authorization, select="id,booking,created_at",
                     owner_id=f"eq.{actor}", id=f"eq.{identifier}")
        if not saved or saved[0]["booking"] != booking:
            raise HTTPException(409, "The draft ID belongs to a different submission.")
    return saved[0]


@app.post("/api/v1/bookings/drafts/{draft_id}/submit")
def submit_booking_draft(draft_id: UUID, authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_draft_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_SUBMISSION_ENABLED") != "1":
            raise HTTPException(503, "Booking submission is disabled in this environment.")
        gig_id = upstream(client, "POST", "/rest/v1/rpc/prs_submit_browser_booking",
                          headers={"Authorization": authorization}, json={"p_draft_id": str(draft_id)})
    if gig_id is None:
        raise HTTPException(404, "Booking draft not found.")
    return {"gig_id": gig_id}


def authorize_directory_access(client, authorization):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in to manage directories.")
    user = upstream(client, "GET", "/auth/v1/user", headers={"Authorization": authorization})
    require_admin(client, authorization, f"eq.{user['id']}")
    return user["id"]


class RosterFields(BaseModel):
    first_name: str | None = Field(default=None, max_length=120)
    last_name: str | None = Field(default=None, max_length=120)
    email: str | None = Field(default=None, max_length=320)
    phone: str | None = Field(default=None, max_length=80)
    instrument: str | None = Field(default=None, max_length=120)
    company: str | None = Field(default=None, max_length=240)
    active: bool | None = None


class RosterUpdate(BaseModel):
    original: RosterFields
    changes: RosterFields


class NewRosterEntry(BaseModel):
    request_id: UUID
    fields: RosterFields


class NewVenueEntry(BaseModel):
    request_id: UUID
    fields: VenueFields


def create_directory_entry(kind, request_id, fields, authorization, flag):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv(flag) != "1":
            raise HTTPException(503, "Directory creation is disabled in this environment.")
        payload = {key: (value.strip() or None) if isinstance(value, str) else value
                   for key, value in fields.items()}
        name_fields = ("name",) if kind == "venues" else ("first_name", "last_name")
        if not any(payload.get(key) for key in name_fields):
            raise HTTPException(422, "Enter a name.")
        entry_id = upstream(client, "POST", "/rest/v1/rpc/prs_browser_create_directory_entry",
                            headers={"Authorization": authorization},
                            json={"p_id": str(request_id), "p_kind": kind, "p_payload": payload})
    if entry_id is None:
        raise HTTPException(409, "The request ID was already used for a different entry.")
    return {"id": entry_id}


@app.post("/api/v1/venues")
def add_venue(entry: NewVenueEntry, authorization: str | None = Header(default=None)):
    return create_directory_entry("venues", entry.request_id, entry.fields.model_dump(), authorization,
                                  "PRS_BROWSER_STAGING_VENUE_EDITS_ENABLED")


@app.post("/api/v1/roster/{group}")
def add_roster_entry(group: Literal["musicians", "sound_techs"], entry: NewRosterEntry,
                     authorization: str | None = Header(default=None)):
    excluded = {"company"} if group == "musicians" else {"instrument"}
    return create_directory_entry(group, entry.request_id, entry.fields.model_dump(exclude=excluded), authorization,
                                  "PRS_BROWSER_STAGING_ROSTER_EDITS_ENABLED")


@app.patch("/api/v1/roster/{group}/{person_id}")
def edit_roster(group: Literal["musicians", "sound_techs"], person_id: UUID,
                update: RosterUpdate, authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_ROSTER_EDITS_ENABLED") != "1":
            raise HTTPException(503, "Roster editing is disabled in this environment.")
        excluded = {"company"} if group == "musicians" else {"instrument"}
        original = update.original.model_dump(exclude=excluded)
        choices = update.changes.model_dump(exclude=excluded)
        changes = {key: (value.strip() or None) if isinstance(value, str) else value
                   for key, value in choices.items()}
        if not changes["first_name"] and not changes["last_name"]:
            raise HTTPException(422, "Enter a first or last name.")
        if original["active"] is None and changes["active"] is None:
            del changes["active"]
        filters = {key: "is.null" if value is None else f"eq.{str(value).lower() if isinstance(value, bool) else value}"
                   for key, value in original.items()}
        saved = upstream(client, "PATCH", f"/rest/v1/{group}",
                         headers={"Authorization": authorization, "Prefer": "return=representation"},
                         params={"id": f"eq.{person_id}", "select": "id", **filters}, json=changes)
    if not saved:
        raise HTTPException(409, "The roster entry changed or is unavailable. Reload before editing.")
    return {"id": saved[0]["id"]}


@app.get("/api/v1/roster/{group}")
def list_roster(group: Literal["musicians", "sound_techs"], offset: int = 0,
                authorization: str | None = Header(default=None)):
    if offset < 0:
        raise HTTPException(422, "Invalid starting row.")
    fields = "id,display_name,first_name,last_name,email,phone,active"
    fields += ",instrument" if group == "musicians" else ",company"
    with supabase() as client:
        authorize_directory_access(client, authorization)
        people = rows(client, group, authorization, select=fields, order="display_name.asc,id.asc",
                      limit=101, offset=offset)
    return {"people": people[:100], "next_offset": offset + 100 if len(people) > 100 else None}


@app.get("/api/v1/venues")
def list_venues(offset: int = 0, authorization: str | None = Header(default=None)):
    if offset < 0:
        raise HTTPException(422, "Invalid starting row.")
    with supabase() as client:
        authorize_directory_access(client, authorization)
        venues = rows(client, "venues", authorization, select=VENUE_FIELDS, order="name.asc,id.asc",
                      limit=101, offset=offset)
    return {"venues": venues[:100], "next_offset": offset + 100 if len(venues) > 100 else None}


@app.patch("/api/v1/venues/{venue_id}")
def update_venue(venue_id: str, venue: VenueUpdate, authorization: str | None = Header(default=None)):
    if not venue_id.isascii() or not venue_id.replace("-", "").isalnum():
        raise HTTPException(422, "Invalid venue ID.")
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_VENUE_EDITS_ENABLED") != "1":
            raise HTTPException(503, "Venue editing is disabled in this environment.")
        changes = {key: text.strip() or None for key, text in venue.model_dump(exclude={"updated_at"}).items()}
        if not changes["name"]:
            raise HTTPException(422, "Enter a venue name.")
        changes["updated_at"] = datetime.now(UTC).isoformat()
        changes["country"] = changes["country"] or "USA"
        version = f"eq.{venue.updated_at.isoformat()}" if venue.updated_at else "is.null"
        updated = upstream(client, "PATCH", "/rest/v1/venues",
                           headers={"Authorization": authorization, "Prefer": "return=representation"},
                           params={"id": f"eq.{venue_id}", "updated_at": version, "select": VENUE_FIELDS},
                           json=changes)
    if not updated:
        raise HTTPException(409, "The venue changed or is unavailable. Reload the venue list before editing.")
    return updated[0]


@app.get("/api/v1/closeout")
def list_closeout(status: Literal["open", "draft", "closed"] = "open", offset: int = 0,
                  authorization: str | None = Header(default=None)):
    if offset < 0:
        raise HTTPException(422, "Invalid starting row.")
    with supabase() as client:
        authorize_directory_access(client, authorization)
        gigs = rows(client, "gigs", authorization, select="id,title,event_date,closeout_status",
                    closeout_status=f"eq.{status}", order="event_date.desc,id", limit=51, offset=offset)
    return {"gigs": gigs[:50], "next_offset": offset + 50 if len(gigs) > 50 else None}


class PayeePayment(BaseModel):
    request_id: UUID
    kind: Literal["musician", "agent", "sound"]
    payee_id: UUID
    role: str | None = Field(default=None, max_length=120)
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    paid_on: date
    method: Literal["Check", "Zelle", "Cash", "Venmo", "Other"]
    reference: str = Field(default="", max_length=1000)
    allow_additional: StrictBool = False


@app.get("/api/v1/closeout/{gig_id}/payees")
def list_payees(gig_id: UUID, authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        gig_filter = f"eq.{gig_id}"
        gigs = rows(client, "gigs", authorization, select="agent_id,sound_tech_id", id=gig_filter)
        if not gigs:
            raise HTTPException(404, "Gig not found.")
        links = rows(client, "gig_musicians", authorization,
                     select="role,musicians:musician_id(id,display_name)", gig_id=gig_filter)
        payees = [{"kind": "musician", "role": link["role"], **link["musicians"]}
                  for link in links if link.get("musicians") and link["musicians"].get("display_name")]
        for table, kind, field in (("agents", "agent", "agent_id"), ("sound_techs", "sound", "sound_tech_id")):
            identifier = gigs[0][field]
            if identifier:
                people = rows(client, table, authorization, select="id,display_name", id=f"eq.{identifier}")
                payees.extend({"kind": kind, "role": None, **person} for person in people if person.get("display_name"))
    return {"payees": payees}


@app.post("/api/v1/closeout/{gig_id}/payments")
def record_payee_payment(gig_id: UUID, payment: PayeePayment,
                         authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_CLOSEOUT_ENABLED") != "1":
            raise HTTPException(503, "Closeout edits are disabled in this environment.")
        payment_id = upstream(client, "POST", "/rest/v1/rpc/prs_browser_record_payee_payment",
                              headers={"Authorization": authorization},
                              json={"p_gig_id": str(gig_id), "p_payload": payment.model_dump(mode="json")})
    if payment_id is None:
        raise HTTPException(409, "The payee or gig is unavailable, or a payment already exists. Verify before recording an additional payment.")
    return {"payment_id": payment_id}


class BulkPayeePayments(BaseModel):
    entries: list[PayeePayment] = Field(min_length=1, max_length=20)


@app.post("/api/v1/closeout/{gig_id}/payments/bulk")
def record_bulk_payee_payments(gig_id: UUID, batch: BulkPayeePayments,
                               authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_CLOSEOUT_ENABLED") != "1":
            raise HTTPException(503, "Closeout edits are disabled in this environment.")
        entries = batch.entries
        if len({item.request_id for item in entries}) != len(entries) or len({
            (item.kind, item.payee_id, item.role or None) for item in entries
        }) != len(entries):
            raise HTTPException(422, "Select each payee and role only once per batch.")
        payment_ids = upstream(client, "POST", "/rest/v1/rpc/prs_browser_record_bulk_payments",
                               headers={"Authorization": authorization},
                               json={"p_gig_id": str(gig_id),
                                     "p_entries": batch.model_dump(mode="json")["entries"]})
    if payment_ids is None:
        raise HTTPException(409, "The batch was not saved. Check the gig, payees and existing payments.")
    return {"payment_ids": payment_ids}


class CloseoutReceipt(BaseModel):
    request_id: UUID
    received_on: date
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    receipt_type: Literal["deposit", "final", "other"]
    method: Literal["", "Check", "Zelle", "Cash", "Venmo", "Other"] = ""
    reference: str = Field(default="", max_length=500)
    notes: str = Field(default="", max_length=2000)


@app.post("/api/v1/closeout/{gig_id}/receipts")
def record_closeout_receipt(gig_id: UUID, receipt: CloseoutReceipt,
                            authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_CLOSEOUT_ENABLED") != "1":
            raise HTTPException(503, "Closeout edits are disabled in this environment.")
        saved_id = upstream(client, "POST", "/rest/v1/rpc/prs_browser_add_receipt",
                            headers={"Authorization": authorization},
                            json={"p_gig_id": str(gig_id), "p_receipt": receipt.model_dump(mode="json")})
    if saved_id is None:
        raise HTTPException(409, "The gig is closed or unavailable, or the request ID has already been used.")
    return {"receipt_id": saved_id}


class CloseoutTransition(BaseModel):
    previous: Literal["open", "draft", "closed"]
    status: Literal["open", "closed"]


@app.put("/api/v1/closeout/{gig_id}/status")
def change_closeout_status(gig_id: UUID, transition: CloseoutTransition,
                           authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_CLOSEOUT_ENABLED") != "1":
            raise HTTPException(503, "Closeout edits are disabled in this environment.")
        status = upstream(client, "POST", "/rest/v1/rpc/prs_browser_set_closeout",
                          headers={"Authorization": authorization},
                          json={"p_gig_id": str(gig_id), "p_previous": transition.previous,
                                "p_status": transition.status})
    if status is None:
        raise HTTPException(409, "The gig changed or is unavailable. Reload before changing its status.")
    return {"status": status}


TAX_DIRECTORY_TABLES = {"musician": "musicians", "agent": "agents", "sound_tech": "sound_techs"}
PayeeType = Literal["musician", "agent", "sound_tech"]


class TaxRecordEdit(BaseModel):
    version: str = Field(pattern=r"^(new|[0-9a-f]{32})$")
    tin: str = Field(default="", max_length=20, pattern=r"^[0-9 -]*$")
    confirm_tin: str = Field(default="", max_length=20, pattern=r"^[0-9 -]*$")
    w9_received: StrictBool


def enable_tax_records():
    if os.getenv("PRS_BROWSER_STAGING_TAX_RECORDS_ENABLED") != "1":
        raise HTTPException(503, "Staging tax records are disabled in this environment.")


@app.get("/api/v1/tax-records/{payee_type}")
def tax_record_payees(payee_type: PayeeType, authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        enable_tax_records()
        return {"payees": gig_reference_choices(client, authorization, TAX_DIRECTORY_TABLES[payee_type], "display_name")}


@app.get("/api/v1/tax-records/{payee_type}/{payee_id}")
def get_tax_record(payee_type: PayeeType, payee_id: UUID, authorization: str | None = Header(default=None)):
    return call_tax_record(payee_type, payee_id, authorization)


@app.put("/api/v1/tax-records/{payee_type}/{payee_id}")
def save_tax_record(payee_type: PayeeType, payee_id: UUID, edit: TaxRecordEdit,
                    authorization: str | None = Header(default=None)):
    return call_tax_record(payee_type, payee_id, authorization, edit)


def call_tax_record(payee_type, payee_id, authorization, edit=None):
    from lib.tax_crypto import encrypt_tin, get_fernet, last4, normalize_tin

    with supabase() as client:
        authorize_directory_access(client, authorization)
        enable_tax_records()
        service_key = os.getenv("PRS_BROWSER_STAGING_TAX_SERVICE_KEY", "").strip()
        if not service_key:
            raise HTTPException(503, "The staging tax service is awaiting configuration.")
        change = None
        if edit is not None:
            tin, confirmation = normalize_tin(edit.tin), normalize_tin(edit.confirm_tin)
            if tin != confirmation or (tin and len(tin) != 9) or (not tin and edit.version == "new"):
                raise HTTPException(422, "Enter and confirm a nine-digit tax ID for a new or replacement record.")
            change = {"version": edit.version, "w9_received": edit.w9_received}
            if tin:
                try:
                    fernet = get_fernet(os.getenv("PRS_BROWSER_STAGING_TAX_ENCRYPTION_KEY", ""))
                except ValueError as exc:
                    raise HTTPException(503, "The staging tax encryption key is unavailable.") from exc
                change.update(tin_ciphertext=encrypt_tin(tin, fernet), tin_last4=last4(tin), tin_key_version=1)
        record = upstream(client, "POST", "/rest/v1/rpc/prs_browser_tax_record",
                          headers={"apikey": service_key, "Authorization": f"Bearer {service_key}"},
                          json={"p_type": payee_type, "p_payee_id": str(payee_id), "p_change": change})
    if record is None:
        raise HTTPException(404 if edit is None else 409,
                            "The payee is unavailable or the tax record changed. Reload it before saving.")
    return {field: record[field] for field in ("version", "tin_last4", "w9_received")}


class TaxBulkPreview(BaseModel):
    csv: str = Field(min_length=1, max_length=100000)


class TaxBulkSave(TaxBulkPreview):
    versions: list[str] = Field(min_length=1, max_length=100)
    proof: str = Field(pattern=r"^[0-9a-f]{64}$")


@app.post("/api/v1/tax-bulk/preview")
def preview_tax_bulk(upload: TaxBulkPreview, authorization: str | None = Header(default=None)):
    return call_tax_bulk(upload, authorization)


@app.post("/api/v1/tax-bulk/save")
def save_tax_bulk(upload: TaxBulkSave, authorization: str | None = Header(default=None)):
    return call_tax_bulk(upload, authorization)


def call_tax_bulk(upload, authorization):
    from browser_pilot.tax_bulk import parse_tax_csv, preview_signature
    from lib.tax_crypto import encrypt_tin, get_fernet, last4

    with supabase() as client:
        actor = authorize_directory_access(client, authorization)
        enable_tax_records()
        key = os.getenv("PRS_BROWSER_STAGING_TAX_ENCRYPTION_KEY", "").strip()
        service_key = os.getenv("PRS_BROWSER_STAGING_TAX_SERVICE_KEY", "").strip()
        if not key or not service_key:
            raise HTTPException(503, "The staging tax service is awaiting configuration.")
        try:
            fernet = get_fernet(key)
        except ValueError as exc:
            raise HTTPException(503, "The staging tax encryption key is unavailable.") from exc
        records = parse_tax_csv(upload.csv)
        entries = [{field: row[field] for field in ("row", "payee_type", "payee_id")} for row in records]
        save = isinstance(upload, TaxBulkSave)
        if save:
            if len(upload.versions) != len(records) or not hmac.compare_digest(
                upload.proof, preview_signature(key, actor, records, upload.versions)
            ):
                raise HTTPException(409, "The approved preview does not match this upload. Preview the file again.")
            for entry, row, version in zip(entries, records, upload.versions):
                entry["change"] = {"version": version, "tin_ciphertext": encrypt_tin(row["tin"], fernet),
                                   "tin_last4": last4(row["tin"]), "tin_key_version": 1,
                                   "w9_received": row["w9_received"]}
        result = upstream(client, "POST", "/rest/v1/rpc/prs_browser_bulk_tax_records",
                          headers={"apikey": service_key, "Authorization": f"Bearer {service_key}"},
                          json={"p_entries": entries, "p_save": save})
    if result is None:
        raise HTTPException(409, "A payee or tax record changed. No rows were saved.")
    if save:
        return {"saved": len(result)}
    by_row = {item["row"]: item["record"] for item in result}
    missing = [str(row["row"]) for row in records if not by_row.get(row["row"])]
    if missing:
        raise HTTPException(422, "Payees were not found for CSV rows " + ", ".join(missing) + ".")
    versions = [by_row[row["row"]]["version"] for row in records]
    return {"rows": [{**entry, "tin_last4": last4(row["tin"]), "w9_received": row["w9_received"]}
                     for entry, row in zip(entries, records)],
            "versions": versions, "proof": preview_signature(key, actor, records, versions)}


class TaxFilingExport(BaseModel):
    confirm_full_tin: Literal[True]
    minimum: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    active_only: StrictBool = True


@app.post("/api/v1/tax-review/{year}/track1099")
def track1099_export(year: int, options: TaxFilingExport, authorization: str | None = Header(default=None)):
    from browser_pilot.tax_export import track1099_csv
    from lib.tax_crypto import get_fernet

    if not 2000 <= year <= 2100:
        raise HTTPException(422, "Choose a year from 2000 to 2100.")
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_TAX_EXPORT_ENABLED") != "1":
            raise HTTPException(503, "Staging filing exports are disabled in this environment.")
        service_key = os.getenv("PRS_BROWSER_STAGING_TAX_SERVICE_KEY", "").strip()
        if not service_key:
            raise HTTPException(503, "The staging tax service is awaiting configuration.")
        try:
            fernet = get_fernet(os.getenv("PRS_BROWSER_STAGING_TAX_ENCRYPTION_KEY", ""))
        except ValueError as exc:
            raise HTTPException(503, "The staging tax encryption key is unavailable.") from exc
        totals = upstream(client, "POST", "/rest/v1/rpc/prs_browser_tax_payment_totals",
                          headers={"Authorization": authorization}, json={"p_year": year})
        totals = [row for row in totals if Decimal(row["net_total"]) > 0
                  and Decimal(row["net_total"]) >= options.minimum]
        if not totals:
            raise HTTPException(404, "No payment totals match this export.")
        payees = []
        for offset in range(0, len(totals), 200):
            identifiers = [{field: row[field] for field in ("payee_type", "payee_id")}
                           for row in totals[offset:offset + 200]]
            payees.extend(upstream(client, "POST", "/rest/v1/rpc/prs_browser_tax_export_payees",
                                   headers={"apikey": service_key, "Authorization": f"Bearer {service_key}"},
                                   json={"p_payees": identifiers}))
        try:
            csv, count = track1099_csv(totals, payees, fernet, options.active_only)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    if not count:
        raise HTTPException(404, "No matching payees have a tax ID on file.")
    return Response(csv, media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="PRS-Staging-Track1099-{year}.csv"'})


@app.get("/api/v1/tax-review/{year}")
def tax_review(year: int, authorization: str | None = Header(default=None)):
    if not 2000 <= year <= 2100:
        raise HTTPException(422, "Choose a year from 2000 to 2100.")
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_TAX_REVIEW_ENABLED") != "1":
            raise HTTPException(503, "Tax review is disabled in this environment.")
        totals = upstream(client, "POST", "/rest/v1/rpc/prs_browser_tax_payment_totals",
                          headers={"Authorization": authorization}, json={"p_year": year})
    return {"totals": [{field: row[field] for field in ("payee_type", "payee_name", "net_total")} for row in totals]}


class CloseoutNotes(BaseModel):
    previous: str | None
    notes: str = Field(max_length=5000)


@app.put("/api/v1/closeout/{gig_id}/notes")
def save_closeout_notes(gig_id: UUID, notes: CloseoutNotes, authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_CLOSEOUT_ENABLED") != "1":
            raise HTTPException(503, "Closeout edits are disabled in this environment.")
        saved = upstream(client, "POST", "/rest/v1/rpc/prs_browser_save_closeout_notes",
                         headers={"Authorization": authorization},
                         json={"p_gig_id": str(gig_id), "p_previous": notes.previous, "p_notes": notes.notes})
    if saved is not True:
        raise HTTPException(409, "The notes changed or the gig is unavailable. Reload before saving.")
    return {"notes": notes.notes}


@app.get("/api/v1/closeout/{gig_id}/entries")
def list_closeout_entries(gig_id: UUID, kind: Literal["receipts", "payments"] = "receipts",
                          offset: int = 0, authorization: str | None = Header(default=None)):
    if offset < 0:
        raise HTTPException(422, "Invalid starting row.")
    table, fields, date_field = (
        ("gig_receipts", "id,amount,received_on,receipt_type,method,reference,notes", "received_on")
        if kind == "receipts" else
        ("gig_payments", "id,amount,paid_on,payee_name,role,kind,method,reference", "paid_on")
    )
    with supabase() as client:
        authorize_directory_access(client, authorization)
        entries = rows(client, table, authorization, select=fields, gig_id=f"eq.{gig_id}",
                       order=f"{date_field}.desc.nullslast,id.asc", limit=51, offset=offset)
    return {"entries": entries[:50], "next_offset": offset + 50 if len(entries) > 50 else None}


@app.delete("/api/v1/closeout/{gig_id}/entries/{kind}/{entry_id}")
def delete_closeout_entry(gig_id: UUID, kind: Literal["receipts", "payments"], entry_id: str,
                          authorization: str | None = Header(default=None)):
    if not entry_id.isascii() or not entry_id.replace("-", "").isalnum() or len(entry_id) > 64:
        raise HTTPException(422, "Invalid transaction ID.")
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_CLOSEOUT_DELETION_ENABLED") != "1":
            raise HTTPException(503, "Closeout deletion is disabled in this environment.")
        deleted = upstream(client, "POST", "/rest/v1/rpc/prs_browser_delete_closeout_entry",
                           headers={"Authorization": authorization},
                           json={"p_gig_id": str(gig_id), "p_kind": kind, "p_entry_id": entry_id})
    if deleted is not True:
        raise HTTPException(409, "Only pilot-created entries on open or draft gigs can be deleted here.")
    return {"deleted": True}


@app.get("/api/v1/closeout/{gig_id}")
def closeout_summary(gig_id: UUID, authorization: str | None = Header(default=None)):
    gig_filter = f"eq.{gig_id}"
    with supabase() as client:
        authorize_directory_access(client, authorization)
        gigs = rows(client, "gigs", authorization, select="fee,closeout_status,closeout_notes", id=gig_filter)
        if not gigs:
            raise HTTPException(404, "Gig not found.")
        totals = {}
        for table in ("gig_receipts", "gig_payments"):
            total = Decimal("0")
            offset = 0
            while True:
                entries = rows(client, table, authorization, select="amount", gig_id=gig_filter,
                               order="id.asc", limit=200, offset=offset)
                total += sum(Decimal(str(row["amount"] or 0)) for row in entries)
                if len(entries) < 200:
                    break
                offset += len(entries)
            totals[table] = total

    fee = gigs[0]["fee"]
    expected = Decimal(str(fee)) if fee is not None else None
    received = totals["gig_receipts"]
    paid = totals["gig_payments"]
    return {"status": gigs[0]["closeout_status"], "notes": gigs[0]["closeout_notes"], "expected": expected, "received": received, "paid": paid,
            "outstanding": expected - received if expected is not None else None}


class GigEdit(BaseModel):
    title: str = Field(default="", max_length=200)
    event_date: date
    start_time: time
    end_time: time
    contract_status: Literal["Pending", "Hold", "Confirmed"]
    venue_id: UUID | None = None
    agent_id: UUID | None = None
    fee: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    is_private: StrictBool | None = None
    notes: str | None = Field(default=None, max_length=5000)
    version: str = Field(pattern=r"^[0-9a-f]{32}$")


@app.get("/api/v1/gig-editor/{gig_id}")
def get_gig_editor(gig_id: UUID, authorization: str | None = Header(default=None)):
    return call_gig_editor(gig_id, authorization)


@app.patch("/api/v1/gig-editor/{gig_id}")
def update_gig_editor(gig_id: UUID, changes: GigEdit, authorization: str | None = Header(default=None)):
    if any(value.tzinfo is not None for value in (changes.start_time, changes.end_time)):
        raise HTTPException(422, "Enter local Eastern start and end times.")
    if changes.start_time == changes.end_time:
        raise HTTPException(422, "Start and end times must be different.")
    return call_gig_editor(gig_id, authorization, changes)


class DepositDetails(BaseModel):
    amount: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    due_date: date
    is_percentage: StrictBool


class DepositSchedule(BaseModel):
    version: str = Field(pattern=r"^[0-9a-f]{32}$")
    deposits: list[DepositDetails] = Field(max_length=4)


@app.get("/api/v1/gig-editor/{gig_id}/deposits")
def get_gig_deposits(gig_id: UUID, authorization: str | None = Header(default=None)):
    return call_deposit_schedule(gig_id, authorization)


@app.put("/api/v1/gig-editor/{gig_id}/deposits")
def save_gig_deposits(gig_id: UUID, schedule: DepositSchedule,
                     authorization: str | None = Header(default=None)):
    return call_deposit_schedule(gig_id, authorization, schedule)


def call_deposit_schedule(gig_id, authorization, schedule=None):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if schedule is not None:
            if os.getenv("PRS_BROWSER_STAGING_GIG_EDITS_ENABLED") != "1":
                raise HTTPException(503, "Deposit editing is disabled in this environment.")
            if any(deposit.is_percentage and deposit.amount > 100 for deposit in schedule.deposits):
                raise HTTPException(422, "A percentage deposit must be between 0 and 100.")
        result = upstream(client, "POST", "/rest/v1/rpc/prs_browser_edit_deposits",
                          headers={"Authorization": authorization},
                          json={"p_gig_id": str(gig_id),
                                "p_changes": schedule.model_dump(mode="json") if schedule is not None else None})
    if result is None:
        if schedule is None:
            raise HTTPException(404, "Gig not found.")
        raise HTTPException(409, "The schedule changed, has unsupported numbering, or includes a deposit with a receipt.")
    return result


class PrivateEventDetails(BaseModel):
    version: str = Field(pattern=r"^(new|[0-9a-f]{32})$")
    client_name: str = Field(default="", max_length=240)
    client_email: str = Field(default="", max_length=320)
    client_phone: str = Field(default="", max_length=80)
    client_mailing_address: str = Field(default="", max_length=1000)
    organizer: str = Field(default="", max_length=240)
    event_type: str = Field(default="", max_length=120)
    honoree: str = Field(default="", max_length=240)
    special_instructions: str = Field(default="", max_length=5000)


@app.get("/api/v1/gig-editor/{gig_id}/private-event")
def get_private_event(gig_id: UUID, authorization: str | None = Header(default=None)):
    return call_private_event(gig_id, authorization)


@app.put("/api/v1/gig-editor/{gig_id}/private-event")
def save_private_event(gig_id: UUID, details: PrivateEventDetails,
                       authorization: str | None = Header(default=None)):
    return call_private_event(gig_id, authorization, details)


def call_private_event(gig_id, authorization, details=None):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if details is not None and os.getenv("PRS_BROWSER_STAGING_GIG_EDITS_ENABLED") != "1":
            raise HTTPException(503, "Private-event editing is disabled in this environment.")
        payload = None if details is None else {
            field: value.strip() or None for field, value in details.model_dump().items()
        }
        event = upstream(client, "POST", "/rest/v1/rpc/prs_browser_edit_private_event",
                         headers={"Authorization": authorization},
                         json={"p_gig_id": str(gig_id), "p_changes": payload})
    if event is None:
        if details is None:
            raise HTTPException(404, "Private gig not found.")
        raise HTTPException(409, "The private event changed or is unavailable. Reload its details before saving.")
    return event


class StaffingEdit(BaseModel):
    role: str = Field(max_length=40)
    previous: UUID | None
    person: UUID | None


@app.get("/api/v1/gig-editor/{gig_id}/staffing")
def get_gig_staffing(gig_id: UUID, authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        gigs = rows(client, "gigs", authorization, select="id,sound_tech_id,sound_provided", id=f"eq.{gig_id}")
        if not gigs:
            raise HTTPException(404, "Gig not found.")
        assigned = rows(client, "gig_musicians", authorization, select="role,musician_id", gig_id=f"eq.{gig_id}")
        musicians = rows(client, "musicians", authorization, select="id,display_name,active", order="display_name.asc,id")
        techs = rows(client, "sound_techs", authorization, select="id,display_name,active", order="display_name.asc,id")
    return {"roles": [*STAFFING_ROLES, "Sound Tech"], "assignments": [
        *assigned, {"role": "Sound Tech", "musician_id": gigs[0]["sound_tech_id"]}],
        "musicians": musicians, "sound_techs": techs, "venue_sound": gigs[0]["sound_provided"]}


@app.patch("/api/v1/gig-editor/{gig_id}/staffing")
def update_gig_staffing(gig_id: UUID, edit: StaffingEdit, authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_GIG_EDITS_ENABLED") != "1":
            raise HTTPException(503, "Gig staffing edits are disabled in this environment.")
        if edit.role not in (*STAFFING_ROLES, "Sound Tech"):
            raise HTTPException(422, "Select a supported staffing role.")
        saved = upstream(client, "POST", "/rest/v1/rpc/prs_browser_set_gig_staffing",
                         headers={"Authorization": authorization},
                         json={"p_gig_id": str(gig_id), "p_role": edit.role,
                               "p_previous": str(edit.previous) if edit.previous else None,
                               "p_person": str(edit.person) if edit.person else None})
    if saved is not True:
        raise HTTPException(409, "The assignment changed or is unavailable. Reload staffing before saving.")
    return {"saved": True}


def gig_notification_previews(client, gig_id, authorization):
    from browser_pilot.notification_preview import preview_notifications

    gig_filter = f"eq.{gig_id}"
    gigs = rows(client, "gigs", authorization, select=f"{GIG_FIELDS},agent_id,sound_tech_id,sound_provided,notes",
                id=gig_filter)
    if not gigs:
        raise HTTPException(404, "Gig not found.")
    gig = gigs[0]
    contacts = {}
    for table, key, fields in (
        ("venues", "venue_id", "name,address_line1,address_line2,city,state,postal_code"),
        ("agents", "agent_id", "display_name,email"),
        ("sound_techs", "sound_tech_id", "display_name,email"),
    ):
        identifier = gig.get(key)
        if identifier:
            records = rows(client, table, authorization, select=fields, id=f"eq.{identifier}", limit=1)
            if records:
                contacts[table] = records[0]
    players = rows(client, "gig_musicians", authorization,
                   select="role,musicians:musician_id(id,display_name,stage_name,email)",
                   gig_id=gig_filter, order="role.asc,musician_id.asc")
    return preview_notifications(gig, contacts.get("venues", {}), players,
                                 contacts.get("agents"), contacts.get("sound_techs"))


@app.get("/api/v1/gig-editor/{gig_id}/notifications")
def get_notification_previews(gig_id: UUID, authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        return {"messages": gig_notification_previews(client, gig_id, authorization)}


class TestNotification(BaseModel):
    preview_id: str = Field(pattern=r"^[0-9a-f]{64}$")


@app.post("/api/v1/gig-editor/{gig_id}/notifications/test")
def send_test_notification(gig_id: UUID, notification: TestNotification,
                           authorization: str | None = Header(default=None)):
    from browser_pilot.test_delivery import deliver_test_notification, staging_mail_settings

    with supabase() as client:
        authorize_directory_access(client, authorization)
        settings = staging_mail_settings()
        previews = gig_notification_previews(client, gig_id, authorization)
        preview = next((entry for entry in previews if entry["id"] == notification.preview_id), None)
        if preview is None:
            raise HTTPException(409, "This preview changed. Load the messages again before sending a test.")
        delivery_key = sha256(f"{gig_id}:{notification.preview_id}:{settings.destination.lower()}".encode()).hexdigest()
        table = "prs_browser_test_delivery"
        claim = upstream(client, "POST", f"/rest/v1/{table}", params={"on_conflict": "delivery_key"},
                         headers={"Authorization": authorization, "Prefer": "resolution=ignore-duplicates,return=representation"},
                         json={"delivery_key": delivery_key})
        if not claim:
            saved = rows(client, table, authorization, select="status", delivery_key=f"eq.{delivery_key}")
            if saved and saved[0]["status"] == "sent":
                return {"status": "already_sent"}
            raise HTTPException(409, "This test send is pending or unverified. Check the staging mailbox.")
        status = "sent"
        try:
            deliver_test_notification(settings, preview)
        except Exception:
            status = "uncertain"
        upstream(client, "PATCH", f"/rest/v1/{table}", params={"delivery_key": f"eq.{delivery_key}"},
                 headers={"Authorization": authorization, "Prefer": "return=representation"},
                 json={"status": status})
        if status != "sent":
            raise HTTPException(502, "Delivery could not be confirmed. Check the staging mailbox.")
    return {"status": "sent"}


@app.post("/api/v1/gig-editor/{gig_id}/calendar")
def sync_gig_calendar(gig_id: UUID, authorization: str | None = Header(default=None)):
    calendar_id = os.getenv("PRS_BROWSER_STAGING_CALENDAR_ID", "").strip()
    oauth_path = os.getenv("PRS_BROWSER_GOOGLE_OAUTH_CREDENTIALS", "").strip()
    credential_path = oauth_path or os.getenv("PRS_BROWSER_STAGING_CALENDAR_CREDENTIALS", "").strip()
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if (os.getenv("PRS_BROWSER_STAGING_CALENDAR_ENABLED") != "1" or not calendar_id
                or calendar_id.lower() == "primary" or not credential_path):
            raise HTTPException(503, "Staging calendar sync is disabled or awaiting configuration.")
        gig_filter = f"eq.{gig_id}"
        gigs = rows(client, "gigs", authorization, select=f"{GIG_FIELDS},notes", id=gig_filter)
        if not gigs:
            raise HTTPException(404, "Gig not found.")
        gig = gigs[0]
        if calendar_times(gig) is None:
            raise HTTPException(422, "Enter valid gig times before syncing the calendar.")
        venue_id = gig.get("venue_id")
        if venue_id:
            venues = rows(client, "venues", authorization, select="name,address_line1,address_line2,city,state",
                          id=f"eq.{venue_id}")
            if venues:
                venue = venues[0]
                gig.update(venue_name=venue.get("name"), venue_city=venue.get("city"), venue_state=venue.get("state"),
                           venue_address=", ".join(filter(None, (venue.get("address_line1"), venue.get("address_line2")))))
        assignments = rows(client, "gig_musicians", authorization,
                           select="role,musicians:musician_id(display_name,stage_name)", gig_id=gig_filter)
        gig["lineup"] = [{"role": row["role"], "name": row["musicians"].get("display_name"),
                          "stage_name": row["musicians"].get("stage_name")}
                         for row in assignments if row.get("musicians")]
    try:
        from browser_pilot.calendar_sync import calendar_service, sync_gig_event

        action = sync_gig_event(calendar_service(credential_path, oauth=bool(oauth_path)), calendar_id, gig, str(gig_id))
    except Exception as exc:
        raise HTTPException(502, "The staging calendar could not be updated.") from exc
    return {"action": action}


class GigDeletion(BaseModel):
    version: str = Field(pattern=r"^[0-9a-f]{32}$")


@app.post("/api/v1/gig-editor/{gig_id}/delete")
def delete_staging_gig(gig_id: UUID, deletion: GigDeletion,
                       authorization: str | None = Header(default=None)):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if os.getenv("PRS_BROWSER_STAGING_GIG_DELETION_ENABLED") != "1":
            raise HTTPException(503, "Gig deletion is disabled in this environment.")
        deleted = upstream(client, "POST", "/rest/v1/rpc/prs_browser_delete_staging_gig",
                           headers={"Authorization": authorization},
                           json={"p_gig_id": str(gig_id), "p_version": deletion.version})
    if deleted is not True:
        raise HTTPException(409, "Only unchanged gigs created in this pilot can be deleted here.")
    return {"deleted": True}


def gig_reference_choices(client, authorization, table, label):
    choices = []
    while True:
        page = rows(client, table, authorization, select=f"id,{label}", order=f"{label}.asc,id.asc",
                    offset=len(choices), limit=200)
        choices.extend({"id": row["id"], "label": row[label]} for row in page)
        if len(page) < 200:
            return choices


def call_gig_editor(gig_id, authorization, changes=None):
    with supabase() as client:
        authorize_directory_access(client, authorization)
        if changes is not None and os.getenv("PRS_BROWSER_STAGING_GIG_EDITS_ENABLED") != "1":
            raise HTTPException(503, "Gig editing is disabled in this environment.")
        gig = upstream(client, "POST", "/rest/v1/rpc/prs_browser_edit_gig",
                       headers={"Authorization": authorization},
                       json={"p_gig_id": str(gig_id),
                             "p_changes": changes.model_dump(mode="json", exclude_unset=True) if changes is not None else None})
        if gig is not None and changes is None:
            gig["venues"] = gig_reference_choices(client, authorization, "venues", "name")
            gig["agents"] = gig_reference_choices(client, authorization, "agents", "display_name")
    if gig is None:
        if changes is not None:
            raise HTTPException(409, "The gig changed or is unavailable. Reopen it before editing.")
        raise HTTPException(404, "Gig not found.")
    return gig


@app.get("/api/v1/schedule")
def schedule(view: Literal["all", "player", "sound", "staffing"] = "player",
             period: Literal["upcoming", "past"] = "upcoming",
             authorization: str | None = Header(default=None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in to view your schedule.")
    today = datetime.now(BAND_TIME_ZONE).date().isoformat()
    date_filter = f"{'gte' if period == 'upcoming' else 'lt'}.{today}"
    with supabase() as client:
        user = upstream(client, "GET", "/auth/v1/user", headers={"Authorization": authorization})
        actor = f"eq.{user['id']}"
        if view in ("all", "staffing"):
            require_admin(client, authorization, actor)
            fields = GIG_FIELDS
            if view == "staffing":
                fields += ",sound_tech_id,sound_by_venue_name,sound_by_venue_phone,gig_musicians(role,musician_id)"
            gigs = rows(client, "gigs", authorization, select=fields, event_date=date_filter)
            if view == "staffing":
                for gig in gigs:
                    gig["staffing_gaps"] = staffing_gaps(gig)
                gigs = [gig for gig in gigs if gig["staffing_gaps"]]
        else:
            table = "musicians" if view == "player" else "sound_techs"
            assignments = rows(client, table, authorization, select="id", user_id=actor)
            if not assignments:
                raise HTTPException(403, "This account is not linked to the selected schedule.")
            ids = "in.(" + ",".join(str(item["id"]) for item in assignments) + ")"
            if view == "player":
                links = rows(client, "gig_musicians", authorization,
                             select=f"gigs!inner({GIG_FIELDS})", musician_id=ids,
                             **{"gigs.event_date": date_filter})
                gigs = [item["gigs"] for item in links]
            else:
                gigs = rows(client, "gigs", authorization, select=GIG_FIELDS,
                            event_date=date_filter, sound_tech_id=ids)
        venue_ids = sorted({str(gig["venue_id"]) for gig in gigs if gig.get("venue_id")})
        venues = {}
        if venue_ids:
            venue_filter = "in.(" + ",".join(venue_ids) + ")"
            venues = {str(row["id"]): row["name"] for row in rows(
                client, "venues", authorization, select="id,name", id=venue_filter)}

    unique = {gig["id"]: gig for gig in gigs}
    ordered = sorted(unique.values(), key=lambda gig: (gig["event_date"], gig.get("start_time") or "", str(gig["id"])),
                     reverse=period == "past")
    return {"gigs": [{"id": str(gig["id"]), "title": gig["title"], "date": gig["event_date"],
                      "start": gig["start_time"], "end": gig["end_time"],
                      "status": gig["contract_status"], "venue": venues.get(str(gig["venue_id"])),
                      "calendar": calendar_times(gig),
                      "staffing_gaps": gig.get("staffing_gaps", [])}
                     for gig in ordered]}


@app.get("/api/v1/contracts")
def list_contract_gigs(offset: int = 0, authorization: str | None = Header(default=None)):
    if offset < 0:
        raise HTTPException(422, "Invalid starting row.")
    with supabase() as client:
        authorize_directory_access(client, authorization)
        gigs = rows(client, "gigs_private", authorization, select="gig_id,gigs(title,event_date)",
                    order="gig_id.asc", limit=51, offset=offset)
    return {"gigs": gigs[:50], "next_offset": offset + 50 if len(gigs) > 50 else None}


@app.get("/api/v1/contracts/{gig_id}/draft")
def download_contract_draft(gig_id: UUID, authorization: str | None = Header(default=None)):
    from browser_pilot.contract_drafts import render_draft

    with supabase() as client:
        authorize_directory_access(client, authorization)
        content = render_draft(str(gig_id), lambda table, **params: rows(client, table, authorization, **params))
    return Response(content, media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    headers={"Content-Disposition": 'attachment; filename="PRS-Contract-Draft.docx"'})


class VenueConfirmationRequest(BaseModel):
    token: str = Field(pattern=r"^[0-9a-f]{32}$")
    confirm: StrictBool = False


@app.post("/api/v1/venue-confirmation")
def venue_confirmation(request: VenueConfirmationRequest):
    if os.getenv("PRS_BROWSER_STAGING_VENUE_CONFIRMATION_ENABLED") != "1":
        raise HTTPException(503, "Venue confirmation is disabled in this environment.")
    with supabase() as client:
        booking = upstream(client, "POST", "/rest/v1/rpc/prs_browser_venue_confirmation",
                           json={"p_token": request.token, "p_confirm": request.confirm})
    if booking is None:
        raise HTTPException(404, "This venue confirmation link is unavailable.")
    return booking


@app.get("/healthz")
def healthcheck():
    return {"status": "ok"}


app.mount("/", StaticFiles(directory=Path(__file__).parent / "static", html=True))
