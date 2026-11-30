// The job page: the status badge and phase note for each server status, the blockchain submit
// and cancel actions, the refund button, result download, and how a paid job is shown (B8 in TESTING_PLAN.md).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../src/chain', () => ({ cancelStoredJob: vi.fn(), collectFunds: vi.fn(), readProviderBalances: vi.fn(), submitStoredJob: vi.fn() }));
const chain = await import('../../src/chain');
const { default: JobDetail } = await import('../../src/components/JobDetail');

const config = { executionMode: 'chain', chain: { chainId: 31337, address: '0x2222222222222222222222222222222222222222' } };
const job = overrides => ({ id: '5', name: 'render', status: 'PENDING', executionMode: 'chain', submittedAt: null,
  canSubmit: true, canCancel: true, canViewResults: true, result: { available: false }, ...overrides });
const api = (j, extra = {}) => ({ getJob: vi.fn().mockResolvedValue({ job: j }), getConfig: vi.fn().mockResolvedValue(config), cancelJob: vi.fn(), getResult: vi.fn(), ...extra });
const badge = async () => (await screen.findByRole('heading', { level: 1 })).parentElement.querySelector('.status');

beforeEach(() => { vi.spyOn(window, 'confirm').mockReturnValue(true); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('JobDetail', () => {
  test.each([
    ['COMMIT_PHASE', 'running', 'Commit phase'],
    ['REVEAL_PHASE', 'verifying', 'Reveal phase'],
    ['NO_QUORUM', 'failed', 'No quorum'],
    ['CANCELED', 'canceled', 'Canceled'],
  ])('status %s shows a "%s" badge labelled "%s"', async (status, phase, label) => {
    render(<JobDetail api={api(job({ status, submittedAt: '2026-11-17T00:00:00Z', canCancel: false }))} id="5" />);
    const el = await badge();
    expect(el.textContent).toBe(label);
    expect(el.className).toContain(phase);
  });

  // B8: PAYOUT is the server's final status for a paid job, so it is shown as completed.
  test('a paid job (PAYOUT) is shown as completed', async () => {
    render(<JobDetail api={api(job({ status: 'PAYOUT', submittedAt: '2026-11-17T00:00:00Z', canCancel: false }))} id="5" />);
    expect((await badge()).className).toContain('completed');
  });

  test('a saved job not yet on chain offers "Submit to blockchain", and submitting shows the transaction', async () => {
    chain.submitStoredJob.mockResolvedValue({ hash: '0xfeed' });
    const j = job();
    render(<JobDetail api={api(j)} id="5" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Submit to blockchain' }));
    expect((await screen.findByText(/Transaction sent:/)).textContent).toContain('0xfeed');
    expect(chain.submitStoredJob).toHaveBeenCalledWith(j, config, window.ethereum, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  test('after submitting, the cancel button comes back once the server has seen the submission', async () => {
    chain.submitStoredJob.mockResolvedValue({ hash: '0xfeed' });
    const pending = job();
    const client = api(pending);
    render(<JobDetail api={client} id="5" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Submit to blockchain' }));
    await screen.findByText(/Transaction sent:/);
    expect(screen.queryByRole('button', { name: 'Cancel job', exact: true })).toBeNull();
    client.getJob.mockResolvedValue({ job: { ...pending, submittedAt: '2026-11-17T00:00:00Z' } });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: 'Cancel job and refund escrow' })).toBeTruthy();
  });

  test('cancelling a job that is on chain goes through the wallet; one that is not goes to the server', async () => {
    const onChain = job({ submittedAt: '2026-11-17T00:00:00Z' });
    render(<JobDetail api={api(onChain)} id="5" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel job and refund escrow' }));
    await vi.waitFor(() => expect(chain.cancelStoredJob).toHaveBeenCalledWith(onChain, config, window.ethereum));
    cleanup();

    const local = api(job({ executionMode: 'local' }));
    render(<JobDetail api={local} id="5" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel job' }));
    await vi.waitFor(() => expect(local.cancelJob).toHaveBeenCalledWith('5'));
    expect(chain.cancelStoredJob).toHaveBeenCalledTimes(1);
  });

  test('declining the confirmation cancels nothing', async () => {
    window.confirm.mockReturnValue(false);
    const local = api(job({ executionMode: 'local' }));
    render(<JobDetail api={local} id="5" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel job' }));
    expect(local.cancelJob).not.toHaveBeenCalled();
  });

  test('a verified result downloads under a safe file name', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:result');
    URL.revokeObjectURL = vi.fn();
    const clicked = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { clicked.push(this.download); });
    const done = job({ status: 'PAYOUT', submittedAt: '2026-11-17T00:00:00Z', canCancel: false,
      result: { available: true, filename: '../../etc/passwd', receiptMode: 'offchain' } });
    const withResult = api(done, { getResult: vi.fn().mockResolvedValue(new Blob(['tar'])) });
    render(<JobDetail api={withResult} id="5" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download result' }));
    await vi.waitFor(() => expect(clicked).toHaveLength(1));
    expect(clicked[0]).toBe('.._.._etc_passwd');
    expect(screen.getByText('Verified by coordinator')).toBeTruthy();
  });

  test('results are only offered to the job owner', async () => {
    render(<JobDetail api={api(job({ status: 'PAYOUT', canViewResults: false, canCancel: false, submittedAt: '2026-11-17T00:00:00Z' }))} id="5" />);
    expect(await screen.findByText('Results are available to the job owner.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download result' })).toBeNull();
  });

  describe('refund', () => {
    const buyer = '0x1111111111111111111111111111111111111111';
    const other = '0x3333333333333333333333333333333333333333';
    const failed = job({ status: 'NO_QUORUM', submittedAt: '2026-11-17T00:00:00Z', canCancel: false, submitWallet: buyer });
    const balances = (credits, wallet = buyer) => ({ wallet, account: buyer, credits, stake: 0n });
    const button = name => screen.findByRole('button', { name });

    test('a refund still in the contract can be collected, and the button is disabled once it is', async () => {
      chain.readProviderBalances.mockResolvedValue(balances(30n));
      chain.collectFunds.mockImplementation(async () => {
        chain.readProviderBalances.mockResolvedValue(balances(0n));
        return { hash: '0xabc', wei: 30n };
      });
      render(<JobDetail api={api(failed)} id="5" />);
      const collect = await button('Collect refund');
      await vi.waitFor(() => expect(collect.disabled).toBe(false));
      expect(chain.readProviderBalances).toHaveBeenCalledWith(config, window.ethereum, expect.objectContaining({ account: buyer }));
      fireEvent.click(collect);
      expect((await button('Refund collected')).disabled).toBe(true);
      expect(screen.getByText(/It has been collected to your wallet\./)).toBeTruthy();
      expect(chain.collectFunds).toHaveBeenCalledTimes(1);
    });

    test('a refund collected earlier shows as collected when the page loads', async () => {
      chain.readProviderBalances.mockResolvedValue(balances(0n));
      render(<JobDetail api={api(failed)} id="5" />);
      expect((await button('Refund collected')).disabled).toBe(true);
      expect(screen.queryByRole('button', { name: 'Collect refund' })).toBeNull();
    });

    test('another wallet connected: the button waits for the wallet that submitted the job', async () => {
      chain.readProviderBalances.mockResolvedValue(balances(30n, other));
      render(<JobDetail api={api(failed)} id="5" />);
      expect(await screen.findByText(new RegExp(`Switch your wallet to ${buyer}`))).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Collect refund' }).disabled).toBe(true);
    });

    test('if the balance cannot be read, the button stays usable so a click explains why', async () => {
      chain.readProviderBalances.mockRejectedValue(new Error('Connect an Ethereum wallet first.'));
      chain.collectFunds.mockRejectedValue(new Error('Connect an Ethereum wallet first.'));
      render(<JobDetail api={api(failed)} id="5" />);
      const collect = await button('Collect refund');
      await vi.waitFor(() => expect(collect.disabled).toBe(false));
      fireEvent.click(collect);
      expect((await screen.findByRole('alert')).textContent).toContain('Connect an Ethereum wallet first.');
    });
  });
});
