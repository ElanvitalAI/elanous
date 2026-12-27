import { runOfficeRollout, type Receipt } from '../src/platform/office-rollout.js';
import { chatCardLabel, type ChatCard } from '../src/domains/chat-card.js';

export function rolloutSummary({ rows }: Receipt) {
  const blocked = rows.filter(row => row.reason === 'av-blocked').length;
  const card: ChatCard | undefined = blocked ? {
    card: 'chat-card@1', kind: 'status-list', version: 1,
    data: { items: [{ reason: 'av-blocked', count: blocked, note: chatCardLabel('rollout.avBlocked') }] },
    source: { adapters: ['office-rollout'], at: new Date().toISOString() }, actions: [],
  } : undefined;
  return { total: rows.length, verified: rows.filter(r => r.status === 'verified').length, card };
}

if (import.meta.main) {
  try {
    if (process.argv.slice(2).some(arg => arg !== '--retry')) throw new Error();
    const receipt = await runOfficeRollout({ retry: process.argv.includes('--retry') });
    // Customer inventory stays in the user-scope receipt, never stdout/logs.
    console.log(JSON.stringify(rolloutSummary(receipt)));
    process.exitCode = receipt.rows.every(r => r.status === 'verified') ? 0 : 1;
  } catch { console.error('Rollout unavailable. Check the user-scope plan, receipt and active lock.'); process.exitCode = 1; }
}
