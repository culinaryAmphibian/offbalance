import { useEffect, useRef, useState } from 'react';
import { GPU_OPTIONS, jobPayload, validateJob } from '../jobs';
import { convertBudget } from '../budget';
import { fetchEthUsdQuote, QUOTE_MAX_AGE_MS } from '../rates';
import { readWalletFunds } from '../chain';
import { formatEthDown, formEscrow, fundsError, maxAffordableCapWei } from '../escrow';

// The signed-in wallet's balance on the server's chain. 'off' when the server runs without a
// contract (demo or database-only mode): nothing is escrowed there, so there is nothing to check.
async function loadFunds(api) {
  try {
    if (typeof api.getConfig !== 'function') return { status: 'off' };
    const config = await api.getConfig();
    if (config?.executionMode !== 'chain') return { status: 'off' };
    return { status: 'ready', ...await readWalletFunds(config, globalThis.window?.ethereum) };
  } catch (problem) {
    return { status: 'error', message: problem?.message || 'Could not read your wallet balance.' };
  }
}

const initial = { name: '', dockerImage: '', maxPrice: '', budgetCurrency: 'ETH', k: '3', quorum: '2', window: '60', vcpus: '1', memoryGb: '1', gpu: 'none', gpuVram: '0' };

export default function JobForm({ api, onCreated }) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [rate, setRate] = useState({ quote: null, loading: false, error: '' });
  const [rateRevision, setRateRevision] = useState(0);
  const [, updateClock] = useState(0);
  const request = useRef(null);
  const submitting = useRef(false);
  const formRef = useRef(null);
  const input = JSON.stringify(values);
  const retry = request.current?.input === input ? request.current : null;
  const quote = retry?.quote ?? rate.quote;
  const usd = values.budgetCurrency === 'USD';
  const quoteLocked = usd && Boolean(retry);
  const quoteFresh = quote && Date.now() >= quote.fetchedAt && Date.now() - quote.fetchedAt < QUOTE_MAX_AGE_MS;
  let converted = null;
  if (usd && quote) { try { converted = convertBudget(values.maxPrice, 'USD', quote.usdPerEth); } catch {} }
  const [funds, setFunds] = useState({ status: 'loading' });
  const escrow = formEscrow(values, quote?.usdPerEth);
  const overBudget = funds.status === 'ready' ? fundsError(escrow, funds) : '';

  useEffect(() => {
    let live = true;
    loadFunds(api).then(result => { if (live) setFunds(result); });
    return () => { live = false; };
  }, [api]);

  useEffect(() => {
    if (!usd) return;
    const controller = new AbortController();
    setRate({ quote: null, loading: true, error: '' });
    fetchEthUsdQuote({ signal: controller.signal }).then(quote => {
      if (!controller.signal.aborted) setRate({ quote, loading: false, error: '' });
    }).catch(problem => {
      if (!controller.signal.aborted) setRate({ quote: null, loading: false, error: problem.message });
    });
    return () => controller.abort();
  }, [usd, rateRevision]);

  useEffect(() => {
    if (!quote || quoteLocked) return;
    const timer = setTimeout(() => updateClock(value => value + 1), Math.max(0, quote.fetchedAt + QUOTE_MAX_AGE_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [quote, quoteLocked]);

  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    const nextErrors = validateJob(values, quote?.usdPerEth);
    const freshAtSubmission = quote && Date.now() >= quote.fetchedAt && Date.now() - quote.fetchedAt < QUOTE_MAX_AGE_MS;
    if (usd && !retry && !freshAtSubmission) nextErrors.maxPrice = rate.loading ? 'Loading the ETH/USD rate…' : 'Refresh the ETH/USD rate to continue.';
    setError('');
    const form = formRef.current;
    if (!Object.keys(nextErrors).length && funds.status !== 'off') {
      // The most the job can cost is escrowed when it's submitted, so the wallet must hold it now.
      submitting.current = true;
      setPending(true);
      const current = await loadFunds(api);
      submitting.current = false;
      if (!form.isConnected) return;
      setPending(false);
      setFunds(current);
      if (current.status === 'error') {
        setErrors(nextErrors);
        setError(`Can't check that your wallet can pay for this job: ${current.message}`);
        return;
      }
      const shortfall = current.status === 'ready' ? fundsError(formEscrow(values, quote?.usdPerEth), current) : '';
      if (shortfall) nextErrors.maxPrice = shortfall;
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      const control = formRef.current.elements.namedItem(Object.keys(nextErrors)[0]);
      const disclosure = control.closest('details');
      if (disclosure) disclosure.open = true;
      control.focus();
      return;
    }
    // Preserve the exact ETH limit and key after an uncertain response, even if the rate expires.
    if (!retry) request.current = { input, payload: jobPayload(values, quote?.usdPerEth), quote: usd ? quote : null, key: crypto.randomUUID() };
    submitting.current = true;
    setPending(true);
    try {
      const { job } = await api.createJob(request.current.payload, request.current.key);
      if (job?.id == null) throw new Error('The server did not return a job ID.');
      if (form.isConnected) onCreated(job.id);
    } catch (problem) {
      if (form.isConnected) setError(problem.message);
    } finally {
      submitting.current = false;
      if (form.isConnected) setPending(false);
    }
  }

  function change(name, value) {
    setValues(previous => ({ ...previous, [name]: value }));
    setErrors(previous => ({ ...previous, [name === 'budgetCurrency' ? 'maxPrice' : name]: '' }));
  }

  function field(name, label, props = {}) {
    return <div className="field" key={name}>
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} value={values[name]} onChange={event => change(name, event.target.value)} aria-invalid={!!errors[name]} aria-describedby={errors[name] ? `${name}-error` : undefined} {...props} />
      {errors[name] && <span className="field-error" id={`${name}-error`}>{errors[name]}</span>}
    </div>;
  }

  return <>
    <a className="back-link" href="#/">← Overview</a>
    <div className="page-heading"><h1>Save a job</h1></div>
    <form className="panel job-form" ref={formRef} onSubmit={submit} noValidate>
      <p className="muted form-intro">Save your container workload to the coordinator. If blockchain execution is configured, submit it from the job details page next.</p>
      {error && <p className="notice error" role="alert">{error}</p>}
      <fieldset disabled={pending}>
        {field('name', 'Job name', { autoFocus: true, maxLength: 120, autoComplete: 'off' })}
        {field('dockerImage', 'Container image', { maxLength: 512, autoCapitalize: 'none', spellCheck: false })}
        <p className="muted image-note">The container runs its default command. Use the provider client’s output-directory convention so results can be collected. Tags are resolved to a pinned digest by the server.</p>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="maxPrice">Hourly cap per provider ({values.budgetCurrency})</label>
            <div className="budget-input">
              <input id="maxPrice" name="maxPrice" inputMode="decimal" value={values.maxPrice} onChange={event => change('maxPrice', event.target.value)} aria-invalid={!!errors.maxPrice} aria-describedby={[errors.maxPrice && 'maxPrice-error', usd && 'budget-conversion'].filter(Boolean).join(' ') || undefined} />
              <select aria-label="Hourly cap currency" name="budgetCurrency" value={values.budgetCurrency} onChange={event => change('budgetCurrency', event.target.value)}>
                <option value="ETH">ETH</option><option value="USD">USD</option>
              </select>
            </div>
            {errors.maxPrice && <span className="field-error" id="maxPrice-error">{errors.maxPrice}</span>}
            {usd && <div className="budget-conversion" id="budget-conversion" aria-live="polite">
              {rate.loading && !quoteLocked ? <span>Loading ETH/USD rate…</span> : rate.error && !quoteLocked ? <span className="field-error">{rate.error}</span> : quote && <span>{converted ? `≈ ${converted} ETH · ` : ''}1 ETH = {new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(Number(quote.usdPerEth))}{!quoteFresh && !quoteLocked ? ' · Rate expired' : ''}</span>}
              {!quoteLocked && <button className="text-button" type="button" disabled={rate.loading} onClick={() => { setErrors(previous => ({ ...previous, maxPrice: '' })); setRateRevision(value => value + 1); }}>Refresh rate</button>}
              {quoteLocked && <span>Conversion kept for retry.</span>}
            </div>}
          </div>
          {field('window', 'Execution window (minutes)', { inputMode: 'numeric' })}
          {field('k', 'Provider count', { inputMode: 'numeric' })}
          {field('quorum', 'Required matching results', { inputMode: 'numeric' })}
        </div>
        <EscrowSummary escrow={escrow} funds={funds} overBudget={overBudget} />
        <fieldset className="hardware-fields">
          <legend>Resources per provider</legend>
          <p className="muted">Each provider's container gets exactly this much, and only machines that have it are matched.</p>
          <div className="form-grid">
            {field('vcpus', 'vCPUs (CPU threads)', { inputMode: 'numeric' })}
            {field('memoryGb', 'Memory (GB)', { inputMode: 'decimal' })}
            <div className="field">
              <label htmlFor="gpu">GPU</label>
              <select id="gpu" name="gpu" value={values.gpu} onChange={event => change('gpu', event.target.value)} aria-invalid={!!errors.gpu} aria-describedby={errors.gpu ? 'gpu-error' : undefined}>
                {GPU_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              {errors.gpu && <span className="field-error" id="gpu-error">{errors.gpu}</span>}
            </div>
            {values.gpu !== 'none' && field('gpuVram', 'Minimum GPU memory (GB)', { inputMode: 'numeric' })}
          </div>
          <p className="muted">Machines report the memory the OS can use, a little under what's installed: a 16 GB machine shows about 15.5 GB, so ask for 15 to include it.</p>
        </fieldset>
        <div className="form-actions"><button className="button primary" type="submit">{pending ? 'Saving…' : 'Save job'}</button><a className="text-link" href="#/">Cancel</a></div>
        <p className="muted form-note">The cap limits each provider’s hourly rate{usd ? ', converted to ETH at the quoted rate' : ''}. Submitting escrows the maximum above from your wallet; whatever the job doesn’t use is refunded. Saving does not transfer funds.</p>
      </fieldset>
    </form>
  </>;
}

// The job's maximum cost, which is what submitting it escrows, next to what the wallet can pay.
function EscrowSummary({ escrow, funds, overBudget }) {
  if (!escrow) return <p className="muted escrow-summary">Enter an hourly cap, window and provider count to see the escrow.</p>;
  const minutes = escrow.windowSeconds / 60n;
  const providers = `${escrow.providers} provider${escrow.providers === 1n ? '' : 's'}`;
  const available = funds.status === 'ready' ? funds.balanceWei - funds.reserveWei : null;
  return <div className="escrow-summary" aria-live="polite">
    <p>Maximum escrow: <strong>{formatEthDown(escrow.escrowWei)} ETH</strong> <span className="muted">({providers} × {String(minutes)} min at {formatEthDown(escrow.capWei)} ETH/hour each)</span></p>
    {funds.status === 'loading' && <p className="muted">Checking your wallet balance…</p>}
    {funds.status === 'error' && <p className="field-error">Can't check your wallet balance: {funds.message}</p>}
    {funds.status === 'ready' && <p className={overBudget ? 'field-error' : 'muted'}>
      Wallet: {formatEthDown(funds.balanceWei)} ETH, keeping about {formatEthDown(funds.reserveWei)} ETH for gas.
      {' '}{available > 0n
        ? `Highest cap for ${providers} × ${String(minutes)} min: ${formatEthDown(maxAffordableCapWei(available, escrow.windowSeconds, escrow.providers))} ETH/hour.`
        : 'Add funds to submit a job.'}
    </p>}
  </div>;
}
