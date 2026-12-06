"""Build booking notification previews without invoking the delivery provider."""
import json
import re
from hashlib import sha256

_EMAIL = re.compile(r"[^@\s<>;,]+@[^@\s<>;,]+\.[^@\s<>;,]+")


def preview_notifications(gig, venue, players, agent, sound):
    lineup = {}
    for assignment in players:
        person = assignment.get("musicians")
        if not person:
            continue
        identifier = str(person["id"])
        member = lineup.setdefault(identifier, {"person": person, "roles": []})
        role = assignment.get("role")
        if role and role not in member["roles"]:
            member["roles"].append(role)

    title = gig.get("title") or "Gig"
    event_date = gig.get("event_date") or "Date pending"
    timing = " – ".join(str(gig[key]) for key in ("start_time", "end_time") if gig.get(key))
    address = ", ".join(venue[key] for key in ("address_line1", "address_line2", "city", "state", "postal_code")
                        if venue.get(key))
    details = [f"Date: {event_date}", f"Status: {gig.get('contract_status') or 'Pending'}"]
    if timing:
        details.append(f"Time (Eastern): {timing}")
    if venue.get("name"):
        details.append(f"Venue: {venue['name']}")
    if address:
        details.append(f"Address: {address}")
    if gig.get("sound_provided"):
        details.append("Sound: Provided by venue")
    elif sound and sound.get("display_name"):
        details.append(f"Sound: {sound['display_name']}")

    candidates = [("Player", entry["person"], entry["roles"]) for entry in lineup.values()]
    candidates.extend((kind, person, []) for kind, person in (("Agent", agent), ("Sound tech", sound)) if person)
    previews = []
    for kind, person, roles in candidates:
        name = person.get("stage_name") or person.get("display_name") or kind
        address = (person.get("email") or "").strip()
        email = address if _EMAIL.fullmatch(address) else None
        message = [f"Hello {name},", "", f"Here are the current booking details for {title}.", "", *details]
        if roles:
            message.append("Your role: " + ", ".join(roles))
        if gig.get("notes"):
            message.extend(["", "Notes:", gig["notes"]])
        message.extend(["", "Please reply if anything needs attention."])
        previews.append({"kind": kind, "name": name, "email": email,
                         "subject": f"{kind} booking update: {title} ({event_date})",
                         "body": "\n".join(message)})
    for index, preview in enumerate(previews):
        contents = json.dumps([index, preview], sort_keys=True, ensure_ascii=False)
        preview["id"] = sha256(contents.encode()).hexdigest()
    return previews
