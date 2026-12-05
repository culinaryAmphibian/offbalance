# OffBalance User Guide

OffBalance is a marketplace for computing power. Buyers pay to run a containerized program. Providers run it on their own machines and get paid. Several providers run the same job, a smart contract on the Ethereum Sepolia test network checks that their results agree, and only providers whose results match the majority are paid. Payments are held in escrow by the contract, so nobody has to trust anyone else with their money.

This guide covers using the hosted version of OffBalance:

- Website: https://offbalance-iota.vercel.app
- Network: Ethereum Sepolia (a test network: its ETH has no real value)

Part 1 is for everyone. Part 2 is for buyers, and Part 3 is for providers. Part 4 lists common problems.

---

# Part 1: Getting started

## 1.1 What you need

1. A desktop browser with **MetaMask**
2. Some Sepolia ETH
3. If you are a provider, a Linux machine (or a Linux VM) with Docker and Python 3

## 1.2 Install MetaMask and switch to Sepolia

1. Install MetaMask from https://metamask.io and create a wallet. Write down your recovery phrase and keep it safe.
2. Open MetaMask's network menu, turn on "Show test networks", and select **Sepolia**.

> Use a separate wallet for testing. Never use a wallet that holds real funds with test sites.

## 1.3 Get Sepolia ETH

Sepolia ETH is free. Search for "Sepolia faucet": Google Cloud, Alchemy and Infura all run one. Paste your MetaMask address, and the ETH arrives within a minute. Some faucets give small amounts per day, so request early.

Roughly how much you need:

- **Buyers:** the job's maximum escrow (shown before you submit) plus a little for gas.
  - 0.05 ETH is plenty for small test jobs
- **Providers:** about 0.02–0.05 ETH
  - A new provider's stake is 0.006 ETH per job, plus gas
  - When signing up a new provider key, fund it with more than 0.015 to avoid issues

## 1.4 Sign in

1. Go to https://offbalance-iota.vercel.app
2. Click **Connect wallet & sign in**
3. MetaMask asks you to connect to the site, then to sign a message
   1. Signing proves you own the wallet. It is not a transaction and costs nothing

Your first sign-in creates your account. One account can act as both a buyer and a provider.

> **Note:** Reloading the page signs you out, because your session is kept only in the open tab. Just sign in again. Use the site's own links to move around instead of reloading.

## 1.5 The Overview page

After signing in you land on **Overview**. The **Buyer / Provider** switch at the top changes what the page shows.

The jobs list refreshes itself every 10 seconds, or click **Refresh**. Click a job's name to open its details. Your wallet address and **Sign out** are at the top right.

---

# Part 2: Running a job (buyers)

## 2.1 Prepare your container

A job is a Docker image that providers download and run. The image must:

1. Be public, for example on Docker Hub: `docker.io/yourname/yourjob:1.0`
2. Do its work in its default command (its `CMD` or `ENTRYPOINT`)
   1. The website/providers cannot pass in any commands
3. Write its results into `/output` inside the container
   1. Everything in `/output` is the result. Text printed to the screen is ignored
4. Produce exactly the same output every time
   1. Providers' results are compared byte for byte. Any timestamps, random numbers, or other components dependent on the machine will cause every provider's result to be different, and the job will fail with **No quorum**
5. Not need the internet. Job containers run without network access
6. Finish within the execution window you choose, or it is stopped

A minimal example Dockerfile:

```dockerfile
FROM python:3.12-slim
COPY job.py /job.py
CMD ["python", "/job.py"]
# job.py writes its result to /output/result.txt
```

The image is fixed by its exact contents ("pinned by digest") when you save the job, so every provider runs identical bytes, even if the tag is later changed.

## 2.2 Save the job

On Overview (Buyer view), click **Submit job**. This opens the "Save a job" form.

Below the price fields, the form shows the **Maximum escrow**: provider count × window × hourly cap. It also shows your wallet balance, keeping a little back for gas, and the highest cap you can afford. If your wallet can't cover the escrow, the form tells you.

Click **Save job**. Saving doesn't move any money. It stores the job, and the job's page opens.

## 2.3 Submit it to the blockchain

On the job's page you'll see "This job is saved in the database. It needs a blockchain submission before providers can be assigned."

1. Click **Submit to blockchain**
2. MetaMask asks you to confirm a transaction that escrows the maximum escrow amount, plus gas
3. The page shows *Transaction sent*. Keep the page open until the server sees the submission, usually under a minute on Sepolia

## 2.4 Follow the job

The job page updates every 5 seconds. A job goes through these statuses:

- **Pending:** Waiting for providers to be matched
- **Staking:** Providers are assigned and are depositing their stakes (up to 60 s)
- **Commit phase:** Providers are running your container and submitting a sealed fingerprint (hash) of their result. This phase is the length of the execution window set in the form
- **Reveal phase:** Providers reveal their results so the contract can compare them (60 s)
- **Consensus verification:** The contract is checking whether enough results match
- **Awaiting delivery:** Results agreed; the winning providers upload the output (60 s)
- **Payout:** Providers are paid and your result is ready to download
- **No quorum:** Not enough providers agreed, or too few staked. You are refunded in full
- **Canceled:** You canceled the job

The **Details** panel shows the pinned image, providers assigned, how many results matched, the resources and the amount spent.

**Timing:** Sepolia makes a block about every 12 seconds, and the server waits for a couple of confirmations, so allow a few minutes on top of your execution window.

## 2.5 Download the result

When the status reaches **Payout**, the **Result** panel shows **Download result**. The download is a `.tar` archive of what the job wrote to `/output`. The panel also shows the result's fingerprint (hash), whether it was verified, and **Available until**: download the result before then.

Only the job's owner can download its result.

## 2.6 What you pay, and refunds

- Each provider whose result matched is paid its own hourly rate (never above your cap) for the whole window, even if the job finished early
- Whatever the job didn't use, for example because providers were cheaper than your cap, is refunded
- With **No quorum**, no work is paid and you get the whole escrow back
- Gas fees are extra and go to the network, not to OffBalance

Refunds aren't sent to your wallet automatically. They're added to your OffBalance balance on the contract. The job's page then shows a **Collect refund** button. Click it and confirm in MetaMask, using the same wallet that submitted the job.

## 2.7 Canceling a job

You can cancel until providers are assigned:

- Not yet submitted to the blockchain: **Cancel job** cancels it. Nothing was charged
- Submitted: **Cancel job and refund escrow** sends a transaction to cancel it on the contract. Then use **Collect refund** to get the escrow back

Once providers are assigned, the job can't be canceled. If it goes wrong, the No-quorum refund rules apply.

---

# Part 3: Earning by providing compute (providers)

As a provider, you run the OffBalance provider client on a Linux machine. It measures your hardware, tells the server you're available, and when you're chosen for a job it stakes, runs the container in Docker, and submits your result. All of this is automatic. You're paid for every job where your result matches the majority.

## 3.1 How you earn, and what you risk

- When you're assigned a job, you stake some ETH. It's 0.006 ETH while you're new, and drops toward 0.001 ETH as your reputation grows
- Your result matches the majority: you get your stake back, your hourly rate for the job's whole window, a share of any stakes lost by providers who didn't match, and +1 reputation
- Your result doesn't match, or your client misses a step (for example it was offline): you lose your stake
- The job ends in **No quorum**: everyone gets their stake back and nobody is paid

So keep the client running and online while you're available.

## 3.2 Set up the machine

You need a Linux machine or VM (Ubuntu 22.04 or 24.04 recommended) with Docker, Python 3 and Git.

```bash
# Docker
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER        # then log out and back in
docker run --rm hello-world          # check that Docker works

# The OffBalance client
git clone https://github.com/culinaryAmphibian/offbalance.git
cd offbalance/client
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

Prefer to keep jobs inside a virtual machine? The client can run in a separate VM, so jobs never touch your own system. On a Debian or Ubuntu host, from `client/`:

```bash
sudo apt-get install qemu-system-x86 qemu-utils cloud-image-utils
sudo ./build-vm.sh
ssh -p 2222 ubuntu@localhost -i ~/.ssh/id_ed25519
cd /app/client && ./venv/bin/python3 main.py --sepolia
```

**GPUs (optional):** NVIDIA GPUs need the NVIDIA driver and the NVIDIA Container Toolkit. The client checks your GPU automatically on startup. If it can't be used, the website says why.

## 3.3 Get your keys from the website

The client needs two keys, both from the website. On Overview, switch to the Provider view and click **Provider setup**.

1. **The client API key.** Under **Client setup**, click **Copy client API key**. It identifies your account to the server. Signing out of the website revokes it, so stay signed in while you set up the client
2. **The session key.** This is a separate key that lets the client sign transactions (stakes and results) on your behalf, so your main wallet's key never leaves MetaMask. Under **Provider client session key**:
   1. Leave **Expires after (days)** at 30, or change it
   2. Set **Fund with (ETH)** to 0.015–0.05. This ETH goes to the session key and pays for your stakes and gas
   3. Click **Authorize provider client** and confirm in MetaMask
   4. Copy the session key with **Copy session key**. It's shown only once. If you lose it, authorize a new one, which replaces the old one

Your earnings never go to the session key; they always go to your own wallet.

## 3.4 Start the client

From `offbalance/client`:

```bash
.venv/bin/python main.py --sepolia
```

When asked, paste the API key, then the session key; the session key isn't shown as you type. The client then:

1. Checks that both keys belong to the same wallet
2. Benchmarks your machine (CPU, memory, and GPU if any). This takes about 10 seconds; a GPU's first check downloads a few GB
3. Reports to the server, sends a heartbeat every 10 seconds, and waits for jobs

Leave the terminal open. If the client stops, you show as offline after about 30 seconds and won't be given new jobs.

> **Note:** If you restart the client in the middle of a job, it picks the job up again. Keep the same session key and don't delete the `~/.offbalance` folder until the job is finished.

## 3.5 Set your price

Back on Provider setup, click **Refresh status**. Your machine should show **Online** with your hardware and benchmark results.

Under **Hourly price**:

- **Suggested from your hardware** gives a price worked out from your specs, and the median that similar machines charge. **Use suggested price** fills it in
- Enter your price in ETH per hour and click **Save price**

You won't get jobs until you've set a price. Jobs go to the cheapest machines that meet a job's requirements and fit under the buyer's cap.

## 3.6 Collect your earnings

Earnings and returned stakes build up on the contract. To move them to your wallet:

1. Go to **Overview → Provider**
2. **Available to collect** shows the amount. Click **Collect funds** and confirm in MetaMask

MetaMask must be on the same wallet that authorized the session key. If it isn't, the site tells you which wallet to switch to.

The **Assigned jobs** table lists the jobs you've worked on and what you earned from each.

## 3.7 Stopping

- **To stop the client:** press Ctrl+C. It's best to do this between jobs. Stopping mid-job means you may lose that job's stake
- **Stop permanently:** stop the client, then click **Revoke key** on Provider setup, then collect any remaining funds

---

# Part 4: Troubleshooting

| Problem | Fix |
|---|---|
| Signed out unexpectedly | Reloading the page or switching MetaMask accounts signs you out. Sign in again |
| "Wrong network" or wallet errors | Switch MetaMask to Sepolia |
| MetaMask shows "Check your wallet…" but nothing happens | Open MetaMask; the request may be waiting behind its icon |
| The form says your wallet can't pay | Lower the hourly cap, window or provider count, or get more Sepolia ETH |
| Job stays Pending for a long time | No online provider meets your requirements under your cap. Lower the resources (vCPUs, memory, GPU) or raise the cap |
| Job ends in No quorum | Your container probably produces different output each time (timestamps, randomness), or it failed. Make the output deterministic and check it runs locally: `docker run --rm -v "$PWD/out:/output" yourimage` |
| "Collect refund" is disabled | Switch MetaMask to the wallet that submitted the job. If it says "Refund collected", it's already been sent |
| Client: `isn't authorized for any wallet, or it has expired` | Authorize a new session key on Provider setup and use it |
| Client: `The API key belongs to wallet X, but the session key acts for Y` | Copy both keys while signed in with the same wallet |
| Client: `401 Unauthorized` | Your API key was revoked, because you signed out. Sign in and copy the new key |
| Client: `session key has … ETH` or `Staking failed` | The session key is out of ETH. Authorize a new key with more funding |
| Client: `permission denied` on `/var/run/docker.sock` | Your user isn't in the `docker` group yet: run `sudo usermod -aG docker $USER`, then log out and in |
| Provider setup shows "Not registered" or no benchmark | The client isn't running, or it uses keys from a different wallet than the one signed in |
| Machine shows Offline | The client stopped or lost its connection. Restart it |
| "Collect funds" is disabled | Nothing to collect yet, or MetaMask is on a different wallet than the one that authorized the session key |

---

# Glossary

- **Escrow:** Money held by the smart contract until the job finishes
- **Stake:** A deposit a provider makes when assigned a job. It's returned if their result matches the majority, and lost if not
- **Reputation:** Rises by 1 for every job where a provider's result matches. Higher reputation means a lower stake
- **Quorum / matching results:** How many providers must produce the identical result for the job to succeed
- **No quorum:** Not enough providers agreed. Everyone is refunded
- **Commit/reveal:** Providers first submit a sealed fingerprint of their result (commit), then open it (reveal), so nobody can copy another's answer
- **Session key:** A limited key that lets the provider client act for your wallet. It can't withdraw your earnings, and you can revoke it at any time
- **Sepolia:** An Ethereum test network. Its ETH is free and has no real value
- **Gas:** The small network fee for each blockchain transaction
