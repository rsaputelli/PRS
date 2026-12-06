FROM node:24-bookworm-slim AS frontend
WORKDIR /app
COPY browser_pilot/build.mjs browser_pilot/schedule.ts ./browser_pilot/
RUN mkdir -p browser_pilot/static && node browser_pilot/build.mjs

FROM python:3.12-slim-bookworm
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=10000
COPY browser_pilot/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY browser_pilot/*.py ./browser_pilot/
COPY browser_pilot/static/ ./browser_pilot/static/
COPY --from=frontend /app/browser_pilot/static/schedule.js ./browser_pilot/static/
COPY tools/contracts.py tools/contract_generate.py ./tools/
COPY lib/calendar_utils.py lib/tax_crypto.py ./lib/
COPY assets/prs_logo.png assets/PRS_Contract_Template_Full_Modernized_v2.docx ./assets/
USER 10001:10001
EXPOSE 10000
CMD ["sh", "-c", "exec uvicorn browser_pilot.api:app --host 0.0.0.0 --port \"$PORT\""]
