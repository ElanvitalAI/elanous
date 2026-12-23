import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { frozenKnobLines } from '../../../kit/elan-ledger/knob.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { appendKnob, knobPath, loadElanLedgerPolicy, readKnobs, sweepKnobs, type KnobRow } from '../../../kit/elan-ledger/index.js';
import { MIN_MS } from '../../../kit/elan-ledger/policy.js';
import { fireReceiptsPath } from '../../../kit/fire/index.js';
import { activeClamps, activeHostClamps } from '../../../kit/res-organs/index.js';
import { simCli } from '../../in-process-cli.js';

const start = Date.parse('2026-12-20T02:39:00Z');
const week = 7 * 24 * 60;
const at = (minutes: number) => new Date(start + minutes * MIN_MS);

for (const [age, legacy] of [[week, false], [120, false], [105, false], [30, false], [week, true]] as const) {
  test(`host overload after ${age}m with ${legacy ? 'no TTL' : 'shipped TTL'}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'overload-'));
    try {
      const shipped = loadElanLedgerPolicy();
      expect(shipped.knob.freezeTtlMin).toBe(120);
      const { freezeTtlMin: _ttl, ...withoutTtl } = shipped.knob;
      const policy = legacy ? { ...shipped, knob: withoutTtl } : shipped;
      const file = knobPath(stateRoot, 'GUARDIAN', policy);
      const probes = [{ host: basename(stateRoot).toLowerCase(), reachable: true, load1: 60, ncpu: 10 }];
      const host = probes[0]!.host;
      const names = [`guardian.clamp.test.host.${host}`, 'guardian.clamp.test.cap'];
      const since = at(-age).toISOString();
      for (const knob of names) {
        const row: KnobRow = { kind: 'knob', elan: 'GUARDIAN', knob, id: knob, status: 'reverted', at: since,
          from: 1, to: 0, clamp: [0, 1], reason: 'overload', verify_at: since, revert_if: 'test.queue > 4' };
        appendKnob(file, [row, { ...row, id: knob + ':freeze', status: 'frozen' }]);
      }
      const expired = age >= 120 && !legacy;
      expect(frozenKnobLines(stateRoot, 'GUARDIAN', at(0), policy)).toEqual(names.map(name =>
        `frozen knobs: ${name} since ${since} (${age}m) · ttl ${legacy ? 'none' : '120m'}${expired ? ' · expired — next change re-tests' : ''}`));
      if (expired) {
        const args = ['loop', 'agent', 'guardian', 'status'];
        const result = await simCli(args, { mode: 'spawn', stateRoot, allowPaths: [args.slice(0, 3)] });
        expect(result.stdout).toContain(`frozen knobs: ${names[0]} since ${since}`);
      }
      const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const post = () => 1;
      for (let m = 0; m <= 12; m += 2) {
        const now = at(m);
        runResidentPulse({
          stateRoot, now, memory, onlySub: 'neuron', probes: () => probes, post, beat: () => {},
          ...(legacy ? { ledgerPolicy: policy } : {}),
          credentials: () => [], scanSecrets: () => [], supervisors: () => [], fuelSnapshot: () => null, refreshFuel: () => {},
          heavy: () => ({
            view: { now, probes, procs: new Map(), registry: new Map(), ready: null, hands: null },
            ports: { memory, post, writeRoute: () => {}, kill: () => ({ killed: [], skipped: [] }), audit: () => {} },
            close: () => {},
          }),
          stageHosts: () => [host], stageCap: stage => stage === 'test' ? 6 : null, stageQueue: () => 4,
        });
      }
      const receipts = readFileSync(fireReceiptsPath(stateRoot, 'guardian'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const cut = receipts.find(r => r.action === 'input-cut');
      expect(cut?.ok).toBe(expired);
      const rows = readKnobs(file);
      expect(rows.slice(4).map(r => [r.knob, r.status])).toEqual(expired ? names.map(name => [name, 'applied']) : []);
      expect(activeHostClamps(stateRoot, +at(12))).toEqual(expired ? { test: [host] } : {});
      expect(activeClamps(stateRoot, +at(12))).toEqual(expired ? { test: 5 } : {});
      if (!expired) {
        expect(JSON.stringify(cut)).toContain('is frozen');
        return;
      }
      expect(frozenKnobLines(stateRoot, 'GUARDIAN', at(12))).toEqual([]);
      const sweep = sweepKnobs(rows, new Date(rows[4]!.verify_at), () => 5, policy, () => 'OP');
      expect(sweep.rows.filter(r => r.status === 'frozen').map(r => r.knob)).toEqual(names);
      expect(sweep.escalations).toHaveLength(2);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
}
