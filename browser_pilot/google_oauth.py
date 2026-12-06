"""Load Google credentials for the PRS pilot and provision them by local consent."""
import argparse
import os
from pathlib import Path

from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build

CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events"
GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send"
EMAIL_SCOPE = "https://www.googleapis.com/auth/userinfo.email"
PRS_GOOGLE_ACCOUNT = "prsbandinfo@gmail.com"


def google_service(api, version, credential_path, scope):
    credentials = Credentials.from_authorized_user_file(credential_path, scopes=[scope])
    return build(api, version, credentials=credentials, cache_discovery=False)


def main():
    from google_auth_oauthlib.flow import InstalledAppFlow

    parser = argparse.ArgumentParser(description="Authorize the PRS pilot using a Google desktop OAuth client.")
    parser.add_argument("--client", required=True, type=Path, help="Downloaded desktop OAuth client JSON")
    parser.add_argument("--output", required=True, type=Path, help="New protected credentials file outside the repository")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("The output file already exists. Choose a new file.")
    scopes = [CALENDAR_SCOPE, GMAIL_SCOPE, EMAIL_SCOPE, "openid"]
    flow = InstalledAppFlow.from_client_secrets_file(
        str(args.client), scopes=scopes, autogenerate_code_verifier=True
    )
    credentials = flow.run_local_server(host="127.0.0.1", port=0, prompt="consent", login_hint=PRS_GOOGLE_ACCOUNT)
    profile = build("oauth2", "v2", credentials=credentials, cache_discovery=False).userinfo().get().execute()
    if profile.get("email", "").lower() != PRS_GOOGLE_ACCOUNT or not profile.get("verified_email"):
        parser.error("The authorized account must be the verified PRS band account.")
    granted = credentials.granted_scopes or credentials.scopes or ()
    if not credentials.refresh_token or not {CALENDAR_SCOPE, GMAIL_SCOPE}.issubset(granted):
        parser.error("Google did not grant offline calendar and Gmail access.")
    fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as output:
        output.write(credentials.to_json(strip=["token", "expiry"]))
    print("PRS authorization saved to the protected credentials file.")


if __name__ == "__main__":
    main()
