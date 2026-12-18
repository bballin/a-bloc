# A Bloc

A Bloc assigns gear to your activities based on the sensors recorded in
the original FIT file. For example, you can map a power meter's ANT+ ID to a
piece of Strava gear and have the app tag matching rides.

## How it works

Strava's public API does not expose the original FIT file for an activity or
the individual sensors recorded in it. A Bloc gets the FIT file from
Garmin Connect, Wahoo, Hammerhead, COROS or a Strava web session, parses it
locally, then matches the discovered sensor keys to your gear mappings.

You can process activities in four ways:

- **Webhook:** Strava notifies the app about new activities. The app records
  the event in its database, acknowledges it, and a background worker checks
  each connected original-file source for an activity with the same start
  time, parses the FIT file, then applies a matching gear mapping. If every
  connected source answers but none has the activity yet (for example, the
  device has not finished syncing), the job is retried. Failed jobs
  are retried up to three times, and jobs interrupted by a restart resume on
  the next start. Gear and segment-count jobs run in separate lanes, so a
  slow FIT-file fetch never delays segment-count updates, which only need
  Strava.
- **Sync or Set bike button:** Run the same matching process on demand from
  the **Bike Fit** page.

## Project layout

- `src/server.js` — process startup, webhook worker, graceful shutdown.
- `src/app.js` — Express app; routes live in `src/routes/` by feature.
- `src/config.js` — the only place environment variables are read and validated.
- `src/db.js`, `src/migrations.js` — SQLite connection and versioned schema.
- `src/store/` — table access; together with `settings.js`,
  `session-store.js` and `webhook-queue.js`, the only modules that contain SQL.
- `src/webhook-queue.js` — durable queue for Strava webhook work.
- `src/strava.js`, `src/garmin.js`, `src/wahoo.js`, `src/hammerhead.js`,
  `src/coros.js`, `src/strava-web.js`, `src/sync.js` — external services and
  the FIT-to-gear pipeline; `src/original-file.js` holds helpers shared by the
  original-file sources.
- `public/` — static front end; `common.js` holds the shared `api()` and
  `escapeHtml()` helpers.
- `relay/garmin-relay.js` — optional, separately run Garmin login relay (reads
  its own environment variables); see [Garmin login relay](#garmin-login-relay).
- `test/` — `node:test` suites (`npm test`).

## Run locally

1. Create an API application at <https://www.strava.com/settings/api>. Set its
   **Authorization Callback Domain** to `localhost`. A separate Strava API app
   for local development is recommended so its callback domain can differ from
   the production app.
2. Copy `.env.example` to `.env`. Set `STRAVA_CLIENT_ID`,
   `STRAVA_CLIENT_SECRET`, and a long random `SESSION_SECRET` (at least 16
   characters). Set a separate random `STRAVA_WEBHOOK_VERIFY_TOKEN`.
3. Install dependencies (Node.js 20 or newer) and start the app:

   ```sh
   npm install
   npm start
   ```

4. Open <http://localhost:3000> and choose **Connect with Strava**.

The signed-in header shows your Strava profile photo in a circular badge after
your name, with initials when no photo is available. Existing accounts load
their photo automatically the next time they open the app.

The app listens on `0.0.0.0` and uses the `PORT` environment variable when
provided (default `3000`). Without `SESSION_SECRET` the app starts with an
insecure development secret and cannot store credentials; in production
(Railway or `NODE_ENV=production`) it refuses to start.

Run the tests with `npm test` (Node's built-in test runner; each test file uses
a throwaway database).

## Deploy to Railway

1. Create a Railway project from this repository and use its Node builder. It
   installs dependencies from `package-lock.json` during the build.
2. Set the Railway **Start Command** to:

   ```sh
   bash start.sh
   ```

   The script only starts Node (with `exec`, so Railway's termination signal
   reaches the app process); it does not install dependencies. Railway's Node
   builder detects `package.json` and installs them during the build. If your
   service has a custom build setup that skips dependency installation, set its
   **Build Command** to `npm ci --omit=dev`. You can also set the **Start
   Command** to `node src/server.js` instead of using the script.
3. Add the production values below under the Railway service's
   **Variables**. Keep any local notes of these values in an untracked file
   such as `.env.railway.example` (ignored by git). Use the production Strava
   API app's credentials and generate production-only secrets:
   - `STRAVA_CLIENT_ID`
   - `STRAVA_CLIENT_SECRET`
   - `SESSION_SECRET` — a long random value of at least 16 characters. Keep it
     stable across deploys; it is used to encrypt stored credentials.
   - `APP_BASE_URL` — the public HTTPS URL for the Railway service, for example
     `https://your-app.up.railway.app` (no trailing slash).
   - `STRAVA_WEBHOOK_VERIFY_TOKEN` — a separate random value for Strava webhook
     verification.
   - `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` — set to `15`. Railway sends
     `SIGTERM` to the old deployment and, by default, waits **0 seconds**
     before sending `SIGKILL`, which kills the app before it can finish
     in-flight requests and close the database. With a drain window, the app
     stops accepting connections, waits for pending requests and the running
     webhook job, closes SQLite, and exits; it gives itself the drain window
     minus 2 seconds. A webhook job still running at the deadline stays in the
     database and is retried by the next deployment. The app logs a startup
     warning on Railway when this variable is missing.
   Do not set `PORT` manually; Railway provides it at runtime.
4. In your Strava API application's settings, set **Authorization Callback
   Domain** to the hostname from `APP_BASE_URL`, without `https://` or a path.
   For example, use `your-app.up.railway.app`.
5. Add a Railway **Volume** to the service and note its mount path. Railway
   provides that path in `RAILWAY_VOLUME_MOUNT_PATH`; the app stores
   `app.db` directly in the volume. If you choose `/app/data`, the database
   will be `/app/data/app.db`. If the Railway variable is unavailable, set
   `APP_DATA_DIR` to the volume's mount path. The volume keeps athlete tokens,
   mappings, settings, processing history, and login sessions across deploys.
   The Strava connection and app login are retained across redeploys as long
   as the volume is mounted and `SESSION_SECRET` stays unchanged. The app login
   cookie lasts up to 30 days. The app warns at startup if it detects Railway
   without a configured volume path; data written to the container filesystem
   can be lost when Railway replaces it.
6. Deploy, open the public app URL, and connect your Strava account.

Production requires an HTTPS `APP_BASE_URL`. HTTP page requests redirect to
that address; HTTP submissions are rejected rather than replaying passwords.
Session cookies are Secure and HTTPS responses enable HSTS. The app trusts
one TLS-terminating reverse proxy (as on Railway); keep the Node port private
and ensure that proxy sets `X-Forwarded-Proto` itself.

The browser's "connection is not secure" password-field warning concerns the
page URL, not the server-to-server Garmin relay connection. Open the app using
its valid HTTPS URL. Local development still allows HTTP; if you want to enter
passwords locally without that warning, serve the app through a trusted HTTPS
endpoint as well (for example, a separate Tailscale Serve endpoint). Do not
disable browser warnings or bypass certificate validation.

Railway provides `PORT`; the app binds to `0.0.0.0` and uses that port
automatically. To use Strava webhooks, create the subscription from the app
after deployment. Strava requires a public HTTPS callback URL, and permits one
webhook subscription per API application. Keep the local and Railway values
separate: in particular, use the Railway HTTPS URL and production Strava
credentials in Railway, and `http://localhost:3000` with local credentials in
your local `.env`. If you reuse one Strava API app, its Authorization Callback
Domain must be changed when switching environments.

### Garmin login relay

Garmin's sign-in page (`sso.garmin.com`) sits behind Cloudflare, which
rate-limits or blocks logins from cloud-provider IP addresses such as
Railway's. Each failed attempt can extend Garmin's lockout. Only the initial
login needs that page: afterwards the app uses the resulting OAuth tokens
against `connectapi.garmin.com`, renewing the OAuth2 token with the long-lived
OAuth1 token.

The relay is a small service that performs just the Garmin login from a
machine on a residential connection (for example a home PC or Raspberry Pi)
and returns the OAuth tokens to the hosted app, which stores them encrypted
as usual. Users still enter their Garmin email and password in the hosted
app; nothing is copied by hand.

1. On the home machine, clone this repository, run `npm ci --omit=dev`, and
   create a `.env` containing a long random `GARMIN_RELAY_SECRET` (at least 32
   characters). Optionally set `GARMIN_RELAY_PORT` (default `8787`) and
   `GARMIN_RELAY_HOST` (default `127.0.0.1`).
2. Start it with `npm run garmin-relay` and keep it running (for example as a
   Windows scheduled task or a systemd service).
3. Publish it over HTTPS without opening a router port, for example with a
   named [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
   or [Tailscale Funnel](https://tailscale.com/kb/1223/funnel), pointing at
   `http://127.0.0.1:8787`. Use a stable hostname; quick tunnels change URL on
   every restart.
4. In Railway, set `GARMIN_RELAY_URL` to the public HTTPS URL and
   `GARMIN_RELAY_SECRET` to the same secret. The app refuses to start if the
   URL is not HTTPS (plain HTTP is only accepted for `localhost`) or the secret
   is too short.

With the relay configured, every new Garmin login goes through it. Token
renewals are tried directly from the server first and fall back to the relay
if Garmin rejects them, so the relay only has to be online when a user
connects or a renewal is blocked. The relay requires the shared secret on
every request, runs logins one at a time at least five seconds apart, and
stops contacting Garmin for 24 hours after a rate limit (the hosted app
applies its own pause too).

The Garmin configuration panel checks the relay's authenticated `/health`
endpoint with a five-second timeout and rechecks every 30 seconds. If the
relay is unreachable, rejects authentication, or returns an invalid response,
it shows "Garmin login configuration is temporarily offline" and disables
credential editing, Save, and Test login until the relay recovers. Existing
stored connections are not removed. An online relay's cooldown is displayed
separately and still prevents login attempts. Health checks never attempt a
Garmin login; an online relay does not guarantee Garmin will accept a login.
Without a configured relay, the panel identifies the direct connection mode
rather than claiming to have checked Garmin itself.

Trade-offs to be aware of: users' Garmin passwords pass through the relay
machine (it does not store or log them), every user's login shares your home
IP address, so a large number of new logins can still be rate-limited, and
the login remains an unofficial interface. For a public service, Garmin's
official [Connect Developer Program](https://developer.garmin.com/gc-developer-program/)
avoids handling passwords entirely.

## Strava permissions

The app requests these scopes:

```text
read, read_all, activity:read_all, activity:write, profile:read_all, profile:write
```

`read_all` lets the Routes page list your private routes as well as public ones.
If you connected before granting this scope, disconnect and connect again to
authorize it.

`profile:write` is used by the Segmentation page to star and unstar segments. If
you connected before granting this scope, disconnect and connect again to
authorize it.

## Getting original FIT files

Connect one or more sources under **Configure → Original Activity File**. For
each Strava activity, the app checks every connected source for an activity
that started within five minutes of the Strava start time and uses the first
FIT file it finds. The source that matches the Strava activity's recording
device (its `device_name`, such as "Wahoo ELEMNT BOLT" or "Hammerhead Karoo")
is checked first; the others follow in this order:

1. **Garmin Connect** uses the
   [`garmin-connect`](https://www.npmjs.com/package/garmin-connect) library.
   Provide your Garmin email and password. If Garmin rate-limits a login, new
   Garmin logins are paused globally until the cooldown expires; existing
   cached OAuth tokens remain usable. Garmin usually blocks logins from cloud
   servers, so hosted deployments should use the
   [Garmin login relay](#garmin-login-relay).
2. **Wahoo** uses Wahoo's official
   [Cloud API](https://cloud-api.wahooligan.com/). The server operator
   registers an app at <https://developers.wahooligan.com>, sets its redirect
   URI to `{APP_BASE_URL}/auth/wahoo/callback`, and sets `WAHOO_CLIENT_ID` and
   `WAHOO_CLIENT_SECRET`. Each user then chooses **Connect Wahoo** and
   approves access (`user_read workouts_read offline_data`). Tokens are
   refreshed only when needed, because Wahoo limits unrevoked tokens per
   user. Wahoo sandbox apps are limited to 25 requests per 5 minutes and 250
   per day; each lookup uses one or two requests. **Disconnect** revokes the
   app's access at Wahoo.
3. **Hammerhead** uses your Hammerhead dashboard email and password (the same
   login as <https://dashboard.hammerhead.io>). Access and refresh tokens are
   cached and renewed automatically.
4. **COROS** uses your COROS Training Hub email and password (the same login
   as <https://t.coros.com>). COROS only offers its official API to approved
   partners, so this uses the Training Hub web API. The account's region is
   detected at login.
5. **Strava web session** downloads
   `https://www.strava.com/activities/{id}/export_original` using a logged-in
   session cookie. Email/password login is also available, but Strava's
   Cloudflare and CAPTCHA protections may block it.

Credentials and cached tokens are encrypted at rest using a key derived from
`SESSION_SECRET`. Sources that are not configured are skipped. If a source
cannot provide a FIT file, the app tries the next one. If none succeed, the
activity is recorded as `no_fit` and skipped; you can still upload its FIT file
manually.

To configure a Strava web session:

1. Log in at <https://www.strava.com>.
2. Open your browser's developer tools and go to **Application/Storage →
   Cookies → https://www.strava.com**.
3. Copy the `_strava4_session` cookie value into the Strava-web settings card.
   The app accepts the value with or without the `_strava4_session=` prefix.
   The cookie eventually expires and must be replaced when authentication
   errors occur.

## Bike Fit: gear mappings and updates

On the **Bike Fit** page, select **Add mapping** and choose where to find the
sensor:

- **Recent ride:** lists the 10 most recent activities across your Garmin,
  Wahoo, COROS and Hammerhead connections, so you don't need to download a
  FIT file yourself.
- **Upload FIT:** reads the sensors from a file you provide.
- **Enter key:** takes a sensor key you type.

Select a sensor, then choose its bike and save. Saving a key that is already
mapped asks before replacing it. Map sensors that stay on one bike; head units
and heart rate straps usually move between bikes. Keys have the form
`manufacturer:product_or_devicetype:antDeviceNumber`, normalized to lowercase.
For example: `garmin:vector_3:12345`, `quarq:dzero:67890`, or
`wahoo_fitness:tickr:0`.

When multiple mapped sensors appear in a FIT file, the mapping with the lowest
priority number wins. Ties go to the most recently created mapping.
Use **Edit** beside a mapping's **Delete** button to change its gear, label, or
priority. The sensor key stays fixed; **Cancel** discards unsaved changes.

The **Gear updates** toggle under **Strava Webhook** in **Configure** is enabled by default to process
new activities automatically; changes save immediately. You can disable it; explicit opt-outs are preserved.
The status line on **Bike Fit** shows whether a file source, gear updates and
the webhook subscription are set up.

Automatic updates, **Sync** and **Set bike** all replace an activity's existing
gear when a mapping matches, because Strava normally assigns default gear. This
includes gear you changed by hand. Activities without a match or a FIT file
keep their gear.

**Recent Strava Ride Activities** lists only cycling activities (rides, gravel,
mountain bike, e-bike and virtual rides); runs, hikes, workouts and other sports
are skipped everywhere, including by the webhook. **Sync** processes your latest
10 rides; use **Options** to choose up to 30. It downloads a FIT file for each one, so it can take a few minutes. Turn on
**Preview only** to see what Sync or a row's button would set without changing
Strava.

## Segmentation

The **Segmentation** tab lists your starred Strava segments. It can export IDs
as JSON:

```json
{
  "format": "a-bloc-segment-ids",
  "version": 1,
  "exportedAt": "2026-09-06T12:00:00.000Z",
  "segmentIds": [123456, 789012]
}
```

Imports accept this object (including files exported by older versions with
the `strava-extened-segment-ids` format) or a simple array such as
`[123456, 789012]`. Imported IDs are checked against Strava and shown
unchecked; only selected segments are added to your starred list or local
segment database.

Strava has no bulk star/unstar endpoint, so mutations run sequentially, one
request per segment. The app waits one second between requests by default and
retries HTTP 429 responses up to three times, honoring `Retry-After` when
available. Set `SEGMENT_MUTATION_DELAY_MS` to increase the delay; values below
250 ms are raised to 250 ms.

## Segment completion counts

Open **Segments → Activity Signature** and enter up to ten Strava segment IDs. When a new
activity webhook includes one of those segments, the app adds or replaces a
completion-count block in the Strava activity description. Existing
description text is preserved, and webhook retries do not duplicate the
block. Tracked IDs and webhook logs remain in the local database; only the
description block is written to Strava.

Use **Description text** to customise the line written for each completed
segment. Templates use `{variable}` placeholders such as `{segment}`,
`{count}`, `{count_ordinal}`, `{best_time}`, `{time}`, `{pr_rank}`,
`{distance_km}`, `{elevation_m}` and `{grade}`; the page lists every variable
and shows a live preview. Values Strava does not provide are left blank. The
default is `{segment}: {count} {completions}`. The exact block written to each
activity is stored so it is replaced, not duplicated, even after the template
changes.

Recent webhook activity updates automatically while the page is open, showing
deliveries that are queued or being retried as well as finished results. Use
**Refresh** to check and process your latest
Strava activity on demand. The Strava webhook subscription can be created from
**Configure**.

## Data, deployment, and limitations

The SQLite database is stored in `data/app.db`; uploaded files are temporary
and stored in `uploads/`. Back up the database or use persistent storage when
hosting the app. On Railway, mount a volume at `/app/data`. General segment
metadata is cached globally, so when one user fetches a segment, other users
can reuse that cached information; starred segments and segment-count settings
remain per-user.

The schema is versioned with `PRAGMA user_version`. Pending migrations in
`src/migrations.js` run automatically at startup, each in its own transaction.
To change the schema, append a new migration rather than editing an existing
one.

Signed-out visitors can browse the tabs, but every control is disabled until
they connect a Strava account.

Garmin Connect, Hammerhead, COROS and Strava web downloads use unofficial
interfaces and can break when those services change. Garmin MFA is not
supported by the underlying library. Credentials and tokens are encrypted at rest, but anyone
with code execution and access to `SESSION_SECRET` can decrypt them. Use a
unique, private deployment and protect access to its variables and persistent
volume.

`better-sqlite3` is a native Node module. On Windows, its initial installation
may require [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/).
