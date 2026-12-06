"""Validate the existing PRS mapping CSV for matched tax-record updates."""
import csv
import hmac
import io
import json
import re
from uuid import UUID

from fastapi import HTTPException

from lib.tax_crypto import normalize_tin

TABLE_TYPES = {"musicians": "musician", "agents": "agent", "sound_techs": "sound_tech"}
REQUIRED_COLUMNS = {"target_table", "matched_id", "tax_id", "w9_received"}
MAX_ROWS = 100


def parse_tax_csv(content):
    reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff"), newline=""), strict=True)
    records = []
    seen = set()
    try:
        headers = reader.fieldnames or []
        if not REQUIRED_COLUMNS.issubset(headers) or len(set(headers)) != len(headers):
            raise HTTPException(422, "CSV requires unique columns including target_table, matched_id, tax_id and w9_received.")
        for row in reader:
            line = reader.line_num
            if None in row or any(row[key] is None for key in REQUIRED_COLUMNS):
                raise HTTPException(422, f"CSV row {line} has an unexpected number of columns.")
            if len(records) >= MAX_ROWS:
                raise HTTPException(422, "Upload up to 100 rows per batch.")
            payee_type = TABLE_TYPES.get(row["target_table"].strip())
            if not payee_type:
                raise HTTPException(422, f"CSV row {line} has an unsupported target table.")
            try:
                payee_id = str(UUID(row["matched_id"].strip()))
            except ValueError as exc:
                raise HTTPException(422, f"CSV row {line} requires a matched payee ID.") from exc
            if (payee_type, payee_id) in seen:
                raise HTTPException(422, f"CSV row {line} repeats a payee.")
            seen.add((payee_type, payee_id))
            raw = row["tax_id"].strip()
            tin = normalize_tin(raw)
            if not re.fullmatch(r"[0-9 -]+", raw) or len(tin) != 9:
                raise HTTPException(422, f"CSV row {line} requires a nine-digit tax ID.")
            w9 = row["w9_received"].strip().lower()
            if w9 not in ("", "1", "true", "yes", "0", "false", "no"):
                raise HTTPException(422, f"CSV row {line} has an invalid W-9 status.")
            records.append({"row": line, "payee_type": payee_type, "payee_id": payee_id,
                            "tin": tin, "w9_received": w9 in ("", "1", "true", "yes")})
    except csv.Error as exc:
        raise HTTPException(422, "The file is not a valid CSV.") from exc
    if not records:
        raise HTTPException(422, "The CSV has no payee rows.")
    return records


def preview_signature(key, actor, records, versions):
    data = json.dumps(["prs-tax-bulk-preview-v1", actor, records, versions], sort_keys=True, separators=(",", ":")).encode()
    return hmac.digest(key.encode(), data, "sha256").hex()
