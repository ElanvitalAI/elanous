import { AssertionError, deepStrictEqual, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { appendKnob, knobPath, loadElanLedgerPolicy, readKnobs, sweepKnobs, type KnobRow } from '../../../kit/elan-ledger/index.js';
import { frozenKnobLines } from '../../../kit/elan-ledger/knob.js';
import { MIN_MS } from '../../../kit/elan-ledger/policy.js';
import { fireReceiptsPath } from '../../../kit/fire/index.js';
import { activeClamps, activeHostClamps } from '../../../kit/res-organs/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-KNOB-FREEZE-TTL-PASS',
  title: 'Guardian retries expired freezes but preserves recent and indefinite freezes',
  async run(ctx) {
    try {
    const start = Date.parse('2026-12-20T02:39:00Z');
    const at = (minutes: number) => new Date(start + minutes * MIN_MS);
    for (const [age, legacy] of [[10080, false], [30, false], [10080, true]] as const) {
      const stateRoot = join(ctx.universeRoot, `${age}-${legacy}`);
      const shipped = loadElanLedgerPolicy();
      const { freezeTtlMin: _ttl, ...withoutTtl } = shipped.knob;
      const policy = legacy ? { ...shipped, knob: withoutTtl } : shipped;
      const file = knobPath(stateRoot, 'GUARDIAN', policy);
      const host = 'worker';
      const probes = [{ host, reachable: true, load1: 60, ncpu: 10 }];
      const names = [`guardian.clamp.test.host.${host}`, 'guardian.clamp.test.cap'];
      const since = at(-age).toISOString();
      for (const knob of names) {
        const row: KnobRow = { kind: 'knob', elan: 'GUARDIAN', knob, id: knob, status: 'reverted', at: since,
          from: 1, to: 0, clamp: [0, 1], reason: 'overload', verify_at: since, revert_if: 'test.queue > 4' };
        appendKnob(file, [row, { ...row, id: knob + ':freeze', status: 'frozen' }]);
      }
      const expired = age === 10080 && !legacy;
      deepStrictEqual(frozenKnobLines(stateRoot, 'GUARDIAN', at(0), policy), names.map(name =>
        `frozen knobs: ${name} since ${since} (${age}m) · ttl ${legacy ? 'none' : '120m'}${expired ? ' · expired — next change re-tests' : ''}`));
      const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      for (let m = 0; m <= 12; m += 2) {
        const now = at(m);
        runResidentPulse({
          stateRoot, now, memory, onlySub: 'neuron', probes: () => probes, post: () => 1, beat: () => {},
          ...(legacy ? { ledgerPolicy: policy } : {}),
          credentials: () => [], scanSecrets: () => [], supervisors: () => [], fuelSnapshot: () => null, refreshFuel: () => {},
          heavy: () => ({
            view: { now, probes, procs: new Map(), registry: new Map(), ready: null, hands: null },
            ports: { memory, post: () => 1, writeRoute: () => {}, kill: () => ({ killed: [], skipped: [] }), audit: () => {} },
            close: () => {},
          }),
          stageHosts: () => [host], stageCap: stage => stage === 'test' ? 6 : null, stageQueue: () => 4,
        });
      }
      const receipts = readFileSync(fireReceiptsPath(stateRoot, 'guardian'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const cut = receipts.find(r => r.action === 'input-cut');
      strictEqual(cut?.ok, expired);
      const rows = readKnobs(file);
      deepStrictEqual(rows.slice(4).map(r => [r.knob, r.status]), expired ? names.map(name => [name, 'applied']) : []);
      deepStrictEqual(activeHostClamps(stateRoot, +at(12)), expired ? { test: [host] } : {});
      deepStrictEqual(activeClamps(stateRoot, +at(12)), expired ? { test: 5 } : {});
      if (!expired) strictEqual(JSON.stringify(cut).includes('is frozen'), true);
      else {
        deepStrictEqual(frozenKnobLines(stateRoot, 'GUARDIAN', at(12)), []);
        const sweep = sweepKnobs(rows, new Date(rows[4]!.verify_at), () => 5, policy, () => 'OP');
        deepStrictEqual(sweep.rows.filter(r => r.status === 'frozen').map(r => r.knob), names);
        strictEqual(sweep.escalations.length, 2);
      }
      ctx.recorder.event('freeze-retry', { age, legacy, cut: cut?.ok, statuses: rows.slice(4).map(r => r.status) });
    }
    return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return { ok: false, reason: 'freeze-retry', diff: error.message };
      throw error;
    }
  },
}];