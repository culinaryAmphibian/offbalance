// Display an ETH amount (decimal string, number or wei bigint) with a fixed number of decimals.
// Rounds half up on the decimal string itself, so large values keep full precision.
export function formatEth(value, digits = 3, { wei = false } = {}) {
  if (value === null || value === undefined || value === '') return '—';
  let text;
  if (typeof value === 'bigint') {
    if (value < 0n) return '—';
    text = wei ? weiToEth(value) : value.toString();
  } else {
    text = String(value).trim();
  }
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return '—';
  // A nonzero amount too small for `digits` decimals (testnet earnings, say) shows three
  // significant digits instead of rounding to zero.
  const firstSignificant = (match[2] ?? '').search(/[1-9]/);
  if (/^0+$/.test(match[1]) && firstSignificant >= digits) {
    const shown = Math.min(18, firstSignificant + 3);
    return formatEth(text, shown).replace(/0+$/, '');
  }
  const scale = 10n ** BigInt(digits);
  const fraction = (match[2] ?? '').padEnd(digits + 1, '0');
  let scaled = BigInt(match[1]) * scale + BigInt(fraction.slice(0, digits) || '0');
  if (Number(fraction[digits]) >= 5) scaled += 1n;
  const whole = scaled / scale;
  const rest = (scaled % scale).toString().padStart(digits, '0');
  return digits ? `${whole}.${rest}` : String(whole);
}

const GWEI = 10n ** 9n;
// Below this (0.000001 ETH = 1,000 gwei) an amount reads better in gwei than as a run of zeros.
const GWEI_BELOW_WEI = 10n ** 12n;

/**
 * An amount and the unit to show it in: ETH normally, gwei for tiny nonzero amounts (testnet
 * payouts, say): ['0.006', 'ETH'], ['1.67', 'gwei']. Takes what formatEth takes.
 */
export function ethParts(value, digits = 3, options = {}) {
  const wei = toWei(value, options);
  if (wei !== null && wei > 0n && wei < GWEI_BELOW_WEI) {
    const fraction = (wei % GWEI).toString().padStart(9, '0').replace(/0+$/, '');
    return [formatEth(`${wei / GWEI}${fraction ? `.${fraction}` : ''}`, 2), 'gwei'];
  }
  return [formatEth(value, digits, options), 'ETH'];
}

/** The amount with its unit, e.g. "0.006 ETH" or "1.67 gwei"; "—" when there is no amount. */
export function formatEthWithUnit(value, digits = 3, options = {}) {
  const [text, unit] = ethParts(value, digits, options);
  return text === '—' ? text : `${text} ${unit}`;
}

function toWei(value, { wei = false } = {}) {
  if (typeof value === 'bigint') return value < 0n ? null : wei ? value : value * 10n ** 18n;
  const match = /^(\d+)(?:\.(\d*))?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  return BigInt(match[1]) * 10n ** 18n + BigInt((match[2] ?? '').padEnd(18, '0').slice(0, 18) || '0');
}

function weiToEth(value) {
  const whole = value / 10n ** 18n;
  const fraction = (value % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}
