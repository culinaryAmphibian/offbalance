// The job's maximum escrow and the wallet check in front of it: the same formula the contract
// enforces, scaled by the execution window and the provider count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEther } from 'viem';
import { escrowWei, formatEthDown, formEscrow, fundsError, gasReserveWei, maxAffordableCapWei, MIN_GAS_PRICE_WEI, SUBMIT_GAS_LIMIT } from '../src/escrow.js';

const form = overrides => ({ maxPrice: '1', budgetCurrency: 'ETH', k: '3', window: '60', ...overrides });

test('escrow is the hourly cap for every provider over the whole window, rounded up to the wei', () => {
  assert.equal(escrowWei(parseEther('1'), 3600n, 1n), parseEther('1'));
  // 1/60 ETH is not a whole number of wei: each provider rounds up, as the contract does
  assert.equal(escrowWei(parseEther('1'), 60n, 3n), 3n * 16666666666666667n);
  assert.equal(escrowWei(123n, 3600n, 3n), 369n, 'the contract test vector');
  assert.equal(escrowWei(1n, 1n, 2n), 2n, 'a fraction of a wei per provider rounds up');
});

test('the form escrow follows the requested time and provider count', () => {
  const hour = formEscrow(form({ window: '60', k: '1' }));
  assert.equal(hour.escrowWei, parseEther('1'));
  assert.equal(hour.windowSeconds, 3600n);
  assert.equal(formEscrow(form({ window: '120', k: '1' })).escrowWei, parseEther('2'), 'twice the time, twice the escrow');
  assert.equal(formEscrow(form({ window: '60', k: '3' })).escrowWei, parseEther('3'), 'three providers, three times the escrow');
  assert.equal(formEscrow(form({ window: '1', k: '3' })).escrowWei, 3n * 16666666666666667n);
  for (const bad of [{ maxPrice: '' }, { maxPrice: '0' }, { k: '0' }, { k: 'x' }, { window: '0' }, { window: '1.5' }]) {
    assert.equal(formEscrow(form(bad)), null, JSON.stringify(bad));
  }
});

test('the most affordable cap fits the wallet, and one wei more would not', () => {
  for (const [available, seconds, providers] of [[parseEther('0.05'), 60n, 3n], [parseEther('0.2'), 3600n, 1n], [10_000n, 7n, 3n], [parseEther('0.0123'), 5400n, 2n]]) {
    const cap = maxAffordableCapWei(available, seconds, providers);
    assert.ok(escrowWei(cap, seconds, providers) <= available, 'fits');
    assert.ok(escrowWei(cap + 1n, seconds, providers) > available || cap === 0n, 'is the largest');
  }
  assert.equal(maxAffordableCapWei(2n, 3600n, 3n), 0n, 'less than a wei per provider');
});

test('the gas reserve covers a submission at no less than 2 gwei', () => {
  assert.equal(gasReserveWei(10n), SUBMIT_GAS_LIMIT * MIN_GAS_PRICE_WEI);
  assert.equal(gasReserveWei(5_000_000_000n), SUBMIT_GAS_LIMIT * 5_000_000_000n);
});

test('a job the wallet cannot escrow names the escrow, the balance and a cap that fits', () => {
  const funds = { balanceWei: parseEther('0.02'), reserveWei: parseEther('0.004') };
  const message = fundsError(formEscrow(form({ maxPrice: '1', k: '3', window: '1' })), funds);
  assert.match(message, /escrows up to 0\.05 ETH \(3 providers × 1 min/);
  assert.match(message, /your wallet has 0\.02 ETH and keeps about 0\.004 ETH for gas/);
  const cap = message.match(/Lower the hourly cap to ([\d.]+) ETH/)[1];
  assert.ok(escrowWei(parseEther(cap), 60n, 3n) <= funds.balanceWei - funds.reserveWei, 'the suggested cap really fits');

  assert.equal(fundsError(formEscrow(form({ maxPrice: '0.1', k: '3', window: '1' })), funds), '', '0.005 ETH escrow fits');
  assert.match(fundsError(formEscrow(form()), { balanceWei: 1n, reserveWei: 2n }), /Add funds to your wallet/);
  assert.equal(fundsError(null, funds), '');
});

test('shown amounts round down, so a suggested limit is never above the real one', () => {
  assert.equal(formatEthDown(parseEther('0.0123456789')), '0.012345');
  assert.equal(formatEthDown(parseEther('2')), '2');
  assert.equal(formatEthDown(1n), '<0.000001');
  assert.equal(formatEthDown(0n), '0');
});
