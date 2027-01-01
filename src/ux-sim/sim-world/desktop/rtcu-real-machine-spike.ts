import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { runScenario, type ScenarioTransport } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';

const hash = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
const head = 'a'.repeat(40);
const pass = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'].map(id =>
  JSON.stringify({ id, result: 'pass', sha256: hash, ms: 31, ...(id === 'doctor' ? { rc: 0 } : {}),
    ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 29 } } : {}) }));

export function replay(root: string, pr: number, lines: string[], frame = 'frame') {
  const store = winStore(root, () => 'b'.repeat(40));
  const host = { host: 'host-a', tags: ['os:windows', 'role:win-test'], roles: [], hq: false, paid: false,
    paidApproved: false, health: 'healthy' } as const;
  return {
    store, root, pr, head, scenario: 'first-run-no-wsl', hosts: [{ ...host, hq: true, host: 'host-b' }, host],
    transport(alias: string, dir: string): ScenarioTransport {
      assert.equal(alias, 'host-a');
      return {
        async deploy(steps) {
          assert.deepEqual(steps.map(s => s.id), ['install','first-window','no-wsl','doctor','atelier']);
        },
        async *run() { yield* lines; },
        async stop() { return true; },
        // ps1-encoding: not-ps1 preserve simulated screenshot artifact bytes
        async fetch(files) { for (const file of files) writeFileSync(join(dir, file), frame); },
      };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-REAL-MACHINE-SPIKE',
  title: 'Windows UIA replay records pass and fail, hands UAC to OP',
  async run(ctx) {
    const cases = [
      [101, pass, 'pass', 'receipt-pass'],
      [102, [...pass.slice(0, 2), JSON.stringify({ id: 'no-wsl', result: 'fail', sha256: hash, ms: 42 })], 'fail', 'receipt-fail'],
      [103, ['{"id":"install","result":"needs-human","reason":"uac","ms":9}'], 'needs-human', 'missing'],
      [104, ['{"id":"install","result":"timeout","ms":120001}'], 'fail', 'receipt-fail'],
      [106, [...pass.slice(0, -1), '{"id":"atelier","result":"fail","reason":"stale-window","ms":42}'], 'fail', 'receipt-fail'],
      [105, ['{'], 'fail', 'receipt-fail'],
    ] as const;
    for (const [pr, lines, result, decision] of cases) {
      const args = replay(ctx.universeRoot, pr, [...lines]);
      const outcome = await runScenario(args);
      assert.equal(outcome.result, result);
      const receipts = args.store.show(pr);
      assert.deepEqual(receipts.map(r => r.result), decision === 'missing' ? [] : [result]);
      assert.equal(args.store.decide({ number: pr, head, files: ['scripts/win/setup.ps1'] }), decision);
      if (pr === 106) {
        assert.equal(outcome.reason, 'stale-window');
        assert(receipts[0].result === 'fail');
        assert.equal(receipts[0].rows, '4 pass · 1 fail');
        assert(outcome.log);
        const evidence = JSON.parse(readFileSync(join(args.root, winPolicy().receipt_dir, outcome.log), 'utf8'));
        assert.equal(evidence.reason, 'stale-window');
        assert.deepEqual(evidence.rows.at(-1), { id: 'atelier', result: 'fail', reason: 'stale-window', ms: 42 });
      }
      if (outcome.log) {
        const log = readFileSync(join(args.root, winPolicy().receipt_dir, outcome.log), 'utf8');
        if (decision === 'receipt-pass') assert(log.includes('atelier pass 9dff50df08c6 31ms'));
        if (pr === 102) assert(log.includes('no-wsl fail 9dff50df08c6 42ms'));
      }
      ctx.recorder.event('desktop.uia-receipt', { pr, result, decision });
    }
    return { ok: true };
  },
}];
