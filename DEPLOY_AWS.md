# Deploying the OffBalance server to AWS EC2

Order: **(1) staging on EC2 with a Hardhat chain** proves AWS, TLS, R2 and remote providers.
Then **(2) Sepolia** changes only the chain. Both use [`docker-compose.prod.yml`](docker-compose.prod.yml).
[`docker-compose.yml`](docker-compose.yml) stays the LAN demo: it seeds public API keys and keeps MongoDB in memory, so never expose it publicly.

## 1. AWS resources (once)

1. **EC2 → Launch instance**
   - AMI: Ubuntu Server 24.04 LTS, **x86_64**. Job images are pinned to `linux/amd64`, so use Intel/AMD, not Graviton.
   - Type: `t3.medium` (2 vCPU, 4 GB). Storage: 30 GB gp3.
   - Key pair: create one and download the `.pem`.
2. **Elastic IP**: allocate one and associate it with the instance, so the address survives stop/start.
3. **Security group, inbound rules**

   | Port | Source | Why |
   |---|---|---|
   | 22 | My IP | SSH |
   | 80 | 0.0.0.0/0 | only while certbot issues or renews the certificate (see step 4) |
   | 5000 | 0.0.0.0/0 | the HTTPS API |
   | 8545 | 0.0.0.0/0 | **Hardhat staging only**: providers' RPC. Remove it for Sepolia |
4. **DNS**: add an `A` record, `api.<your-domain>`, pointing at the Elastic IP. Any registrar works, and so does Cloudflare DNS with the proxy **off** (grey cloud), because port 5000 isn't proxied.

## 2. Prepare the instance

```sh
ssh -i offbalance.pem ubuntu@api.<your-domain>
# Docker Engine + compose plugin
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu && exit       # log back in so the group applies
git clone <repo-url> offbalance && cd offbalance && git checkout <branch>
```

## 3. Secrets (never commit these; both files are gitignored and dockerignored)

From your laptop:

```sh
scp -i offbalance.pem server/.env.r2.local ubuntu@api.<your-domain>:offbalance/server/
```

On the instance:

```sh
chmod 600 server/.env.r2.local
cp server/.env.prod.example server/.env.prod && chmod 600 server/.env.prod
echo "API_DOMAIN=api.<your-domain>" > .env
```

Edit `server/.env.prod`. For staging, comment out the Sepolia block and uncomment the **Hardhat staging** block.

## 4. TLS certificate (Let's Encrypt)

```sh
sudo apt-get install -y certbot
sudo certbot certonly --standalone -d api.<your-domain>      # port 80 must be open now
# restart the server after each renewal so it loads the new certificate
echo 'docker compose -f /home/ubuntu/offbalance/docker-compose.prod.yml restart server' | \
  sudo tee /etc/letsencrypt/renewal-hooks/deploy/offbalance.sh && sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/offbalance.sh
```

Renewal needs port 80 again, about every 60 days. Either leave 80 open (certbot only listens while it renews), or reopen it when `certbot renew --dry-run` warns you.

## 5. Start the stack

```sh
docker compose -f docker-compose.prod.yml --profile hardhat up -d --build   # staging
docker compose -f docker-compose.prod.yml ps                                 # all healthy
docker compose -f docker-compose.prod.yml exec server npm run storage:check
docker compose -f docker-compose.prod.yml logs -f server
```

Check it from your laptop. Use no `-k`, because the certificate must be trusted:

```sh
curl https://api.<your-domain>:5000/config
```

With `CHAIN=on`, the server **refuses to start** if the RPC or deployment is unreachable. It never falls back to database-only mode. `restart: unless-stopped` retries it, and `logs` shows why it failed.

## 6. Connect a provider and a buyer (from your own machines)

**Provider.** Run it natively, because the compose `client` profile pins a self-signed certificate:

```sh
cd client
OFFBALANCE_SERVER_URL=https://api.<your-domain>:5000 \
RPC_URL=http://api.<your-domain>:8545 \
  python3 main.py      # staging; for Sepolia set RPC_URL to your Sepolia RPC URL
```

**Frontend (the buyer UI on the presenter's laptop):**

```sh
cd frontend
VITE_API_MODE=api VITE_API_BASE_URL=/api API_PROXY_TARGET=https://api.<your-domain>:5000 \
API_CA_FILE=none npm run dev
```

`API_CA_FILE=none` matters if a dev certificate exists in `server/.local/tls/`. Without it, Vite trusts **only** that dev certificate and rejects the Let's Encrypt one.

Then go through the demo rehearsal checklist, [TESTING_PLAN.md §8](TESTING_PLAN.md), with at least one provider off your LAN.

## 7. Updating

```sh
git pull && docker compose -f docker-compose.prod.yml up -d --build server
```

Phase recovery resumes jobs that were in progress. MongoDB data persists in the `mongo-data` volume.
Never remove the `result-usage` volume to reset the R2 cost limits.

## 8. Switching to Sepolia

Prerequisites, tracked in the deployment plan:
- configurable phase windows in the contract (the 15–30 s windows are shorter than Sepolia's block times plus confirmations);
- `blockchain/scripts/deploy-sepolia.ts`, which writes `blockchain/deployments/sepolia.json` and prints the deploy block;
- funded **new** wallets. The Hardhat keys are public and get drained instantly.

After that:

1. Copy `sepolia.json` to `offbalance/blockchain/deployments/` on the instance. It is mounted at `/deploy`.
2. In `server/.env.prod`, use the Sepolia block: `RPC_URL`, `SERVER_PRIVATE_KEY` (the deployer), `DEPLOYMENT_FILE=/deploy/sepolia.json`, `CHAIN_START_BLOCK=<deploy block>`, `CHAIN_CONFIRMATIONS=2`, `CHAIN_POLL_MS=4000`.
3. Bring the stack down, then back up **without** the profile:

   ```sh
   docker compose -f docker-compose.prod.yml --profile hardhat down
   docker volume rm offbalance-prod_mongo-data      # the staging database belongs to the dead chain
   docker compose -f docker-compose.prod.yml up -d --build
   ```
4. Remove port 8545 from the security group.
