# JanSuvidha

JanSuvidha is a React-based frontend for discovering government scheme
information in one place.

## Current features

- Search and filter the database-backed scheme catalogue by name, category, or
  Hindi keywords, with paginated API results.
- Filter schemes by State/UT; Central schemes remain visible alongside the
  selected region's records.
- Display the official eligibility source, last verification date, validity
  date, and lifecycle status for each scheme. Missing verification data is
  shown as unverified rather than guessed.
- Get suggested schemes from the finder. Suggestions are not an official
  eligibility decision; age, annual family income, State/UT, district,
  occupation, gender, and family category are compared only with criteria
  recorded for a scheme. Answers are used for that request and are not saved.
  Always confirm requirements on the official scheme portal.
- Register, log in, and save profile details to a local SQLite database.
- Save schemes to an account and maintain a private application tracker with
  reference numbers, application dates, a personal document checklist, status
  history, and in-app reminders.
- Let promoted administrators add, edit, archive, and restore catalogue entries.

The application tracker is for personal records only. Its document checklist
does not define official scheme requirements. Reminders appear in the signed-in
dashboard when due; they are not email, SMS, or push notifications. JanSuvidha
does not submit applications to government departments or receive official
application status updates.

The in-app catalogue is curated, not exhaustive, and scheme details can change.
The official [myScheme portal](https://www.myscheme.gov.in/) reports more than
4,700 Central and State/UT schemes and is the best place to search for the full,
current directory. JanSuvidha does not yet catalogue state, UT, or local
programmes directly.

## Run locally

```bash
npm install
npm run dev
```

Open the Vite URL printed in the terminal. The development command starts the
React app and local API together. It requires Node.js 22.13 or newer.

User records, password hashes, profile fields, and sessions are stored in the
local SQLite database at `data/jansuvidha.sqlite`. Passwords are hashed with
Node's scrypt; only a hash of the random session token is stored in SQLite, and
the browser receives an HttpOnly, SameSite=Lax session cookie. Authentication
and feedback submissions are rate limited, and browser write requests are
checked for cross-origin submissions. API request bodies are size limited and
validated server-side; SQL access uses prepared statements.

Create a consistent SQLite snapshot with:

```bash
npm run db:backup
```

Backups are written beside the database in a `backups` folder, excluded from
version control, and created with restrictive POSIX permissions. On Windows,
the folder inherits its parent directory's NTFS permissions; keep the database
and backups accessible only to the account that runs JanSuvidha. Backups contain
personal data and are not encrypted, so protect any copies separately.

The app does not require API keys or a static session secret. `JANSUVIDHA_DB_PATH`
is a database location setting, not a credential. Do not put credentials in
source code or commit `.env` files. The local setup is intended for development,
not public production use; deploying real user data requires managed TLS,
protected storage, encrypted backups, monitoring, and an operational recovery
plan.

API overview:

- `GET /api/schemes?q=&category=&audience=&region=&limit=&offset=` and
  `GET /api/schemes/:id` provide the public catalogue.
- `GET /api/eligibility/options` and `POST /api/eligibility/matches` power the
  eligibility finder.
- `/api/auth/register`, `/api/auth/login`, `/api/auth/logout`, and
  `/api/auth/me` handle accounts and sessions.
- `POST /api/feedback` accepts validated, rate-limited feedback.
- `GET`/`PATCH /api/profile` read and update the signed-in user's profile.
- `GET`/`POST /api/saved-schemes` and
  `DELETE /api/saved-schemes/:schemeId` manage personal saved schemes.
- `GET /api/applications` and `POST /api/applications` list and create personal
  tracker entries, including application/reference numbers, application dates,
  document checklist items, reminder dates, and a server-maintained status
  timeline; `PATCH /api/applications/:id` updates an entry and records status
  changes, while `DELETE /api/applications/:id` removes one.
- Protected `GET`/`POST /api/admin/schemes` and
  `PATCH`/`DELETE /api/admin/schemes/:id` manage the catalogue. Delete archives
  a scheme so existing tracker history is retained.

The curated catalogue is seeded from `shared/schemes.js` without overwriting
existing database records.
State and UT fields are available for the catalogue, but the curated data is
still incomplete. Add only entries checked against official government
sources; the myScheme directory remains the current all-India reference.

To grant administrator access, first create a normal account, then run this
command from the project directory:

```bash
npm run admin:set-role -- account@example.com admin
```

Use `user` instead of `admin` to revoke the role. The account must sign out and
back in for the updated role to appear in the session. This command is a local
operator tool; there is no public admin signup.

Run backend integration tests with `npm test`. Create a production build with
`npm run build`, then serve it with `npm start`.
The local database is intended for development and is excluded from version
control. Do not use this local setup to store real user data in production.
