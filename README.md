# OffBalance

## Repo layout

| Path | What it is |
|---|---|
| `blockchain/` | Hardhat 3 project: the `OffBalance` contract, its tests, and deploy scripts |
| `client/` | Python provider client: benchmarks the machine, listens for contract events, runs jobs in Docker and commits the result hash |
| `client/dev/` | The contract controller: call any `OffBalance` function as any dev account |
| `server/` | TypeScript HTTPS API with MongoDB persistence, plus `dev-server.ts`, a mock of the routes the client calls |
| `frontend/` | React dashboard |
| `dev.env` | Fixed local-dev addresses and private keys, shared by every part of the app |

## Prerequisites

- Node.js 22+ (Hardhat 3 requirement), then `cd blockchain && npm install`
- Python 3.12 with a venv in `client/.venv`:
  ```bash
  cd client && python3 -m venv .venv && source .venv/bin/activate
  pip install web3 requests docker
  ```
- Docker Engine, which the client uses to run jobs. The `docker` pip package is only a client; it needs the daemon running.
  ```bash
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker $USER     # then log out and back in (or `newgrp docker` in one shell)
  docker run --rm hello-world       # check
  ```
  `Permission denied` on `/var/run/docker.sock` means your shell doesn't have the `docker` group yet. `FileNotFoundError` means the daemon isn't installed or isn't running. Don't run the client with `sudo`; that skips the venv.

## Connected frontend and real backend

The frontend now uses the real server's wallet sign-in, persisted jobs, dashboards,
provider pricing and delivery records. Follow [frontend/README.md](frontend/README.md)
for the two-terminal setup, HTTPS certificate trust and database-only development.

`startup.py --shell` now launches the real HTTPS API instead of the mock. It needs
MongoDB running and the existing Node/Python prerequisites. Each launch creates a
fresh, retained development database to match its newly started local blockchain;
`MONGODB_URI` selects the MongoDB host. The launcher generates the local certificate
before starting Vite and configures trusted HTTPS for the Python client. Once a job is
submitted and matched, the server drives it through every phase to payout by itself
(see [Phase orchestration](#phase-orchestration)).

## Quick start

The simplest path is `python3 startup.py --shell`, which starts the chain, the real server, the frontend and a client. Set up [server R2 credentials](server/R2_SETUP.md) first, or prefix the launcher with `RESULT_STORAGE=local` for offline result storage. To drive the contract by hand instead, playing the buyer yourself:

```bash
# 1. Fresh chain + deploy (restart it after any contract change)
cd blockchain && npm run dev

# 2. Real server: matches providers and drives every phase (needs MongoDB)
cd server && npm run seed && SERVER_PRIVATE_KEY=<from dev.env> npm start

# 3. Provider client
cd client && python3 main.py --dev

# 4. Call contract functions as any account
cd client && python3 dev/contract_controller.py
offbalance> submitJob 100 2 3 60 img --value 100     # as buyer: price k quorum executionTime image; escrows the price
```

`server/dev-server.ts` (`npm run dev:mock`) is still there for client development without MongoDB: it answers the three routes the client calls and hands out the deployed `OffBalance` address, but it doesn't match providers or drive phases.

## Multiple machines (`docker compose`)

One machine is the **host** (server, chain, MongoDB, a UI); any number of others are **clients** (a UI and a provider client, both pointing at the host). Each machine needs Docker, a checkout of this repo, and a `.env` in the repo root:

```bash
cp .env.example .env    # then set HOST_ADDRESS to the host's LAN IP (`hostname -I` on the host)
```

Set up [R2 credentials](server/R2_SETUP.md#configure-server-credentials) on the host, or set `RESULT_STORAGE=local` in the host environment for local disk storage.

```bash
# on the host
docker compose --profile host up --build

# on each other machine: starts the UI, then the provider client, which asks for two keys.
# While it waits, sign in at http://localhost:5173, copy the API key, "Authorize provider client",
# copy the session key, and paste both:
docker compose --profile client run --build --rm client

# optional: a provider on the host machine too (same sign-in steps, on the host's UI)
docker compose --profile host run --rm host-client
```

- The host publishes the server on `https://HOST_ADDRESS:5000` and the chain on `http://HOST_ADDRESS:8545`; open both ports on its firewall. MongoDB is not published. Every UI is local: `http://localhost:5173`.
- Clients trust the host's self-signed certificate on first use: `fetch-cert` reads it from the TLS handshake, then all HTTPS is verified against it. The host's certificate names `HOST_ADDRESS`, so it must match the `.env` on every machine.
- The provider client gets the contract address and ABI from the server; client machines need no blockchain checkout or deployment file.
- In MetaMask on every machine, add the network `http://HOST_ADDRESS:8545`, chain ID 31337, and import the key you sign in with (on the dev chain, one of the dev keys in `dev.env`; each machine uses its own). The provider client acts for the wallet that authorized its session key: that wallet sees the machine's benchmark, earns its payouts and collects them.
- Each host start is a fresh chain and a fresh in-memory database: restart the clients after restarting the host.
- The dev keys and API keys in `dev.env` are public. Keep this on a trusted LAN.

Everyday commands (add `-d` to `up` to run in the background):

```bash
docker compose --profile host logs -f server             # follow one service (host)
docker compose --profile host down                       # stop (or --profile client)
docker compose --profile host run --rm --no-deps \
  --entrypoint python host-client dev/contract_controller.py   # contract controller shell, on the host
```

Rebuild after code changes with `up --build`. A contract change also needs a host restart, since the chain is redeployed on every start.

Troubleshooting:

| Symptom | Cause |
|---|---|
| `required variable HOST_ADDRESS is missing a value` | no `.env` with `HOST_ADDRESS` in the repo root |
| client: `Session key … isn't authorized for any wallet` | the key was never authorized, expired, or the host restarted (a fresh chain forgets every key): authorize a new one in Provider Setup |
| client: `The API key belongs to wallet X, but the session key acts for Y` | copy both keys while signed in with the same wallet |
| client: `No input; run the container with -it` | start the provider with `run --rm client`, not `up` |
| `fetch-cert` keeps `waiting for https://HOST_ADDRESS:5000` | host mode isn't up yet, the IP is wrong, or the host firewall blocks port 5000 |
| client fails TLS verification | the host's certificate changed (e.g. renewed after 30 days): restart client mode (`down`, then `up`), which fetches it again |
| `address already in use` on 5000/8545/5173 | something else (e.g. `startup.py`) is using the port |
| provider page shows no benchmark | you're signed in to the UI with a different wallet than the one that authorized the client's session key |

## Local chain (`blockchain/`)

`npm run dev` starts `hardhat node` on `http://127.0.0.1:8545` (chain ID 31337) and runs `scripts/deploy-local.ts`. Ctrl+C stops it. The script refuses to start if port 8545 is already in use.

| Script | Does |
|---|---|
| `npm run dev` | Fresh node + deploy, in one command |
| `npm run chain` | Node only |
| `npm run deploy:local` | Deploy to a node that's already running |
| `npm test` | Contract tests (`hardhat test`) |

### Same keys and addresses on every start

The node creates its 20 accounts from the public Hardhat mnemonic (`test test ... junk`, set in `hardhat.config.ts` under `networks.node`), with 10,000 ETH each. Contract addresses depend only on the deployer and its nonce. So on a **fresh** node, every machine and every restart gets identical accounts and contract addresses. That's why they can be hardcoded in [`dev.env`](dev.env):

| Alias | Account | Role |
|---|---|---|
| `server` | #0 `0xf39F…2266` | Deploys the contracts, so it becomes `OffBalance.server` |
| `buyer` | #1 `0x7099…79C8` | Submits jobs |
| `p1`–`p4` | #2–#5 | Providers (`PROVIDER_N_PRIVATE_KEY`) |

> ⚠️ These keys are public. Anything sent to them on a real network is stolen within seconds. Local use only.

Deploying onto a node that already has transactions shifts the addresses away from `dev.env`; the deploy script prints a warning when that happens. Restart with `npm run dev` to get the canonical ones back.

### Deployment output

The deploy writes `blockchain/deployments/localhost.json`, which is gitignored and regenerated on every deploy:

```json
{ "chainId": 31337, "address": "0x5FbD…", "deployer": "0xf39F…", "abi": [...] }
```

This is the source of truth for the local address and ABI. The servers read the address from it, and the client reads the ABI from it, so both stay correct even when the address has shifted.

## Provider client (`client/`)

```bash
python3 main.py                          # prompts for API key + session key
python3 main.py --dev                    # provider 1, keys from dev.env
python3 main.py --dev --provider 2       # run as provider 2 (start several to simulate many providers)
```

The client always needs a server: it gets the contract address and ABI from `GET /contract_address` and posts its hardware profile (specs plus benchmarks, see [client/README.md](client/README.md#hardware-profile)) to `POST /scores`. Locally that's the real server (`npm start`, port 5000) or the route mock (`npm run dev:mock`). If an older server sends no ABI, the client reads it from `deployments/localhost.json`.

### Credentials

On startup the client asks for two things and keeps them in a `Credentials` object (`client/Credentials.py`) for its lifetime:
- **API key**: shown on the UI's Provider Setup page after signing in with your wallet. The server uses it to identify that wallet.
- **Session key**: created with **Authorize provider client** on the same page. The browser generates the key, the key signs its consent, and your wallet sends `OffBalance.registerSessionKey` with some ETH for the key's gas and stakes. The private key is shown once. The session key signs the client's stake, commit and reveal transactions for your wallet; earnings still go to your wallet, and only your wallet can withdraw them. Authorizing a new key replaces the old one, and the same page can revoke it.

The client asks the contract which wallet the session key acts for (`providerOf`). It refuses to start if the key isn't registered or has expired, and stops if the API key belongs to a different wallet. Commitment salts are derived from the session key, so there's no separate seed.

`--dev` only changes where credentials come from:
- the provider wallet's own key, `PROVIDER_N_PRIVATE_KEY` from `dev.env`, signs directly (the contract lets a wallet act for itself without a session key);
- the API key is `OFFBALANCE_API_KEY` if set, otherwise `dev` for provider 1 and `dev2`–`dev4` for providers 2–4 (seeded by the real server; the mock accepts any token).

Outside `--dev`, the prompts can be skipped with env vars: `OFFBALANCE_API_KEY` and `OFFBALANCE_SESSION_KEY` (`PROVIDER_PRIVATE_KEY` also works). Also: `OFFBALANCE_ADDRESS` (overrides the server's contract address), `OFFBALANCE_SERVER_URL`, `RPC_URL`.

The client polls for new blocks every second. It only sees events from blocks mined **after** it starts, so start the client before firing events.

### Running a job

1. `PROVIDER_SELECTED` for this provider's wallet: the client deposits the stake named in the event (`submitStake`; fixed at assignment from the wallet's reputation), then fetches the job manifest from `GET /jobManifest/:jobId` and prepares `~/.offbalance/jobs/<jobId>/output/`. The server closes staking as soon as every assigned provider has staked (or after 60 s, dropping anyone who didn't).
2. `COMMIT_PHASE_START`: `RunManager` runs the manifest's `image` + `command` in a container, on a background thread. It pulls the image if it's missing.
   - The host output folder is mounted at **`/output`** inside the container. The job must write its result there; stdout is ignored.
   - The container runs as your uid:gid, so the files it writes are yours.
   - Networking is off unless the manifest has an `input_url`.
   - It's killed if it runs past the commit deadline from the event, less a couple of seconds for the commitment to land (`status="timeout"`).
3. On success, `RunManager.hash_dir` hashes the output folder (sha256 over sorted relative paths and file contents; symlinks aren't followed). `BlockchainManager.commit` sends `submitCommitment` with `keccak256(abi.encode(keccak256(resultHash), salt))`; the stake was already deposited. The salt is derived per job from a seed derived from the session key.
4. `REVEAL_PHASE_START`: `BlockchainManager.reveal` sends `submitReveal(jobId, resultHash, salt)`. Only the 32-byte result hash goes on-chain, never the output.

The mock server returns the same manifest for every job: alpine running `echo "result for job N" > /output/result.txt`. Edit it in `server/dev-server.ts`. `npm run dev:mock` doesn't reload on changes, so restart it after editing (or use `node --watch`).

### Contract wrapper

All contract access from the client goes through `ProviderContractWrapper` in [`client/blockchain/Contract.py`](client/blockchain/Contract.py). Nothing else touches `contract.functions` / `contract.events`. web3 resolves those names from the ABI at runtime, so type checkers can't catch a misspelled or missing function; keeping them in one file means there's one place to check against the ABI.

Transactions are signed locally with the session key: build the transaction with `"from": signer.address` and `"nonce": get_transaction_count(...)`, sign, send, then wait for the receipt. The nonce is the account's transaction counter, and each transaction must use the next one. The client only runs one job at a time, so it doesn't need a lock. Nothing else may send from the same key at the same time, though, including the contract controller with `--as p1` or a second client with the same `--provider N`. Otherwise you get "nonce too low".

## Contract controller

[`client/dev/contract_controller.py`](client/dev/contract_controller.py) calls functions on the **real** `OffBalance` on the local node, as any dev account. Its commands are built from the contract's ABI, so every contract function is a command and new or changed functions show up without editing the controller.

```bash
python3 dev/contract_controller.py                          # shell
python3 dev/contract_controller.py submitJob 1 100 3 2 60 img --value 100   # one call, then exit
```

Type the function name and its arguments in contract order:

```
offbalance> functions                      # every function, its arguments, and its default sender
offbalance> submitJob 1 100 3 2 60 img --value 100   # jobId price k quorum executionTime image, escrowing 100 wei
offbalance> assignProviders 1 p1,p2,p3               # exactly k providers
offbalance> submitCommitment 1 0xabc… --as p2 --value 100000000000000   # with STAKE
offbalance> REVEAL_WINDOW                            # views/constants are read, not sent
```

| Solidity type | Type it as |
|---|---|
| `uint` / `JobID_t` | `1` or `0xabc` |
| `address` | `p1`–`p4`, `buyer`, `server`, or `0x…` |
| `address[]` | `p1,p2` (comma-separated, no spaces) |
| struct | its fields comma-separated, e.g. `false,0xabc,false` |
| `bytes32` | `0x…` hex |
| `bool` | `true` / `false` |

**Senders.** `submitJob`/`cancelJob` go from `buyer` and `submitCommitment`/`submitReveal` from `p1`. Everything else goes from `server` (account #0, which deployed the contract and so is `OffBalance.server`). Override with `--as WHO`. Payable calls take `--value WEI`.

**Output.** Each transaction prints its block and timestamp, then every event it emitted: the same events your client sees.

**Reverts.** A failing `require` prints `reverted` with its message and leaves the shell running. Use `advance SECONDS` to move chain time past a deadline. Without the real server running, you drive the phases yourself; with it, the server calls them for you (see [Phase orchestration](#phase-orchestration)):

```
submitJob 1 100 3 2 60 img --value 100
assignProviders 1 p1,p2,p3   # PROVIDER_SELECTED ×3, COMMIT_PHASE_START
advance 61                   # commit deadline = assign time + executionTime
startRevealPhase 1           # REVEAL_PHASE_START
advance 61                   # REVEAL_WINDOW (60 s)
endRevealPhase 1             # CONSENSUS_REACHED + DELIVERY_PHASE_START, or NO_QUORUM
advance 61                   # DELIVERY_WINDOW (60 s)
endDeliveryPhase 1           # PAID / SLASHED, DELIVERED
```

Also: `advance SECONDS`, `mine`, `accounts`, `help`. On startup it warns if `OffBalance` was recompiled after it was deployed; restart `npm run dev` to redeploy.

## Real server (`server/server.ts`)

Needs MongoDB (`MONGODB_URI`, default `mongodb://127.0.0.1:27017/offbalance`). The chain is optional: if the node or deployment file isn't there it logs a warning and runs database-only (`CHAIN=off` to skip the check).

```bash
cd server
npm run seed                                   # dev accounts + API keys from dev.env, job 1 fixture (idempotent)
SERVER_PRIVATE_KEY=<SERVER_PRIVATE_KEY from dev.env> npm start   # port 5000
```

Seeded API keys: `dev`, `dev2`, `dev3`, `dev4` are providers 1–4 (matching `python3 main.py --dev --provider N`), `dev-buyer` is the buyer.

**Job flow.** `POST /jobs` saves the job and reserves its on-chain id → the buyer's wallet calls `submitJob(id, …)` → on `JOB_SUBMITTED` the matcher picks the cheapest `k` idle providers that have the job's resources (vCPUs, memory in GB, optionally a GPU with enough VRAM) and are priced at or under `maxPrice`, saves them, and calls `assignProviders` → phase events (`COMMIT_PHASE_START`, …, `DELIVERED`) update the job's status, and the server drives each phase transition (below) → in the delivery phase providers `POST /provider/results/:jobId` and the server calls `verifyReceipt`. A provider is only matched once it has posted `/scores` (the client does) **and** set a price (`POST /provider/price {"price": 1}`). The matcher also reruns when a provider scores or prices, and when a job finishes.

| Routes | |
|---|---|
| `GET /auth/nonce?wallet=`, `POST /auth {wallet, signature}`, `POST /auth/logout` | Sign in with a wallet (a new wallet signs up). The token is the web session **and** the client's API key |
| `GET /contract_address`, `POST /scores`, `GET /jobManifest/:jobId` | Provider client (manifest: assigned providers only) |
| `POST /jobs`, `GET /jobs[?role=provider]`, `GET /jobs/:jobId`, `POST /jobs/:jobId/cancel`, `GET /jobs/:jobId/result` | Buyers; `:jobId` is the on-chain id |
| `GET /provider/tutorial`, `GET /provider/hardware` (profile, scores relative to the reference machine, and a suggested price), `POST /provider/price`, `POST /provider/results/:jobId` | Providers |
| `GET /account/:id/dashboard`, `POST /account/:id/wallets`, `DELETE /account/:id/wallets/:wallet`, `DELETE /account/:id` | Own account only; `:id` may be `me` |
| `POST /images/resolve`, `POST /builds`, `GET /builds`, `GET /builds/:buildId` | Job images (below) |

### Phase orchestration

The contract has no timers: its phase transitions are public functions that only succeed once a deadline has passed in chain time. The server calls them ([`server/services/orchestrator.ts`](server/services/orchestrator.ts)). Each phase's start event schedules the next transition:

| Event | Server calls, once chain time passes | Deadline |
|---|---|---|
| `COMMIT_PHASE_START` | `startRevealPhase` | `commitDeadline` = assign time + the job's execution time |
| `REVEAL_PHASE_START` | `endRevealPhase` (consensus; `NO_QUORUM` ends the job) | `revealDeadline` (+`REVEAL_WINDOW`, 60 s) |
| `DELIVERY_PHASE_START` | `endDeliveryPhase` (payout) | `deliveryDeadline` (+`DELIVERY_WINDOW`, 60 s) |

Deadlines come from the contract's `getDeadlines`, so the windows live only in `OffBalance.sol`. The server waits until one second past the deadline in chain time. If the call reverts with "… not ended", chain time hasn't caught up yet and it checks again. "Not in … phase" means someone else already advanced the job (anyone may call these functions), so it leaves the job alone. Any other failure is retried with backoff. Pending timers live in memory, so a server restart forgets them.

### Job images and the Docker registry

Every provider must run byte-identical code, so a job's image is always pinned by digest to one platform (`IMAGE_PLATFORM`, default `linux/amd64`). `POST /jobs` takes exactly one of:

- `image`: any reference (`python:3.12`, `ghcr.io/org/app:v2`). The server looks it up in its registry and pins it (`docker.io/library/python@sha256:…`). It must be public, because providers pull it themselves.
- `buildId`: a finished build. `POST /builds` takes JSON `{"dockerfile": "FROM …"}` (no build context, so no `COPY` of local files) or a tar / tar.gz body with a `Dockerfile` at its root (`Content-Type: application/gzip`, up to `BUILD_MAX_CONTEXT_MB`, default 50). The server builds it with its own `docker` CLI, pushes it to the registry and pins it. It answers `202`; poll `GET /builds/:buildId` until `DONE` (use `build.image`) or `FAILED` (see `error` and `log`).
- `dockerImageDigest`: an already-pinned `repo@sha256:…`, used as is.

Resolving public images needs no credentials. Builds need a registry to push to, and stay off until `REGISTRY_NAMESPACE` is set. Any OCI registry works:

| | `REGISTRY` | `REGISTRY_NAMESPACE` | `REGISTRY_USERNAME` | `REGISTRY_TOKEN` |
|---|---|---|---|---|
| Docker Hub | `docker.io` (default) | your user or org | your user | a personal access token (Read & Write) |
| GitHub | `ghcr.io` | your user or org | your user | a PAT with `write:packages` |
| Local `registry:2` | `localhost:5001` | anything, e.g. `offbalance` | | |

Images go to `<REGISTRY>/<REGISTRY_NAMESPACE>/<REGISTRY_REPOSITORY>:build-<id>` (repository default `offbalance-jobs`). **Make that repository public** (on GHCR, new packages start private), or providers can't pull. The server logs in with its own docker config (`DOCKER_CONFIG_DIR`, default `~/.offbalance/server-docker-config`), so the token never lands in your `~/.docker`. For local dev without an account:

```bash
docker run -d --rm --name registry -p 5001:5000 registry:2
REGISTRY=localhost:5001 REGISTRY_NAMESPACE=offbalance npm start
```

Builds run `RUN` steps from buyers' Dockerfiles on the server machine (inside build containers), so run the server somewhere you're happy to dedicate to that.

`npm run test:real` needs MongoDB running and `npm run seed` done first. [`server/test/api.test.ts`](server/test/api.test.ts) covers the rest of the API. It runs when `MONGODB_URI` is set and uses a throwaway database: `MONGODB_URI=mongodb://127.0.0.1:27017 node --test test/api.test.ts`.

## Server contract tests (`server/test/`)

The client depends on three server routes. [`server/test/client-contract.test.ts`](server/test/client-contract.test.ts) sends exactly what the client sends and checks what the client reads back. The same suite runs against the dev mock and the real server, so the real server is done when it passes the tests the mock already passes.

```bash
cd server
npm run test:dev     # against dev-server.ts: must always pass
npm run test:real    # real HTTPS API + Python client, isolated MongoDB fixture
npm test             # typecheck, managers, unit, mock, database, HTTPS and end-to-end chain tests
npm run test:e2e     # MONGODB_URI=…: real Hardhat node, contract, server orchestrator; about a minute
SERVER_URL=https://localhost:5000 NODE_EXTRA_CA_CERTS="$PWD/.local/tls/cert.pem" node --test test/client-contract.test.ts
```

| Route | The tests require |
|---|---|
| all three | `401` without `Authorization: Bearer <key>` |
| `GET /contract_address` | `200 { "address": "0x…" }` (40 hex chars) |
| `POST /scores` | JSON hardware profile `{ version: 2, cpu: { model, cores, threads, singleThreadMBps, multiThreadMBps }, memory: { totalGb, bandwidthGBps }, gpus: [{ vendor, index, model, vramGb, driver, runtime, fp32Tflops, memoryBandwidthGBps, error }] }`; `gpus` may be empty, and a GPU whose benchmark failed has null measurements and an `error`. 2xx on success, `400` for an incomplete profile, and `400` with an "update the client" message for the old form-encoded `cpu`/`mem` scores |
| `GET /jobManifest/:jobId` | `200 { "manifest": { jobId, image, command: string[], env: {string: string} \| null, input_url: string \| null, timeout_s, cpu_limit, mem_limit_mb, gpu } }` with positive numbers. `400` for a jobId that isn't a non-negative integer. `gpu` is `null` or `{ vendor: "any" \| "nvidia" \| "amd", min_vram_gb }` |

The suite starts the server file itself on a free port, so **the server must listen on `process.env.PORT`**. It also sets `DEPLOYMENT_FILE` to a fake deployment, so the dev server doesn't need a running chain. For the real server, `TEST_API_KEY` sets a valid API key (default `dev`) and `TEST_JOB_ID` sets a job that exists (default `1`).

When the client starts calling a new route or reading a new field, add it here first. The dev server then has to match, and so will the real one.

## Known gaps

- `BlockchainManager.event_types` doesn't subscribe to `JOB_SUBMITTED`, `CONSENSUS_VERIFICATION_START`, `PAID` or `SLASHED`. Those events are silently ignored until they're added there and to `event_class_factory`.
- On startup, the client's first poll includes the current block, so it can replay that block's events.
- The server's phase timers live in memory: after a restart, jobs already in progress aren't driven until someone calls the transition (anyone can, e.g. with the contract controller).
- The server's buyer `totalSpent` is booked at the job's `runningPrice`, not from the contract's amounts.
- The server's job statuses (`PENDING`, `COMMIT_PHASE`, …) differ from the contract's `Status` enum. The event → status mapping is in `server/models/JobStatus.ts`.
- Providers deliver bounded tar archives to the authenticated API. The server verifies their directory hashes, stores them locally or in private R2, and serves retained archives to their buyers. See [R2 setup](server/R2_SETUP.md) for server-only credentials and usage limits.
- Builds run one at a time with no per-account limit, and a server restart fails builds in progress (they have to be resubmitted). Pushed `build-*` tags are never deleted from the registry.

## TODO

1. Persist phase deadlines so the orchestrator resumes in-progress jobs after a server restart. `startup.py` starts the local chain, HTTPS server, frontend and client; MongoDB must already be running.
