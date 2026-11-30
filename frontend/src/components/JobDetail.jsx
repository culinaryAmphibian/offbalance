import { useCallback, useEffect, useRef, useState } from 'react';
import { dateLabel, jobPhase, resourceSummary, statusLabel, timeLabel, windowMinutes } from '../jobs';
import { formatEthWithUnit } from '../eth';
import { useResource } from '../useResource';
import { cancelStoredJob, collectFunds, submitStoredJob } from '../chain';
import { useProviderBalances } from '../useProviderBalances';
import { walletError } from '../wallet';

export function Status({ value }) {
  return <span className={`status ${jobPhase(value)[0]}`}>{statusLabel(value)}</span>;
}

export function ResourceError({ message, retry }) {
  return <div className="notice error" role="alert"><span>{message}</span><button className="text-button" onClick={retry}>Try again</button></div>;
}

export default function JobDetail({ api, id, notice }) {
  const load = useCallback(signal => api.getJob(id, signal), [api, id]);
  const { data, error, loading, refresh } = useResource(load, 5000);
  const [downloading, setDownloading] = useState(false);
  const [resultError, setResultError] = useState('');
  const [chainPending, setChainPending] = useState(false);
  const [chainError, setChainError] = useState('');
  const [transaction, setTransaction] = useState('');
  const resultController = useRef(null);
  const chainSubmitting = useRef(false);
  const chainController = useRef(null);
  const active = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; resultController.current?.abort(); chainController.current?.abort(); }; }, []);
  const job = data?.job;
  const needsChain = job?.executionMode === 'chain' && !job.submittedAt && job.status === 'PENDING';
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [refundPending, setRefundPending] = useState(false);
  const [refundNotice, setRefundNotice] = useState('');
  const onChain = job?.executionMode === 'chain' && !!job.submittedAt;
  // Use on-chain cancellation once the coordinator records the submission.
  const showCancel = !!job?.canCancel && !chainPending && (onChain || !transaction);
  const partialRefund = job?.payment?.buyerRefund && job.payment.buyerRefund !== '0';
  const showRefund = onChain && !job.canCancel && job.canViewResults !== false &&
    (partialRefund || ['CANCELED', 'NO_QUORUM'].includes(job.status));
  // The contract credits refunds to the submitting wallet's balance, and withdraw() empties that
  // balance; it keeps no per-job record. So the refund has been collected once the balance is 0
  // (or after a collect on this page), and only the submitting wallet can collect it.
  const [refundCollected, setRefundCollected] = useState(false);
  const refundBalance = useProviderBalances(api, job?.submitWallet, { enabled: !!showRefund });
  const refundBalances = refundBalance.balances;
  const refundWrongWallet = !!refundBalances && refundBalances.wallet.toLowerCase() !== refundBalances.account.toLowerCase();
  const refundEmpty = refundCollected || refundBalances?.credits === 0n;
  // until the balance is known; if it can't be read (no wallet, wrong chain, no contract), a click explains why
  const refundUnreadable = !!refundBalance.error || (!!refundBalance.config && !refundBalance.available);
  const refundChecking = !refundBalances && !refundUnreadable && !refundCollected;

  async function cancel() {
    if (cancelPending || !window.confirm(onChain
      ? 'Cancel this job? Your wallet will ask you to confirm the cancellation; the escrowed price is returned to you.'
      : 'Cancel this job? It has not been sent to the blockchain, so nothing is charged.')) return;
    setCancelPending(true);
    setCancelError('');
    try {
      if (onChain) await cancelStoredJob(job, await api.getConfig(), window.ethereum);
      else await api.cancelJob(id);
      if (active.current) refresh();
    } catch (problem) {
      if (active.current) setCancelError(onChain ? walletError(problem) : problem.message || 'Could not cancel the job.');
    } finally {
      if (active.current) setCancelPending(false);
    }
  }

  async function collectRefund() {
    if (refundPending) return;
    setRefundPending(true);
    setCancelError('');
    setRefundNotice('');
    try {
      const { wei } = await collectFunds(await api.getConfig(), window.ethereum);
      if (!active.current) return;
      setRefundCollected(true);
      setRefundNotice(`Collected ${formatEthWithUnit(wei, 3, { wei: true })} to your wallet.`);
      refundBalance.refresh();
    } catch (problem) {
      if (active.current) setCancelError(walletError(problem));
    } finally {
      if (active.current) setRefundPending(false);
    }
  }

  async function download() {
    resultController.current?.abort();
    const controller = new AbortController();
    resultController.current = controller;
    setDownloading(true);
    setResultError('');
    try {
      const archive = await api.getResult(id, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(archive);
      const link = document.createElement('a');
      link.href = url;
      link.download = (job.result?.filename || `offbalance-${id}.tar`).replace(/[\\/\x00-\x1f\x7f]/g, '_').slice(0, 180);
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (problem) {
      if (!controller.signal.aborted) setResultError(problem.message);
    } finally {
      if (!controller.signal.aborted) setDownloading(false);
    }
  }

  async function submitChain() {
    if (chainSubmitting.current || transaction) return;
    chainSubmitting.current = true;
    const controller = new AbortController();
    chainController.current = controller;
    setChainPending(true);
    setChainError('');
    try {
      const config = await api.getConfig();
      if (!active.current || controller.signal.aborted) return;
      const { hash } = await submitStoredJob(job, config, window.ethereum, { signal: controller.signal });
      if (!active.current) return;
      setTransaction(hash);
      refresh();
    } catch (problem) {
      if (active.current) setChainError(problem.message || 'Blockchain submission failed.');
    } finally {
      chainSubmitting.current = false;
      if (active.current) setChainPending(false);
    }
  }

  return <>
    <a className="back-link" href="#/">← Overview</a>
    <div className="page-heading"><h1>{job?.name || 'Job details'}</h1>{job && <Status value={job.status} />}</div>
    {notice && <p className="notice" role="status">{notice}</p>}
    {job?.executionMode === 'local' && <p className="notice">Database-backed coordinator mode. Blockchain submission, escrow, and settlement are disabled.</p>}
    {needsChain && <section className="panel" aria-label="Blockchain submission">
      <p>This job is saved in the database. It needs a blockchain submission before providers can be assigned.</p>
      {job.totalEscrow != null && <p>Your wallet will escrow <strong>{job.totalEscrow} ETH</strong> for the booked window. Any unused escrow is refundable.</p>}
      {job.canSubmit === false && job.canViewResults && job.quoteId && <p>The coordinator must deploy the current contract before you can submit.</p>}
      {job.canSubmit === false && job.canViewResults && !job.quoteId && <p>This draft predates escrow quotes. Cancel it and save a new job before submitting.</p>}
      {job.canSubmit !== false && <button className="button primary" onClick={submitChain} disabled={chainPending || !!transaction}>{chainPending ? 'Check your wallet…' : transaction ? 'Transaction sent' : 'Submit to blockchain'}</button>}
      {transaction && <p className="notice" role="status">Transaction sent: <span className="mono">{transaction}</span>. Waiting for the coordinator to observe the submission. Keep this page open while it is pending.</p>}
      {chainError && <p className="notice error" role="alert">{chainError}</p>}
    </section>}
    {(showCancel || showRefund || cancelError) && <section className="panel" aria-label="Cancel job">
      {showCancel && <>
        <p>{job.status === 'CANCELED'
          ? 'This job was canceled, but its blockchain submission went through, so the price is still in escrow. Cancel it on chain to get it back.'
          : 'No providers have been assigned yet, so you can still cancel this job.'}</p>
        <button className="button" onClick={cancel} disabled={cancelPending}>{cancelPending ? (onChain ? 'Check your wallet…' : 'Canceling…') : onChain ? 'Cancel job and refund escrow' : 'Cancel job'}</button>
      </>}
      {showRefund && <>
        <p>{partialRefund ? `${job.payment.buyerRefund} ETH of unused escrow was returned to your OffBalance balance.` : 'The escrowed price was returned to your OffBalance balance.'}{' '}
          {refundEmpty ? 'It has been collected to your wallet.'
            : refundWrongWallet ? `Switch your wallet to ${refundBalances.account}, the wallet that submitted this job, to collect it.`
            : 'Collect it to your wallet.'}</p>
        <button className="button" onClick={collectRefund} disabled={refundPending || refundChecking || refundEmpty || refundWrongWallet}>
          {refundPending ? 'Check your wallet…' : refundEmpty ? 'Refund collected' : 'Collect refund'}
        </button>
      </>}
      {refundNotice && <p className="notice" role="status">{refundNotice}</p>}
      {cancelError && <p className="notice error" role="alert">{cancelError}</p>}
    </section>}
    {error && <ResourceError message={error} retry={refresh} />}
    {loading && !job && <p className="muted" role="status">Loading job…</p>}
    {data && !job && !error && <p className="notice error" role="alert">The server did not return a job.</p>}
    {job && <>
      <p className="phase-note muted" role="status">{needsChain ? 'Saved; waiting for blockchain submission.' : jobPhase(job.status)[1]}</p>
      <section className="panel" aria-labelledby="details-heading">
        <div className="section-heading"><h2 id="details-heading">Details</h2><button className="text-button" onClick={refresh} disabled={loading}>Refresh</button></div>
        <dl className="detail-grid">
          <Item label="Job ID" mono>{job.id}</Item><Item label="Saved">{dateLabel(job.createdAt)}</Item>
          <Item label="Container image" mono>{job.dockerImage || '—'}</Item><Item label="Hourly cap per provider">{job.maxPrice ?? '—'} ETH / hour</Item>
          <Item label="Providers assigned">{job.providerCount ?? '—'} / {job.k ?? '—'}</Item><Item label="Matching results">{job.consensus?.agreeing ?? '—'} / {job.consensus?.required ?? job.quorum ?? '—'}</Item>
          <Item label="Runtime">{job.runtimeSeconds == null ? '—' : `${job.runtimeSeconds} seconds`}</Item><Item label="Execution window">{job.window == null ? '—' : `${windowMinutes(job.window)} ${job.window === 60 ? 'minute' : 'minutes'}`}</Item>
          <Item label="Resources per provider">{resourceSummary(job.requirements)}</Item>
          <Item label="Amount spent">{job.spent == null ? '—' : formatEthWithUnit(job.spent)}</Item>
          {job.onChainJobId != null && <Item label="On-chain job ID" mono>{job.onChainJobId}</Item>}
        </dl>
        {(job.fundingError || job.error) && <p className="notice error" role="alert">{job.fundingError || job.error}</p>}
      </section>
      <section className="panel" aria-labelledby="result-heading">
        <div className="section-heading"><h2 id="result-heading">Result</h2></div>
        <dl className="detail-grid result-metadata">
          <Item label="Delivery">{job.delivery?.status ? statusLabel(job.delivery.status) : 'Not reported'}{job.delivery?.providersDelivered > 0 && job.providerCount ? ` · ${job.delivery.providersDelivered} of ${job.providerCount} providers` : ''}</Item>
          <Item label="Payment">{job.payment?.status ? statusLabel(job.payment.status) : 'Not reported'}</Item>
          {job.delivery?.receivedAt && <Item label="Output received">{timeLabel(job.delivery.receivedAt)}</Item>}
          {job.delivery?.verifiedAt && <Item label="Receipt verified">{timeLabel(job.delivery.verifiedAt)}</Item>}
          {job.payment?.settledAt && <Item label={job.payment.status === 'REFUNDED' ? 'Refunded' : 'Payment settled'}>{timeLabel(job.payment.settledAt)}</Item>}
          {job.payment?.paidToProviders != null && <Item label="Paid to providers">{formatEthWithUnit(job.payment.paidToProviders)}</Item>}
          {job.result?.retainedUntil && <Item label="Available until">{timeLabel(job.result.retainedUntil)}</Item>}
        </dl>
        {job.delivery?.error && <p className="notice error" role="alert">{job.delivery.error}</p>}
        {job.payment?.error && <p className="notice error" role="alert">{job.payment.error}</p>}
        {(job.resultHash || job.consensusResultHash) && <p className="result-hash mono"><span className="muted">Result hash </span>{job.resultHash || job.consensusResultHash}</p>}
        {job.canViewResults !== false ? job.result?.available ? <>
          <dl className="detail-grid">
            <Item label="Output content">{job.executionMode === 'demo' ? 'Demo fixture' : 'Hash verified'}</Item>
            <Item label="Delivery receipt">{job.result.receiptMode === 'offchain' ? 'Verified by coordinator' : job.result.receiptMode === 'local' || job.executionMode === 'local' ? 'Disabled in local mode' : job.result.receiptVerified ? 'Verified on chain' : 'Not yet verified on chain'}</Item>
          </dl>
          <button className="button primary" onClick={download} disabled={downloading}>{downloading ? 'Downloading…' : 'Download result'}</button>
        </> : <p className="muted">The result will appear here when verified output is available.</p>
          : <p className="muted">Results are available to the job owner.</p>}
        {resultError && <p className="notice error" role="alert">{resultError}</p>}
      </section>
      <p className="muted refresh-note">Updates every 5 seconds.</p>
    </>}
  </>;
}

function Item({ label, mono, children }) {
  return <div><dt>{label}</dt><dd className={mono ? 'mono' : undefined}>{children}</dd></div>;
}
