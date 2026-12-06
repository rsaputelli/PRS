"""Build a staging CSV using the existing Track1099 column layout."""
import csv
import io
import re
from decimal import Decimal

from cryptography.fernet import InvalidToken

from lib.tax_crypto import decrypt_tin

TRACK1099_COLUMNS = (
    "Reference ID (Optional)", "Recipient's Name", "Recipient's Federal ID No.",
    "Federal ID type (1=EIN, 2=SSN, 3=ITIN, 4=ATIN)", "Recipient's Second Name (optional)",
    "Street Address", "Street Address Line 2", "City", "State (2 letters)", "Zip",
    "Recipient's Email", "Acc't No. (optional)", "Office Code (optional)",
    "Recipient Non-(US or Canadian) Province", "Country Code", "Box 1 Nonemployee compensation",
    "Box 2 (blank=false, 1=true) Payer made direct sales of $5,000 or more of consumer products to a buyer (recipient) for resale",
    "Box 3 Excess golden parachute payments", "Box 4 Federal income tax withheld",
    "Box 5 State tax withheld", "Box 6 State", "Box 6 Payer's State no.", "Box 7 State Income",
    "Second TIN Notice (1=true, else blank)", "Box 5b Local Tax Withheld",
    "Box 6b Locality", "Box 6b Locality no.", "Box 7b Local Income",
)


def safe_cell(value):
    text = str(value or "")
    if text.startswith(("\t", "\r", "\n")) or text.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + text
    return text


def format_zip(value):
    digits = re.sub(r"[^0-9]", "", value or "")
    return f"{digits[:5]}-{digits[5:9]}" if len(digits) >= 9 else digits[:5]


def track1099_csv(totals, payees, fernet, active_only):
    by_payee = {(row["payee_type"], row["payee_id"]): row for row in payees}
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(TRACK1099_COLUMNS)
    count = 0
    for entry in totals:
        payee = by_payee.get((entry["payee_type"], entry["payee_id"]))
        if not payee or (active_only and payee.get("active") is False):
            continue
        try:
            tin = decrypt_tin(payee["tin_ciphertext"], fernet)
        except (InvalidToken, ValueError, TypeError) as exc:
            raise ValueError("An included tax ID could not be decrypted.") from exc
        if not re.fullmatch(r"[0-9]{9}", tin):
            raise ValueError("An included tax record has an invalid tax ID.")
        company = (payee.get("company") or "").strip()
        row = (
            entry["payee_id"], payee.get("name"), tin, "1" if company else "2", company,
            payee.get("address"), payee.get("address2"), payee.get("city"),
            (payee.get("state") or "").strip().upper(), format_zip(payee.get("zip")),
            payee.get("email"), "", "", "", "", format(Decimal(entry["net_total"]), ".2f"),
        )
        writer.writerow([*(safe_cell(value) for value in row), *([""] * (len(TRACK1099_COLUMNS) - len(row)))])
        count += 1
    return buffer.getvalue(), count
