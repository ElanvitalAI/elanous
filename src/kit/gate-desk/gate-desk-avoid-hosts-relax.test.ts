import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { DEFAULT_HOSTS } from '../resource-facts/defaults.js';
import { fileDeskStore, submit } from './index.js';
import { loadJobKinds } from './live.js';

const ref = 'land/GOAL-GATE-DESK-AVOID-HOSTS-RELAX-PROOF';
test('same head replaces explicit exclusions, preserves failure history and audits only changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-relax-'));
  try {
    const store = fileDeskStore(root);
    const kinds = loadJobKinds();
    const events: Record<string, unknown>[] = [];
    store.event = row => { events.push(row); };
    const [busy, keep, failed] = DEFAULT_HOSTS.filter(h => h.roles.includes('gate')).map(h => h.host) as [string, string, string];
    const params = { pr: '1', head: 'abc' };
    const ask = (avoid_hosts?: string) => submit(store, kinds, { kind: 'pregate-light', by: 'OP',
      params: { ...params, ...(avoid_hosts === undefined ? {} : { avoid_hosts, avoid_reason: 'load recovered' }) } }, Date.now()).job;
    const first = submit(store, kinds, { kind: 'pregate-light', by: 'SIM',
      params: { ...params, avoid_hosts: [busy, keep, failed].join(','), avoid_log: failed } }, Date.now()).job;
    const next = ask(keep);
    expect(next.params.avoid_hosts).toBe([keep, failed].join(','));
    expect(next).toMatchObject({ key: first.key, queuedAt: first.queuedAt, attempt: first.attempt });
    expect(events.at(-1)).toMatchObject({ ev: 'avoid-updated', key: first.key, by: 'OP', why: 'load recovered', before: first.params.avoid_hosts, avoid: next.params.avoid_hosts });
    const count = events.length;
    expect(ask(keep)).toEqual(next);
    expect(ask()).toEqual(next);
    expect(events.length).toBe(count);
    expect(ask([busy, keep].join(',')).params.avoid_hosts).toBe(first.params.avoid_hosts);
    expect(ask('').params.avoid_hosts).toBe(failed);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test(ref, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'desk-relax-sim-'));
  try {
    const { receipt } = await runSimKit({ ref, seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null });
    expect(receipt.verdict, JSON.stringify(receipt.runs)).toBe('green');
    expect(receipt.totals).toMatchObject({ pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
