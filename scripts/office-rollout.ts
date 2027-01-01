import { runOfficeRollout, type Receipt } from '../src/platform/office-rollout.js';
import { chatCardLabel, type ChatCard } from '../src/domains/chat-card.js';

export function rolloutSummary({ rows }: Receipt) {
  const blocked = rows.filter(row => row.reason === 'av-blocked').length;
  const unknown = rows.filter(row => row.reason === 'remote-outcome-unknown').length;
  const installFailed = rows.filter(row => row.reason === 'install-failed').length;
  const clockSkew = rows.filter(row => row.reason === 'clock-skew').length;
  const items = [
    ...(blocked ? [{ reason: 'av-blocked', count: blocked, note: chatCardLabel('rollout.avBlocked') }] : []),
    ...(unknown ? [{ reason: 'remote-outcome-unknown', count: unknown, note: 'The remote outcome is unknown. Inspect the PC before retrying.' }] : []),
    ...(installFailed ? [{ reason: 'install-failed', count: installFailed, note: 'Installation failed. Inspect the PC before retrying.' }] : []),
    ...(clockSkew ? [{ reason: 'clock-skew', count: clockSkew, note: 'A PC clock differs from the controller. Correct it before retrying; see the receipt for affected PCs.' }] : []),
  ];
  const card: ChatCard | undefined = items.length ? {
    card: 'chat-card@1', kind: 'status-list', version: 1,
    data: { items },
    source: { adapters: ['office-rollout'], at: new Date().toISOString() }, actions: [],
  } : undefined;
  return { total: rows.length, verified: rows.filter(r => r.status === 'verified').length, card };
}

export async function officeRolloutEntry(args: string[], options: Omit<Parameters<typeof runOfficeRollout>[0], 'retry'> = {}) {
  if (args.some(arg => arg !== '--retry')) throw new Error('Invalid arguments');
  return runOfficeRollout({ ...options, retry: args.includes('--retry') });
}

if (import.meta.main) {
  try {
    const receipt = await officeRolloutEntry(process.argv.slice(2));
    // Customer inventory stays in the user-scope receipt, never stdout/logs.
    console.log(JSON.stringify(rolloutSummary(receipt)));
    process.exitCode = receipt.rows.every(r => r.status === 'verified') ? 0 : 1;
  } catch { console.error('Rollout unavailable. Check the user-scope plan, receipt and active lock.'); process.exitCode = 1; }
}
