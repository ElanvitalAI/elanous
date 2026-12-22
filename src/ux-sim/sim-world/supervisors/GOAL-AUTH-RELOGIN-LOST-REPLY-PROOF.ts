// AUTH-RELOGIN-LOST-REPLY — a login whose reply was lost is «unknown», never «ended».
// The real restoreAuth and its state file on a fake bridge and clock: no login, browser or credential is touched.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deviceAttemptCap } from '../../../auth/device.js';
import { pendingExpiry, restoreAuth } from '../../../kit/host-readiness/auth-restore.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { HostSweepResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'brain_login:grok', START = Date.parse('2026-12-22T01:00:00Z');
type Reply = 'signed-in' | 'lost' | 'timeout' | 'overtaken';

/** Each tick is one sweep of a fresh process: only the state file carries over. */
export async function relogin(ticks: { atMs: number; reply?: Reply; signedIn?: boolean }[]): Promise<{ starts: number; actions: string[]; pending: unknown }> {
  const root = mkdtempSync(join(tmpdir(), 'auth-lost-'));
  const dir = join(root, 'host-readiness', 'auth');
  const stateFile = () => join(dir, readdirSync(dir).find(f => f.endsWith('.json'))!);
  const host: HostFact = { host: 'synthetic-auth', source: 'ledger', state: 'active', roles: [], tags: ['body:grok=needs-login'],
    paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 1, note: null };
  let starts = 0; const actions: string[] = [];
  try {
    for (const t of ticks) {
      let green = false;
      const row = (): HostSweepResult => ({ host: host.host, kind: 'permanent', outcome: 'ready', failed: [], checks: [], why: '',
        passed: green ? [ID] : [], measuredAt: new Date(START + t.atMs).toISOString() });
      const out = await restoreAuth(root, host, loadReadinessPolicy(), row(), async () => row(), () => new Date(START + t.atMs), async () => {
        starts++; green = !!t.signedIn;
        if (t.reply === 'lost') throw Error('socket closed');
        if (t.reply === 'timeout') return { ok: false, code: 'timeout' };
        if (t.reply === 'overtaken') writeFileSync(stateFile(), JSON.stringify({ day: '2026-12-22', attempts: 2, pending: { id: 'newer', at: new Date(START + t.atMs).toISOString() } }));
        return { result: 'signed-in' };
      });
      actions.push((out.actions ?? []).map(a => a.replace(`${ID}:`, '')).join('+'));
    }
    return { starts, actions, pending: JSON.parse(readFileSync(stateFile(), 'utf8')).pending ?? null };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-AUTH-RELOGIN-LOST-REPLY-PROOF',
  title: 'A lost login reply never starts a second login beside a running one',
  async run(ctx) {
    const later = pendingExpiry(), wrong: string[] = [];
    const check = (name: string, got: { starts: number; actions: string[] }, starts: number, actions: string[]) => {
      ctx.recorder.event('auth-relogin-lost-reply', { name, ...got });
      if (got.starts !== starts || JSON.stringify(got.actions) !== JSON.stringify(actions)) wrong.push(`${name}: ${got.starts} ${got.actions.join(' | ')}`);
    };
    check('normal', await relogin([{ atMs: 0, reply: 'signed-in', signedIn: true }]), 1, ['relogin:signed-in+restored']);
    check('lost, still unknown, then expired', await relogin([{ atMs: 0, reply: 'lost' }, { atMs: later - 1 }, { atMs: later, reply: 'signed-in', signedIn: true }]),
      2, ['relogin:reply-lost', 'relogin:pending', 'relogin:signed-in+restored']);
    check('lost but the login had ended', await relogin([{ atMs: 0, reply: 'timeout', signedIn: true }]), 1, ['relogin:reply-lost+restored']);
    const late = await relogin([{ atMs: 0, reply: 'overtaken' }]);
    check('late reply', late, 1, ['relogin:late-reply-ignored']);
    if ((late.pending as { id?: string } | null)?.id !== 'newer') wrong.push('a late reply ended the newer attempt');
    const lostEveryTime = await relogin(Array.from({ length: deviceAttemptCap() + 1 }, (_, i) => ({ atMs: i * later, reply: 'lost' as const })));
    if (lostEveryTime.starts !== deviceAttemptCap() || lostEveryTime.actions.at(-1) !== 'handoff:daily-cap') wrong.push(`lost every time: ${lostEveryTime.starts} ${lostEveryTime.actions.join(' | ')}`);
    return wrong.length ? simWorldFailure(wrong.join(' || ')) : { ok: true };
  },
}];
