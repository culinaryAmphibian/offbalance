#!/usr/bin/env bash
# build-vm.sh - QEMU + cloud-init equivalent of the client Dockerfile.
# Run from the client/ directory (contains requirements.txt and main.py).
set -euo pipefail

# ---------- Configuration (override via environment) ----------
VM_NAME="${VM_NAME:-offbalance-client}"
WORKDIR_VM="${WORKDIR_VM:-$HOME/vms/$VM_NAME}"
CLIENT_DIR="${CLIENT_DIR:-$(pwd)}"
PARENT_DIR="${PARENT_DIR:-$(cd "$CLIENT_DIR/.." && pwd)}"
IMG_URL="${IMG_URL:-https://cloud-images.ubuntu.com/releases/24.04/release/ubuntu-24.04-server-cloudimg-amd64.img}"
DISK_SIZE="${DISK_SIZE:-10G}"
RAM_MB="${RAM_MB:-2048}"
CPUS="${CPUS:-2}"
SSH_PORT="${SSH_PORT:-2222}"
SSH_PUBKEY_FILE="${SSH_PUBKEY_FILE:-$HOME/.ssh/id_ed25519.pub}"

# Dockerfile ENV values
CERT_FILE="${CERT_FILE:-}"            # host path to cert.pem -> /certs/cert.pem in VM
# Docker service names "server" and "blockchain" must resolve inside the VM.
# 10.0.2.2 is the QEMU user-network alias for the host machine.
SERVER_IP="${SERVER_IP:-10.0.2.2}"
BLOCKCHAIN_IP="${BLOCKCHAIN_IP:-10.0.2.2}"
CMD_ARGS="${CMD_ARGS:---dev}"         # Dockerfile CMD

# ---------- Checks ----------
for bin in qemu-system-x86_64 qemu-img cloud-localds curl tar base64; do
  command -v "$bin" >/dev/null || { echo "Missing dependency: $bin" >&2; exit 1; }
done
[[ -f "$CLIENT_DIR/requirements.txt" ]] || { echo "requirements.txt not found in $CLIENT_DIR" >&2; exit 1; }
[[ -f "$CLIENT_DIR/main.py" ]] || { echo "main.py not found in $CLIENT_DIR" >&2; exit 1; }
[[ -f "$SSH_PUBKEY_FILE" ]] || { echo "SSH public key not found: $SSH_PUBKEY_FILE" >&2; sudo ssh-keygen -t ed25519 -C "me@offbalance-iota.vercel.app"; }
[[ -z "$CERT_FILE" || -f "$CERT_FILE" ]] || { echo "CERT_FILE not found: $CERT_FILE" >&2; exit 1; }

mkdir -p "$WORKDIR_VM"
cd "$WORKDIR_VM"

# ---------- Base image + overlay disk ----------
[[ -f base.img ]] || curl -fL "$IMG_URL" -o base.img
if [[ ! -f disk.qcow2 ]]; then
  qemu-img create -f qcow2 -F qcow2 -b "$WORKDIR_VM/base.img" disk.qcow2 "$DISK_SIZE"
fi

# ---------- Package files (COPY . . and the files main.py reads) ----------
# Layout in VM mirrors the container:
#   /app/client/...                              <- client dir
#   /app/dev.env                                 <- ../dev.env
#   /app/blockchain/deployments/localhost.json   <- ../blockchain/deployments/localhost.json
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/client" "$STAGE/blockchain/deployments"
tar -C "$CLIENT_DIR" --exclude='.git' --exclude='__pycache__' --exclude='.venv' -cf - . \
  | tar -C "$STAGE/client" -xf -
[[ -f "$PARENT_DIR/dev.env" ]] && cp "$PARENT_DIR/dev.env" "$STAGE/dev.env" \
  || echo "Warning: $PARENT_DIR/dev.env not found" >&2
[[ -f "$PARENT_DIR/blockchain/deployments/localhost.json" ]] \
  && cp "$PARENT_DIR/blockchain/deployments/localhost.json" "$STAGE/blockchain/deployments/" \
  || echo "Warning: blockchain/deployments/localhost.json not found" >&2
tar -C "$STAGE" -czf app.tar.gz .
APP_B64="$(base64 -w0 app.tar.gz)"

CERT_BLOCK=""
CERT_RUNCMD=""
if [[ -n "$CERT_FILE" ]]; then
  CERT_B64="$(base64 -w0 "$CERT_FILE")"
  CERT_BLOCK="  - path: /certs/cert.pem
    owner: root:root
    permissions: '0644'
    encoding: b64
    content: ${CERT_B64}"
fi

SSH_KEY="$(cat "$SSH_PUBKEY_FILE")"

# ---------- cloud-init user-data ----------
cat > user-data <<EOF
#cloud-config
hostname: ${VM_NAME}
users:
  - name: ubuntu
    groups: [sudo]
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - ${SSH_KEY}

package_update: true
packages:
  - python3
  - python3-venv
  - python3-pip
  - docker.io
  - docker-compose
  - docker-compose-v2
  - docker-doc
  - docker-buildx
  - podman-docker

write_files:
  - path: /opt/app.tar.gz
    owner: root:root
    permissions: '0644'
    encoding: b64
    content: ${APP_B64}
${CERT_BLOCK}
  - path: /etc/offbalance-client.env
    owner: root:root
    permissions: '0644'
    content: |
      PYTHONUNBUFFERED=1
      PYTHONDONTWRITEBYTECODE=1
      PIP_NO_CACHE_DIR=1
      REQUESTS_CA_BUNDLE=/certs/cert.pem
  - path: /usr/local/bin/setup-client.sh
    owner: root:root
    permissions: '0755'
    content: |
      #!/bin/bash
      set -euo pipefail
      mkdir -p /app
      tar -xzf /opt/app.tar.gz -C /app
      cd /app/client
      python3 -m venv /app/venv
      PIP_NO_CACHE_DIR=1 /app/venv/bin/pip install -r requirements.txt
      chown -R ubuntu:ubuntu /app
  - path: /etc/systemd/system/offbalance-client.service
    owner: root:root
    permissions: '0644'
    content: |
      [Unit]
      Description=OffBalance client
      After=network-online.target
      Wants=network-online.target

      [Service]
      User=ubuntu
      WorkingDirectory=/app/client
      EnvironmentFile=/etc/offbalance-client.env
      ExecStart=/app/venv/bin/python -u main.py ${CMD_ARGS} --sepolia
      Restart=on-failure
      RestartSec=5

      [Install]
      WantedBy=multi-user.target

runcmd:
  - [ bash, -c, "echo '${SERVER_IP} server' >> /etc/hosts" ]
  - [ bash, -c, "echo '${BLOCKCHAIN_IP} blockchain' >> /etc/hosts" ]
  - [ bash, -c, "sudo systemctl start docker" ]
  - [ /usr/local/bin/setup-client.sh ]
  - [ systemctl, daemon-reload ]
  - [ systemctl, enable, --now, offbalance-client.service ]
EOF

cat > meta-data <<EOF
instance-id: ${VM_NAME}-$(date +%s)
local-hostname: ${VM_NAME}
EOF

cloud-localds seed.img user-data meta-data

# ---------- Launch ----------
echo "Booting ${VM_NAME}. SSH: ssh -p ${SSH_PORT} ubuntu@localhost"
echo "Logs:   journalctl -u offbalance-client -f   (inside the VM)"
sudo qemu-system-x86_64 \
  -machine accel=kvm:tcg \
  -cpu host \
  -m "$RAM_MB" \
  -smp "$CPUS" \
  -drive file=disk.qcow2,format=qcow2,if=virtio \
  -drive file=seed.img,format=raw,if=virtio \
  -nic "user,model=virtio-net-pci,hostfwd=tcp::${SSH_PORT}-:22" \
  -nographic &