"""Adapt the existing private contract renderer to the browser's request-scoped reads."""
from pathlib import Path

from fastapi import HTTPException
from tools.contract_generate import render_contract_docx
from tools.contracts import ASSETS_DIR, ContractContextError, build_private_contract_context


class ContractReadResult(dict):
    @property
    def data(self):
        return self["data"]

    def __repr__(self):
        # The shared context builder logs repr() of its responses.
        return "<contract data omitted>"


class ContractQuery:
    def __init__(self, read, table):
        self.read = read
        self.table = table
        self.params = {}

    def select(self, fields):
        self.params["select"] = fields
        return self

    def eq(self, key, value):
        self.params[key] = f"eq.{value}"
        return self

    def order(self, key):
        self.params["order"] = f"{key}.asc"
        return self

    def single(self):
        self.params["limit"] = 1
        return self

    def execute(self):
        result = self.read(self.table, **self.params)
        if self.params.get("limit") == 1:
            result = result[0] if result else {}
        return ContractReadResult(data=result)


class ContractReader:
    def __init__(self, read):
        self.read = read

    def table(self, table):
        return ContractQuery(self.read, table)


def render_draft(gig_id, read):
    if not read("gigs_private", select="gig_id", gig_id=f"eq.{gig_id}", limit=1):
        raise HTTPException(404, "Private gig not found.")
    try:
        context = build_private_contract_context(ContractReader(read), gig_id)
    except ContractContextError as exc:
        raise HTTPException(422, "The private gig does not have enough information for a contract draft.") from exc
    context.pop("signature_image_path", None)
    template = ASSETS_DIR / "PRS_Contract_Template_Full_Modernized_v2.docx"
    try:
        document = Path(render_contract_docx(context, template))
        try:
            return document.read_bytes()
        finally:
            document.unlink(missing_ok=True)
    except Exception as exc:
        raise HTTPException(500, "The contract draft could not be generated.") from exc
