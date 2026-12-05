// The job form: validation before anything is sent, what a valid job sends, and that a retry
// after a failed request reuses the same idempotency key (so the server can't save it twice).
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import JobForm from '../../src/components/JobForm';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const fill = values => {
  for (const [label, value] of Object.entries(values)) fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const VALID = { 'Job name': 'render frames', 'Container image': 'alpine:3.20', 'Hourly cap per provider (ETH)': '0.01' };

describe('JobForm', () => {
  test('an empty form shows its errors, focuses the first one and sends nothing', () => {
    const api = { createJob: vi.fn() };
    render(<JobForm api={api} onCreated={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(api.createJob).not.toHaveBeenCalled();
    const name = screen.getByLabelText('Job name');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(name);
  });

  test('a valid job is sent with an idempotency key, and the new job id is reported', async () => {
    const api = { createJob: vi.fn().mockResolvedValue({ job: { id: '42' } }) };
    const onCreated = vi.fn();
    render(<JobForm api={api} onCreated={onCreated} />);
    fill(VALID);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith('42'));
    const [payload, key] = api.createJob.mock.calls[0];
    expect(payload).toMatchObject({ name: 'render frames', maxPrice: '0.01' });
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('a failed request shows the error, and retrying the same input reuses the same key', async () => {
    const api = { createJob: vi.fn().mockRejectedValueOnce(new Error('Server unavailable')).mockResolvedValue({ job: { id: '7' } }) };
    render(<JobForm api={api} onCreated={vi.fn()} />);
    fill(VALID);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect((await screen.findByRole('alert')).textContent).toBe('Server unavailable');
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await vi.waitFor(() => expect(api.createJob).toHaveBeenCalledTimes(2));
    expect(api.createJob.mock.calls[1][1]).toBe(api.createJob.mock.calls[0][1]);
  });

  test('changing the input after a failure gets a new key (it is a different job)', async () => {
    const api = { createJob: vi.fn().mockRejectedValueOnce(new Error('Server unavailable')).mockResolvedValue({ job: { id: '8' } }) };
    render(<JobForm api={api} onCreated={vi.fn()} />);
    fill(VALID);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await screen.findByRole('alert');
    fill({ 'Job name': 'render more frames' });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await vi.waitFor(() => expect(api.createJob).toHaveBeenCalledTimes(2));
    expect(api.createJob.mock.calls[1][1]).not.toBe(api.createJob.mock.calls[0][1]);
  });
});

// On a server with a contract, saving checks that the signed-in wallet can escrow the job's
// maximum cost (cap × providers × window) plus submission gas.
describe('JobForm escrow check', () => {
  const chainConfig = { executionMode: 'chain', chain: { chainId: 11155111, address: '0x2222222222222222222222222222222222222222' } };
  const wallet = (balanceEth, chainId = '0xaa36a7') => ({
    request: vi.fn(async ({ method }) => {
      if (method === 'eth_accounts') return ['0x1111111111111111111111111111111111111111'];
      if (method === 'eth_chainId') return chainId;
      if (method === 'eth_getBalance') return `0x${(BigInt(Math.round(balanceEth * 1e6)) * 10n ** 12n).toString(16)}`;
      if (method === 'eth_gasPrice') return '0x1';
      throw new Error(`unexpected ${method}`);
    }),
  });
  afterEach(() => { delete window.ethereum; });

  test('a job whose escrow is more than the wallet holds is not saved, and the form says what fits', async () => {
    window.ethereum = wallet(0.02); // 1 ETH/h × 3 providers × 60 min = 3 ETH
    const api = { getConfig: vi.fn().mockResolvedValue(chainConfig), createJob: vi.fn() };
    render(<JobForm api={api} onCreated={vi.fn()} />);
    fill({ ...VALID, 'Hourly cap per provider (ETH)': '1' });
    expect((await screen.findByText(/Maximum escrow/)).textContent).toMatch(/3 ETH/);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    const message = await screen.findByText(/This job escrows up to 3 ETH \(3 providers × 60 min/);
    expect(message.textContent).toMatch(/Lower the hourly cap to 0\.005333 ETH or less/);
    expect(api.createJob).not.toHaveBeenCalled();
  });

  test('the escrow follows the window and provider count, and a job that fits is saved', async () => {
    window.ethereum = wallet(0.02);
    const api = { getConfig: vi.fn().mockResolvedValue(chainConfig), createJob: vi.fn().mockResolvedValue({ job: { id: '9' } }) };
    const onCreated = vi.fn();
    render(<JobForm api={api} onCreated={onCreated} />);
    fill({ ...VALID, 'Hourly cap per provider (ETH)': '0.01', 'Execution window (minutes)': '30', 'Provider count': '2', 'Required matching results': '2' });
    expect((await screen.findByText(/Maximum escrow/)).textContent).toMatch(/0\.01 ETH.*2 providers × 30 min/);
    await screen.findByText(/Wallet: 0\.02 ETH/);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith('9'));
  });

  test('a wallet on another network blocks saving with the reason', async () => {
    window.ethereum = wallet(1, '0x1');
    const api = { getConfig: vi.fn().mockResolvedValue(chainConfig), createJob: vi.fn() };
    render(<JobForm api={api} onCreated={vi.fn()} />);
    fill(VALID);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Switch your wallet to chain 11155111/);
    expect(api.createJob).not.toHaveBeenCalled();
  });
});
