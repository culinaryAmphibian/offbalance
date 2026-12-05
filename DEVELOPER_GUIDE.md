# OffBalance Developer Guide: Extending the Application

This guide is for developers adding features to OffBalance. It explains how the parts fit together, where each kind of change goes, and what has to change in lockstep across components. For setup and running the stack, see [README.md](README.md), [HOW_TO_RUN_WITH_DOCKER.md](HOW_TO_RUN_WITH_DOCKER.md) and [DEPLOY_AWS.md](DEPLOY_AWS.md); this document doesn't repeat them.

## 1. Architecture in one page

OffBalance is a compute marketplace. Buyers submit Docker jobs, the server matches them to providers, several providers run each job, and an on-chain commit/reveal vote decides the correct result before anyone is paid.

- **`blockchain/`**: Hardhat 3 project with one contract, `OffBalance.sol`. It holds escrow, stakes, session keys, the job state machine, consensus and payouts. Tests are Solidity (`*.t.sol` under `contracts/` and `test/`).
- **`server/`**: TypeScript (Node 22 native type stripping, explicit `.ts` imports), Express 5 over HTTPS, MongoDB via Mongoose. It handles sign-in, the job and provider APIs, matching, image pinning and builds, result storage (local disk or R2), and drives the contract's phase transitions.
- **`client/`**: Python provider client. It benchmarks the machine, polls contract events, runs jobs in Docker, and stakes, commits, reveals and delivers results.
- **`frontend/`**: React 19 + Vite dashboard for buyers and providers, using viem and MetaMask for on-chain calls.
- **`dev.env`**: fixed dev keys and addresses shared by every component (public keys, local use only).

Job lifecycle, end to end:

1. Buyer creates a job in the UI: `POST /jobs` saves it and reserves an on-chain id.
2. Buyer's wallet calls `submitJob` (or `submitQuotedJob`), escrowing ETH. The contract emits `JOB_SUBMITTED` / `QUOTED_JOB_SUBMITTED`.
3. The server's event handler (`services/events.ts`) pings the `Matcher`, which picks the cheapest k eligible providers and calls `assignProviders`.
4. Providers' clients see `PROVIDER_SELECTED` and stake. The server finalizes selection; `COMMIT_PHASE_START` follows.
5. Clients run the container, hash `/output`, and submit a commitment. The orchestrator calls `startRevealPhase` after the deadline.
6. Clients reveal. The orchestrator calls `endRevealPhase` (consensus or `NO_QUORUM`), then `endDeliveryPhase` after the delivery window. Winners are paid, losers slashed.
7. Providers upload result archives to `POST /provider/results/:jobId`; the buyer downloads via `GET /jobs/:jobId/result`.

Key rule: the contract is the source of truth for money and phase. The server's MongoDB is a projection of contract events plus off-chain data (accounts, hardware, prices, manifests, results).

## 2. Where a change goes

- New rule about money, stakes, deadlines or who may call what: contract.
- New data, API route, matching criterion, or automation: server.
- New thing the provider machine must do or report: client (plus a server route).
- New screen or user action: frontend (plus a server route or contract call).

Most features touch more than one component. [Section 7](#7-cross-component-contracts-keep-these-in-sync) lists the cross-component contracts you must keep in sync.

## 3. Extending the smart contract

File: `blockchain/contracts/OffBalance.sol`. Commands (from `blockchain/`): `npm run dev` (fresh node + deploy), `npm test`.

### Adding a function

- Use `onlyServer` for server-only actions. For provider actions, resolve the acting wallet with `providerOf(msg.sender)` so session keys work.
- Phase transitions are public and deadline-gated; the contract has no timers. If you add a phase, add its deadline to `getDeadlines` and its window constant next to `REVEAL_WINDOW` / `DELIVERY_WINDOW`.
- Use pull payments: credit balances in `credits` and let users `withdraw()`. Don't send ETH inside phase transitions.
- Write tests in `blockchain/test/` using `OffBalanceFixture.sol`. There are edge, fuzz and pricing suites to follow as examples.

### Adding an event

Every new event must be handled or explicitly ignored on the server, or `events.ts` will warn about it. See [section 7](#7-cross-component-contracts-keep-these-in-sync).

### Changing the Status enum

Be careful: the Python client hardcodes numeric `Status` values (`STAKING`, `COMMIT`, `REVEAL`, `DELIVERING` and `TERMINAL` in `client/blockchain/BlockchainManager.py`). Inserting or reordering enum members silently breaks the client. Append new values where possible, and update those constants.

### After any contract change

- Restart `npm run dev`. Deployment output (address + ABI) goes to `blockchain/deployments/localhost.json`, which the server reads and serves to clients.
- The contract controller (`client/dev/contract_controller.py`) builds its commands from the ABI, so new functions are available there with no edits. Use it to try your change by hand.
- The frontend does not read the deployment ABI. It has hand-written ABI fragments in `frontend/src/chain.js`; update them for any function the UI calls.
- For Sepolia, use `scripts/deploy-sepolia.ts`; `deployments/sepolia.json` is committed.

## 4. Extending the server

Entry point: `server/server.ts` wires up the dependencies (`Chain`, `Matcher`, `Orchestrator`, `Builder`, `ResultStore`) and passes them to `createApp` in `app.ts`. Commands (from `server/`): `npm run seed`, `npm start`, `npm test`, `npm run typecheck`.

### Adding an API route

1. Add it to the router in `routes/` that matches its audience (`jobs.ts` for buyers, `provider.ts` for providers, `account.ts`, `images.ts`, `client.ts` for routes the Python client calls). Create a new router file only for a new area, and register it in `app.ts`.
2. Protect it with `requireAuth` from `middleware/auth.ts`. That sets `res.locals.account` and `res.locals.wallet`.
3. Router factories receive `Deps` (`routes/deps.ts`). Use `loadJob(req, res)` to parse and load `:jobId` with standard 400/404 responses.
4. Put response shaping in `routes/serialize.ts`, not in the handler.
5. Throw errors and let the error middleware in `app.ts` map them (validation errors become 400, duplicate keys 409, and so on). Add a mapping there for a new error class.
6. Add tests: `test/api.test.ts` or `test/api-edges.test.ts` for behavior, and the file's suite to the right script in `package.json`.
7. If the frontend calls it, add a method to `frontend/src/api.js` and to `frontend/src/demoApi.js` (the demo mode mock), and cover it in `test/frontend-contract.test.ts`.

### Adding a model or field

- Models live in `server/models/` and are re-exported from `models/index.ts`. Import from the index.
- Money uses decimal strings (`models/decimal.ts`) and wei bigints; never floats.
- Node's type stripping doesn't support TS enums. Use a const object plus a union type, like `models/JobStatus.ts`.
- If existing data needs to change shape, cover it in `test/data-migration.test.ts`.
- Update `seed.ts` if dev fixtures need the new data.

### Reacting to a contract event

All chain events go through `handleChainEvent` in `services/events.ts`. It deduplicates by event id (`ChainEventModel`), so handlers must be idempotent. Either:

- map the event to a job status in `STATUS_FOR_EVENT` (`models/JobStatus.ts`) if it's a phase change,
- add a case to the switch in `applyChainEvent` for anything else, or
- add it to `IGNORED_EVENTS`.

If it's a new job status, also decide whether it belongs in `TERMINAL_STATUSES` (frees providers) and update the frontend status labels.

### Adding a phase transition

`services/orchestrator.ts` schedules the next transition from each phase-start event, using deadlines from the contract's `getDeadlines`. Add your event-to-call mapping there. Reverts with "not ended" are retried; "Not in … phase" means someone else already advanced the job. Keep the same semantics. `services/phase-recovery.ts` resumes unfinished jobs after a restart, based on `TERMINAL_STATUSES` and `ACTIVE_STATUSES`, so classify any new status correctly.

### Changing matching

Matching lives in `server/matching/` (`MatchManager`, `MatchingEngine`, `ProviderPoolCache`, `JobQueue`) behind the `Matcher` service. Read [server/matching/README.md](server/matching/README.md) first. It defines the repository ports (`getJob`, `listProviders`) and the `onMatched` contract (persist before resolving, idempotent per job). New hardware requirements usually mean changing: the job record (`models/Job.ts`), the provider machine specs (`services/hardware.ts` `machineSpecs`), the eligibility check in `MatchingEngine`, and the property tests in `test/matching-properties.test.js`.

### Configuration

Add new settings to `server/config.ts` with a sane default, document them in the matching `.env.example` file, and in `docker-compose.yml` / `docker-compose.prod.yml` if they're needed there.

## 5. Extending the provider client

`ProviderClient.py` is the mediator: it owns `BenchmarkManager`, `BlockchainManager`, `ServerManager` and `RunManager` and coordinates them. Managers shouldn't call each other directly.

### Handling a new contract event

1. Add it to `BlockchainEvent` (`client/blockchain/BlockchainEvent.py`).
2. Add an event class and a case in `event_class_factory` (`client/blockchain/EventData.py`).
3. Subscribe to it in `BlockchainManager.event_types`. Unsubscribed events are silently ignored.
4. Add a handler in `ProviderClient` and dispatch to it.

### Calling a new contract function

Add it to `ProviderContractWrapper` in `client/blockchain/Contract.py`. That is the only file allowed to touch `contract.functions` / `contract.events`, because web3 resolves names at runtime and typos only fail there. Transactions are signed with the session key; one sender at a time, or you get nonce errors.

### Calling a new server route

Add it to `client/server/ServerManager.py`. Then add the request and expected response to `server/test/client-contract.test.ts` first, and implement it in both `server/dev-server.ts` (the mock) and the real server. The suite runs against both.

### Reporting new hardware data

The hardware profile is versioned (`version: 2`). Extend `client/benchmark/HardwareProfile.py`, bump the version if the shape changes incompatibly, and update the server's validation in `services/hardware.ts` and the `/scores` contract test.

### Changing job execution

`client/job/RunManager.py` runs containers (output mounted at `/output`, network off unless `input_url`, killed at the commit deadline) and computes the result hash. Any change to `hash_dir` changes consensus: every provider must run the same version, and the server's archive verification in `server/storage/archive.ts` must match.

Tests: `client/test/` (run from `client/` with `.venv/bin/python -m unittest discover -s test`, or `./test-all.sh --only client`).

## 6. Extending the frontend

- Routing is a simple hash router in `src/main.jsx` (`#/`, `#/jobs/new`, `#/jobs/:id`, `#/provider`). Add a new page by adding a hash check there and a component in `src/components/`.
- All server calls go through `src/api.js`. Mirror every new method in `src/demoApi.js` so `npm run dev:demo` keeps working without a backend.
- On-chain calls go in `src/chain.js` with hand-written ABI fragments, via viem and `window.ethereum`.
- Use the hooks `useResource` (loading data), `useAuth` (session) and `useProviderBalances` rather than ad hoc fetch logic.
- Keep pure logic (pricing, formatting, budget) in plain modules like `rates.js`, `budget.js`, `eth.js`, which have `node:test` unit tests in `frontend/test/`.
- Component tests: vitest (`npm run test:components`). Accessibility: `npm run test:a11y`. Styles: `src/stylesheets/app.css`.

## 7. Cross-component contracts (keep these in sync)

- **Contract events**: contract emits them; server handles them in `services/events.ts` and `models/JobStatus.ts`; client subscribes in `BlockchainManager.event_types` and `EventData.py`.
- **Contract Status enum**: numeric values hardcoded in `client/blockchain/BlockchainManager.py`.
- **Contract ABI**: server and client load it from the deployment automatically; the frontend's fragments in `src/chain.js` are manual.
- **Server routes used by the client**: pinned by `server/test/client-contract.test.ts`, implemented in `dev-server.ts` and the real server.
- **Server routes used by the frontend**: `src/api.js`, `src/demoApi.js`, `server/test/frontend-contract.test.ts`.
- **Job statuses**: server `JobStatus` vs. frontend labels (`frontend/test/statuses.test.js`).
- **Result hashing**: client `RunManager.hash_dir` vs. server `storage/archive.ts`.
- **Dev keys and addresses**: `dev.env`, used by `seed.ts`, the client's `--dev` mode and the contract controller.

## 8. Testing and workflow

- `./test-all.sh` runs contract, client, frontend and server suites, starting a throwaway MongoDB container if none is available. Add `--system` for the full-stack test (about 11 minutes, needs Docker), `--browser` for Playwright tests, `--only` to pick suites.
- Server e2e tests (`npm run test:e2e`) start a real Hardhat node and exercise the orchestrator. Run them after any contract or event change; CI only runs them in the manual full-stack workflow.
- CI has two workflows. `.github/workflows/node.js.yml` runs the fast suites (contract, client unit, server `test:ci`, frontend, Slither) on every push and PR to main. `.github/workflows/full-stack.yml` runs the slow ones (real chain, real provider clients, Docker jobs, browsers, the system and compose tests) only when started by hand: `gh workflow run full-stack.yml --ref <branch>`. Run it before merging anything that touches the contract, events, orchestration or the client's job flow.
- [TESTING_PLAN.md](TESTING_PLAN.md) describes what each suite covers. Add new tests to the matching section.
- For manual end-to-end checks, `python3 startup.py --shell` brings up the chain, server, frontend and a client. Use the contract controller with `advance SECONDS` to skip deadlines.

## 9. Worked example: adding a new job requirement

Say buyers should be able to require a minimum disk size.

1. Client: measure free disk in the benchmark, add it to `HardwareProfile`, update the `/scores` contract test and `dev-server.ts`.
2. Server: accept and store it in `models/Hardware.ts` and `services/hardware.ts`; add `minDiskGb` to `models/Job.ts` and validate it in `POST /jobs` (`routes/jobs.ts`).
3. Matching: include disk in `machineSpecs` and the eligibility check in `MatchingEngine`; add property and unit tests.
4. Manifest: if the container needs a disk limit, add it to `GET /jobManifest` and `RunManager`.
5. Frontend: add the field to `components/JobForm.jsx`, `api.js` and `demoApi.js`; show it in `JobDetail.jsx`.
6. Contract: no change, since this is off-chain matching data.
7. Run `./test-all.sh`, then a manual run with `startup.py`.

## 10. Known gaps worth picking up

- The client ignores `JOB_SUBMITTED`, `CONSENSUS_VERIFICATION_START`, `PAID` and `SLASHED`.
- Builds run one at a time with no per-account limit; restarts fail in-progress builds; pushed build tags are never cleaned up.
- Buyer `totalSpent` is booked at the job's `runningPrice` rather than from contract amounts.
- Server job statuses differ from the contract's `Status` enum; the mapping lives in `models/JobStatus.ts`.

See "Known gaps" and "TODO" in [README.md](README.md) for the current list.
