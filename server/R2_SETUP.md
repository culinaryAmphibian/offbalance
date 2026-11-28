# Local result delivery and Cloudflare R2

The API defaults to Cloudflare R2. Supply the private bucket settings and
credentials on the server through `server/.env.r2.local` or its environment.
Once those are available, the server starts without a storage flag. Startup
fails with a configuration error if the default R2 backend lacks credentials.
Select `RESULT_STORAGE=local` to store files under `server/.local/results` or
`RESULT_STORAGE=off` to disable result storage.

## Run locally

From `server/`:

```sh
npm ci
npm run storage:check
```

The check writes a tiny synthetic object to the configured backend, reads it
back and deletes it. For an offline check, run
`RESULT_STORAGE=local npm run storage:check`. To start the full app, follow
the existing README's MongoDB, local certificate and frontend instructions.
`CHAIN=off` permits testing authenticated delivery without claiming blockchain
consensus, payment or a verified on-chain receipt.

## Docker host and remote providers

The shared Docker **host** owns result storage. Remote provider clients and buyer
frontends use its authenticated API and do not need R2 credentials. On the host,
configure the private file before starting or recreating the server:

```sh
# From the repository root, on the host machine:
python3 server/scripts/configure-r2.py
docker compose --profile host up --build
docker compose --profile host exec server npm run storage:check
```

Set `HOST_ADDRESS` in the root `.env` as described in the root README. Docker
Compose 2.24 or later loads the optional `server/.env.r2.local` only into the
server. The server image excludes private `.env*` files. The container listens on
all its interfaces so the frontend and remote providers can reach the published
HTTPS port. Named `results` and `result-usage` volumes retain local artifacts and
R2 usage reservations when the server container is recreated. Do not remove the
usage volume to reset a cost limit. For offline host development, run
`RESULT_STORAGE=local docker compose --profile host up --build`.

## Configure server credentials

1. Sign into the Cloudflare dashboard. Open **Storage & databases > R2 Object
   Storage**. The account owner must complete subscription/terms acceptance.
2. Create a dedicated bucket named `offbalance-results`, using **Standard**
   storage. Leave public access, the `r2.dev` URL and custom domains disabled.
3. Add an object lifecycle rule that deletes objects after 30 days. The API
   independently stops serving an artifact after its recorded 30-day retention
   deadline. API expiry alone does not physically remove stored objects.
4. Under R2 API tokens, prepare an S3 token with **Object Read & Write** access
   restricted to this bucket. Avoid account administration permissions. Complete
   token creation yourself, and keep the displayed S3 Access Key ID and Secret
   Access Key private. A regular Cloudflare bearer API token is not an S3 secret.
5. In an interactive terminal, run the following from `server/`:

   ```sh
   npm run storage:configure
   npm run storage:check
   ```

The configurator hides both credentials while typing and writes only
`server/.env.r2.local`, which Git ignores, with permissions `0600`. Do not paste
secrets into chat, command arguments, tracked examples, screenshots, `dev.env`,
provider manifests, or any `VITE_*` variable. No SDK error details or secret
values are printed by the storage adapter or check. `npm start` reads `.env`
then `.env.r2.local`. An existing R2 credential file still works. To let the
default apply, remove any old `RESULT_STORAGE=local` assignment from the server
environment or `.env`. Restart the server after updating its configuration.

To return to local storage, start with `RESULT_STORAGE=local` in the process
environment. Plan a backend change before running jobs, or migrate the
corresponding objects first so the new backend can serve existing results.

## Free allowance and local limits

R2 has usage-based overages, not a hard-capped free subscription. Cloudflare
budget alerts notify you but do not stop usage. A $1 alert is not a $1 maximum
bill. See [R2 pricing](https://developers.cloudflare.com/r2/pricing/) and
[budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/).

This application's conservative limits are:

| Limit | Value |
|---|---:|
| Uncompressed archive size | 25 MiB |
| Archive entries | 1,000 |
| Lifetime R2 uploaded-byte reservations | 1,000,000,000 bytes |
| R2 upload attempts per UTC calendar month | 1,000 |
| R2 download attempts per UTC calendar month | 10,000 |

Reservations are persisted **before** sending requests. Failed requests count;
automatic SDK retries are disabled. Deleting an object does not reclaim the
lifetime upload budget. The private usage ledger is
`server/.local/r2-usage.json`; do not delete, replace or reset it to bypass a
limit. A stale `.lock` after a crash stops requests until its ownership and
usage are reconciled. Keep one coordinator and one ledger for this application.

These limits cover this process's S3 calls, not other applications, dashboard
activity, other buckets, stolen credentials, a different ledger or existing
account usage. They are safeguards, not a Cloudflare account spending cap.

## Delivery protocol

Providers send an authenticated `POST /provider/results/:jobId` with an
uncompressed `application/x-tar` body and `X-Result-Hash` containing the SHA256
directory digest already used by `RunManager.hash_dir`. No cloud credentials
are needed on a provider or in a browser.

The API checks assignment and delivery phase, safely parses files and relative
symlinks without extracting them, and recomputes the directory digest. In chain
mode it additionally requires the provider's revealed, winning on-chain output
hash to equal `keccak256(directoryDigest)`. Only verified bytes are stored.
Metadata-only `hash`/`location` submissions are rejected.

Milestone 4 acknowledges delivery off-chain: its contract has no `verifyReceipt`
function. The server checks the winning commitment, stores the archive and
returns `receiptMode: "offchain"` with `contentVerified: true`; it does not claim
an on-chain receipt. The UI labels this "Verified by coordinator". Contracts
whose ABI includes `verifyReceipt` retain that acknowledgement path; HTTP `202`
means its receipt is pending, and an identical upload can retry it without
storing another object. The provider sends results on the delivery-phase event
using output retained in memory for its current run. Local mode never fabricates
a verified chain receipt. The buyer downloads a retained verified archive from authenticated
`GET /jobs/:jobId/result`; other accounts receive `403`. Storage keys stay on the
server. Legacy metadata-only records are not downloadable artifacts.

## Verification

```sh
npm run typecheck
npm run test:storage
MONGODB_URI=mongodb://127.0.0.1:27017 npm run test:storage
```

The R2 unit tests use injected fake clients; they do not contact Cloudflare.
Database tests create and remove isolated test databases. Only an explicit
connection check using configured R2 credentials exercises the real service.
