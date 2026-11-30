import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEther } from 'viem';
import { ethParts, formatEth, formatEthWithUnit } from '../src/eth.js';

test('formats ETH with three decimals, rounding half up', () => {
  assert.equal(formatEth('0'), '0.000');
  assert.equal(formatEth('1'), '1.000');
  assert.equal(formatEth('0.005'), '0.005');
  assert.equal(formatEth('0.0054'), '0.005');
  assert.equal(formatEth('0.0055'), '0.006');
  assert.equal(formatEth('0.9996'), '1.000');
  assert.equal(formatEth('123456789.123456789123456789'), '123456789.123');
  assert.equal(formatEth(0.25), '0.250');
});

test('formats wei bigints and rejects junk', () => {
  assert.equal(formatEth(parseEther('0.006'), 3, { wei: true }), '0.006');
  assert.equal(formatEth(1n, 3, { wei: true }), '0.000000000000000001', 'one wei is not shown as zero');
  for (const bad of [null, undefined, '', 'abc', '-1', '1e-7']) assert.equal(formatEth(bad), '—');
});

test('a nonzero amount too small for three decimals shows three significant digits, not zero', () => {
  assert.equal(formatEth('0.000000001666666667'), '0.00000000167', 'a 60-second testnet payout');
  assert.equal(formatEth('0.0004'), '0.0004');
  assert.equal(formatEth('0.00012345'), '0.000123');
  assert.equal(formatEth('0.0009996'), '0.001');
  assert.equal(formatEth('0.000'), '0.000', 'zero stays zero');
  assert.equal(formatEth('0.0012'), '0.001', 'amounts that fit keep the fixed decimals');
});

test('tiny amounts read in gwei; everything else stays in ETH', () => {
  assert.deepEqual(ethParts('0.000000001666666667'), ['1.67', 'gwei'], 'a 60-second testnet payout');
  assert.deepEqual(ethParts('0.000000003333333334'), ['3.33', 'gwei']);
  assert.deepEqual(ethParts(1_666_666_667n, 3, { wei: true }), ['1.67', 'gwei']);
  assert.deepEqual(ethParts('0.0000009'), ['900.00', 'gwei'], 'just under 1,000 gwei');
  assert.deepEqual(ethParts('0.000001'), ['0.000001', 'ETH'], 'from 1,000 gwei up it is ETH again');
  assert.deepEqual(ethParts(1n, 3, { wei: true }), ['0.000000001', 'gwei'], 'one wei');
  assert.deepEqual(ethParts('0.006'), ['0.006', 'ETH'], 'stakes stay in ETH');
  assert.deepEqual(ethParts('0'), ['0.000', 'ETH'], 'zero is not a gwei amount');
  assert.deepEqual(ethParts(null), ['—', 'ETH']);
  assert.equal(formatEthWithUnit('0.000000001666666667'), '1.67 gwei');
  assert.equal(formatEthWithUnit('1.5'), '1.500 ETH');
  assert.equal(formatEthWithUnit(undefined), '—');
});
