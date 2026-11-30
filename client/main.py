# main orchestrator that creates all of the managers
#
#   python3 main.py                        # prompts for the API key + session key (see Credentials.py)
#   python3 main.py --dev --provider 2     # keys from dev.env: the provider wallet signs directly
#   python3 main.py --sepolia              # the deployed demo: EC2 server + Sepolia (prompts for keys)
#
# Startup:
#   1. credentials: API key (Provider Setup page) + session key ("Authorize provider client")
#   2. contract address + ABI from the server, using the API key
#   3. ask the contract which wallet the session key acts for (the owner)
#   4. build the managers from the credentials and run
# the contract address always comes from the server
from blockchain.BlockchainManager import BlockchainManager
from benchmark.BenchmarkManager import BenchmarkManager, gpu_benchmarks_enabled
from server.ServerManager import ServerManager
from ProviderClient import ProviderClient
from Credentials import Credentials, parse_api_key, parse_session_key, prompt_credentials
from web3 import Web3
import argparse
import json
import os
import sys
import time
from pathlib import Path
from job.RunManager import RunManager
from blockchain.Contract import ProviderContractWrapper

REPO_ROOT = Path(__file__).resolve().parent.parent
DEV_ENV_FILE = REPO_ROOT / 'dev.env'

# every value can be overridden from the environment (see dev.env)
BASE_URL = os.environ.get('OFFBALANCE_SERVER_URL', 'http://localhost:5000')
RPC_URL = os.environ.get('RPC_URL', 'http://127.0.0.1:8545')
# written by `npm run deploy:local` in blockchain/
DEPLOYMENT_FILE = REPO_ROOT / os.environ.get('OFFBALANCE_DEPLOYMENT', 'blockchain/deployments/localhost.json')

# --sepolia: the deployed demo (UI: https://offbalance-iota.vercel.app). The environment still overrides these.
SEPOLIA_SERVER_URL = 'https://18-118-215-67.sslip.io:5000'
SEPOLIA_RPC_URL = 'https://ethereum-sepolia-rpc.publicnode.com'
SEPOLIA_CHAIN_ID = 11155111

# warn when the session key is about to stop working, or can't afford a stake plus some gas
EXPIRY_WARNING_SECONDS = 24 * 60 * 60
GAS_HEADROOM_WEI = Web3.to_wei(0.005, 'ether')

def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="OffBalance provider client")
    parser.add_argument('--dev', action='store_true',
                        help="local hardhat mode: provider key from dev.env, API key defaults to dev/dev2/dev3/dev4")
    parser.add_argument('--provider', type=int, default=1,
                        help="with --dev: which PROVIDER_N_PRIVATE_KEY from dev.env to use (default 1)")
    parser.add_argument('--sepolia', action='store_true',
                        help=f"the deployed demo: server {SEPOLIA_SERVER_URL}, Sepolia RPC {SEPOLIA_RPC_URL} "
                             "(OFFBALANCE_SERVER_URL / RPC_URL still override)")
    args = parser.parse_args()
    if args.sepolia and args.dev:
        parser.error("--dev uses the public Hardhat keys and can't be combined with --sepolia")
    return args

def endpoints(sepolia: bool) -> tuple[str, str, str]:
    """Server URL, RPC URL and state directory. Sepolia keeps its own state directory so a
    provider journal from a local Hardhat chain never meets the deployed one."""
    if not sepolia:
        return BASE_URL, RPC_URL, os.environ.get('OFFBALANCE_STATE_DIR', str(Path.home() / '.offbalance' / 'providers'))
    return (os.environ.get('OFFBALANCE_SERVER_URL', SEPOLIA_SERVER_URL), os.environ.get('RPC_URL', SEPOLIA_RPC_URL),
            os.environ.get('OFFBALANCE_STATE_DIR', str(Path.home() / '.offbalance' / 'sepolia-providers')))

def load_dev_env() -> dict[str, str]:
    env = {}
    for line in DEV_ENV_FILE.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            key, value = line.split('=', 1)
            env[key] = value
    return env

# dev keys are the provider wallets themselves; the contract lets a wallet act without a session key
def load_dev_credentials(provider: int) -> Credentials:
    key_name = f'PROVIDER_{provider}_PRIVATE_KEY'
    dev_env = load_dev_env()
    if key_name not in dev_env:
        raise ValueError(f"{key_name} is not in {DEV_ENV_FILE}")
    default_api_key = 'dev' if provider == 1 else f'dev{provider}'
    # docker-compose.yml passes OFFBALANCE_API_KEY as "" when it isn't configured: treat that as unset
    return Credentials(
        api_key=parse_api_key(os.environ.get('OFFBALANCE_API_KEY') or default_api_key),
        session=parse_session_key(dev_env[key_name]),
    )

# the wallet the session key acts for. Outside --dev the key must be registered and unexpired.
def resolve_owner(contract: ProviderContractWrapper, w3: Web3, creds: Credentials, dev: bool) -> str:
    session = creds.session_address
    owner = contract.providerOf(session)
    if owner.lower() == session.lower():
        if not dev:
            sys.exit(
                f"Session key {session} isn't authorized for any wallet, or it has expired.\n"
                "Open Provider Setup in the OffBalance UI, use \"Authorize provider client\", "
                "and paste the session key it shows. (A restarted chain forgets every session key.)"
            )
        return owner

    _, expires_at = contract.sessionKeyInfo(session)
    left = expires_at - int(time.time())
    if left < EXPIRY_WARNING_SECONDS:
        print(f"WARNING: session key expires in {max(left, 0) // 3600}h; authorize a new one soon.", file=sys.stderr)
    balance = w3.eth.get_balance(session)
    needed = contract.stakeFor(owner) + GAS_HEADROOM_WEI
    if balance < needed:
        print(f"WARNING: session key has {Web3.from_wei(balance, 'ether')} ETH; staking a job needs about "
              f"{Web3.from_wei(needed, 'ether')} ETH. Authorize a new key with more funding.", file=sys.stderr)
    return owner

def ask_for_contract(s_mgr: ServerManager) -> tuple[str, list]:
    """Contract address and ABI. The server sends both, so a provider on another machine
    needs no deployment file; older servers send only the address, so the ABI then comes
    from DEPLOYMENT_FILE."""
    data = s_mgr.request('GET', '/contract_address').json()
    # override: skip the server's address and use this one
    addr = os.environ.get('OFFBALANCE_ADDRESS') or data['address']
    abi = data.get('abi') or json.loads(DEPLOYMENT_FILE.read_text())['abi']
    return addr, abi

def main():
    args = parse_args()

    # 1. credentials, held in memory for the life of the client
    creds = load_dev_credentials(args.provider) if args.dev else prompt_credentials()

    # OFFBALANCE_SKIP_GPU_BENCHMARK=1 reports GPUs without benchmarking them (they then aren't offered for jobs)
    be_mgr = BenchmarkManager(gpu_benchmarks=gpu_benchmarks_enabled())

    server_url, rpc_url, state_dir = endpoints(args.sepolia)
    w3 = Web3(Web3.HTTPProvider(rpc_url))
    if not w3.is_connected():
        raise ConnectionError(f"The chain RPC is not reachable at {rpc_url}")
    if args.sepolia and w3.eth.chain_id != SEPOLIA_CHAIN_ID:
        sys.exit(f"RPC_URL {rpc_url} is chain {w3.eth.chain_id}, not Sepolia ({SEPOLIA_CHAIN_ID}).")
    print(f"Server {server_url}, chain {w3.eth.chain_id} via {rpc_url}")

    # 2. the server identifies us by the API key and tells us which contract to use
    s_mgr = ServerManager(server_url, creds.api_key)
    bc_mgr = None
    try:
        addr_str, contract_abi = ask_for_contract(s_mgr)
        contract_addr = Web3.to_checksum_address(addr_str)
        if not w3.eth.get_code(contract_addr):
            raise ValueError(f"No contract deployed at {addr_str}")
        contract = ProviderContractWrapper(w3.eth.contract(address=contract_addr, abi=contract_abi))

        # 3. which wallet are we working for?
        creds = creds.with_owner(resolve_owner(contract, w3, creds, args.dev))

        # 4. managers built from the credentials
        bc_mgr = BlockchainManager(w3, contract, creds, state_dir=state_dir)
        print(f"Provider {creds.owner} (signing with {creds.session_address}) listening to {contract_addr}")

        print("Client started...")
        mediator = ProviderClient(be_mgr, bc_mgr, s_mgr, RunManager(), credentials=creds)
        mediator.run()
    finally:
        if bc_mgr is not None:
            bc_mgr.close()
        s_mgr.close()

if __name__ == "__main__":
    main()
