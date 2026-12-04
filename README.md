# IAM Projection Studio website (prototype)

Prototype, not for client use until Information Security and Compliance approve it.

A small web server that puts the Studio behind a username and password and saves each
person's work (their clients, intake answers and proposals) in a database instead of
only in their browser.

## What it does
- **Sign-in.** Accounts are created by an admin (no self sign-up). Passwords are hashed
  (scrypt), at least 12 characters, and a temporary password must be changed at first sign-in.
- **Lockouts.** 5 wrong passwords locks an account for 15 minutes; 20 failures from one
  network blocks it for 15 minutes.
- **Sessions.** Signed out after 30 minutes idle or 10 hours total. Cookie is HttpOnly,
  Secure, SameSite=Strict. Every form and save carries an anti-forgery token.
- **Saved work.** Stored per user, encrypted with AES-256-GCM using `DATA_KEY`.
  Nothing is left in the browser after the page closes or the person signs out.
- **Admin page** (`/admin`): add users, reset passwords, disable accounts, and see the
  last 100 sign-ins, failures and account changes.
- **No outside code.** Node.js built-ins only, no npm packages, and the page loads
  nothing from other sites (strict Content-Security-Policy).

## The Studio page is not copied into the code
`server.js` serves `studio/projection-studio-standalone.html`, the same standalone file
First Citizens technology receives, and adds the account bar and save script as it
sends the page. To publish a Studio update, copy the new standalone file into `studio/`
(`npm run update-studio`) and redeploy. Every copy stays the same.

## Run locally
    DATA_KEY=<40+ random characters> ADMIN_USERNAME=admin ADMIN_PASSWORD=<12+ chars> \
    INSECURE_COOKIE=1 npm start      # then open http://localhost:8080

## Settings
| Variable | Purpose |
|---|---|
| `DATA_KEY` | Required. Long random secret that encrypts saved work. Losing it makes saved work unreadable. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_DISPLAY` | Creates the first admin on first start only. |
| `SITE_NAME` | Name shown on sign-in, tab title and account bar (default "Institutional Enterprise Risk & Financial Consulting"). |
| `ADMIN_RESET=1` | Recovery: at startup, resets the `ADMIN_USERNAME` account to `ADMIN_PASSWORD` (must change at sign-in), unlocks it, keeps saved work. Runs once per password value, so it is safe to leave set; to reset again, change `ADMIN_PASSWORD`. |
| `DATA_DIR` | Where the database lives (`/data` in Docker). Must be a persistent disk. |
| `STUDIO_FILE` | Path to the Studio page (default `studio/projection-studio-standalone.html`). |
| `SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS` | Default 30 and 10. |
| `TRUST_PROXY=1` | Use the host's forwarded client IP (set in Docker). |
| `INSECURE_COOKIE=1` | Local http testing only. Never in production. |

## Deploy on Render
`render.yaml` defines one web service (Docker, Starter plan) with a 1 GB persistent disk
at `/data`. Render provides HTTPS, generates `DATA_KEY`, and snapshots the disk daily.
In Render: New > Blueprint > pick this repository > enter `ADMIN_USERNAME`,
`ADMIN_PASSWORD`, `ADMIN_DISPLAY` > Apply.

## Test organizations
`testorgs/` holds saved-client files for real organizations built only from public filings
(audits, 10-Ks, ACFRs). Each name is marked TEST. Andy Johnson approved them for the website on
2026-12-03 ("All of the data you found is publicly available and they are not my clients").
Signed-in users see a "Load test organizations" button that adds them to their own client list
(existing clients are never changed). They are not part of the Studio build. To update, replace
the files and redeploy.

## Needs sign-off before real client data
1. Information Security: outside hosting of client financials, vendor review of the host
   (Render publishes a SOC 2 Type II report), data location (US, Virginia).
2. Information Security: no multi-factor sign-in or bank single sign-on yet. Likely required;
   can be added (authenticator app codes, or Microsoft Entra ID sign-in).
3. Compliance / records: retention and deletion of client data and the activity log.
4. Model risk: the Studio's calculations and placeholder market assumptions.
5. Ownership: who holds the hosting account, the `DATA_KEY`, and admin rights.

## Known limits
- Same account open in two tabs: the last save wins.
- One server with SQLite on a disk: fine for a team; not built for high availability.
