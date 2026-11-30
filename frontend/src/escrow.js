import { formatEther, parseEther } from 'viem';
import { convertBudget } from './budget.js';

// What a job escrows: every requested provider booked for the whole execution window at the
// hourly cap, rounded up to the wei. This is exactly what the contract requires
// (OffBalance.submitQuotedJob) and what the server quotes (server/pricing.ts).
export function escrowWei(capWei, windowSeconds, providers) {
  return ((BigInt(capWei) * BigInt(windowSeconds) + 3599n) / 3600n) * BigInt(providers);
}

// Measured on Sepolia: submitQuotedJob costs about 1.6M gas whatever the job's shape. Wallets
// pick their own fee, so the reserve assumes at least 2 gwei even when the node quotes less.
export const SUBMIT_GAS_LIMIT = 2_000_000n;
export const MIN_GAS_PRICE_WEI = 2_000_000_000n;
export function gasReserveWei(gasPriceWei) {
  const price = BigInt(gasPriceWei);
  return SUBMIT_GAS_LIMIT * (price > MIN_GAS_PRICE_WEI ? price : MIN_GAS_PRICE_WEI);
}

// The form's values in wei and seconds, or null while any of them is invalid.
export function formEscrow(values, usdPerEth = null) {
  try {
    if (!/^\d+$/.test(values.k ?? '') || !/^\d+$/.test(values.window ?? '')) return null;
    const providers = BigInt(values.k);
    const windowSeconds = BigInt(values.window) * 60n;
    if (providers < 1n || windowSeconds < 60n) return null;
    const capWei = parseEther(convertBudget(values.maxPrice, values.budgetCurrency ?? 'ETH', usdPerEth));
    return { capWei, providers, windowSeconds, escrowWei: escrowWei(capWei, windowSeconds, providers) };
  } catch {
    return null;
  }
}

// The largest hourly cap per provider whose escrow fits in `availableWei`.
export function maxAffordableCapWei(availableWei, windowSeconds, providers) {
  const perProvider = BigInt(availableWei) / BigInt(providers);
  return perProvider <= 0n ? 0n : (perProvider * 3600n) / BigInt(windowSeconds);
}

// ETH for people: at most 6 decimals, rounded down so a shown limit is never above the real one.
export function formatEthDown(wei) {
  const [whole, fraction = ''] = formatEther(BigInt(wei)).split('.');
  const shown = fraction.slice(0, 6).replace(/0+$/, '');
  if (!shown && BigInt(wei) > 0n && whole === '0') return '<0.000001';
  return shown ? `${whole}.${shown}` : whole;
}

// The form's error when the job's maximum escrow plus submission gas exceeds the wallet.
export function fundsError(escrow, funds) {
  if (!escrow || !funds) return '';
  const available = funds.balanceWei - funds.reserveWei;
  if (escrow.escrowWei <= available) return '';
  const minutes = escrow.windowSeconds / 60n;
  const cap = maxAffordableCapWei(available > 0n ? available : 0n, escrow.windowSeconds, escrow.providers);
  return `This job escrows up to ${formatEthDown(escrow.escrowWei)} ETH (${escrow.providers} provider${escrow.providers === 1n ? '' : 's'} × ${minutes} min at the hourly cap), `
    + `but your wallet has ${formatEthDown(funds.balanceWei)} ETH and keeps about ${formatEthDown(funds.reserveWei)} ETH for gas. `
    + (cap > 0n
      ? `Lower the hourly cap to ${formatEthDown(cap)} ETH or less, or request fewer providers or a shorter window.`
      : 'Add funds to your wallet, or request fewer providers or a shorter window.');
}
