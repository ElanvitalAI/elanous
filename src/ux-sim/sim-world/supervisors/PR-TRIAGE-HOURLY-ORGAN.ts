import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-HOURLY-ORGAN', title: 'Gate retries, evidence for closure and sensitive PR protection',
  async run(ctx) {
    const root = ctx.universeRoot, home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const now = new Date('2026-12-20T00:00:00Z');
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const head = 'a'.repeat(40), merged = 'b'.repeat(40), number = 1;
    const prs: PrInfo[] = [{ number, head, base: 'main', draft: false, state: 'OPEN', title: 'Change',
      files: ['src/change.ts'], headRef: fleet.agentBranchPrefixes[0] + 'change', author: fleet.agentAuthors[0]! }];
    writeFileSync(join(home, 'ledger.jsonl'), JSON.stringify({ pr: number, head, cls: 'stale-head', mode: 'live',
      at: now.toISOString(), event: 'refused', why: 'fixture' }) + '\n');
    let valid = false; const calls: string[][] = [];
    const tick = () => triageRunOnce({ stateRoot: root, listPrs: async () => prs,
      headTimes: () => new Map([[head, now.getTime() - 24 * 3_600_000]]) }, livePrTriagePolicy()!, now,
      { enabled: true, force: true, started: Date.now() }, () => ({ ready: () => assert.fail('unexpected ready'),
        alive: () => false, incidents: () => ({ opened: [], open: 0 }), close: () => assert.fail('unexpected close') }),
      { board: [], queue: join(home, 'queue'), facts: new Map(), decide: async () => assert.fail('unexpected decision'), jobPorts: { repairHosts: () => [], door(argv) {
        calls.push([...argv]);
        if (argv[1] === 'smart-merge') return { ok: true, stdout: JSON.stringify({ result: 'merged', newHead: merged }) };
        return { ok: true, stdout: valid ? JSON.stringify({ key: 'job', kind: 'pregate-light', status: 'queued', params: { pr: String(number), head: merged } }) : 'unknown' };
      } } }, { seatRoot: root, cellOf: () => null });
    await tick();
    const rows = () => readFileSync(join(home, 'pr-triage.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { state: string });
    assert.equal(rows().at(-1)?.state, 'failed');
    valid = true; await tick(); await tick();
    assert.deepEqual(rows().map(row => row.state), ['failed', 'launched', 'launched-before']);
    assert.deepEqual(calls.map(c => c.slice(0, 2)), [['land', 'smart-merge'], ['job', 'submit'], ['job', 'submit']]);
    ctx.recorder.event('gate-retry', { rows: rows(), calls: calls.length });

    // Old age alone is not proof that the change landed or that its cell is green.
    const oldRoot = join(root, 'old-unverified'), oldHome = join(oldRoot, 'land-graph');
    mkdirSync(oldHome, { recursive: true });
    const policy = livePrTriagePolicy()!;
    let closed = 0;
    const oldRun = await triageRunOnce({ stateRoot: oldRoot, listPrs: async () => prs,
      headTimes: () => new Map([[head, now.getTime() - (policy.inactiveDays + 1) * 24 * 3_600_000]]) }, policy, now,
      { enabled: true, force: true, started: Date.now() }, () => ({ ready: () => ({ ok: true }),
        alive: () => false, incidents: () => ({ opened: [], open: 0 }), close: () => { closed++; return { ok: true }; } }),
      { board: [], queue: join(oldHome, 'queue'), facts: new Map(), decide: async () => assert.fail('unexpected decision'),
        jobPorts: { door: () => assert.fail('unexpected job') } }, { seatRoot: oldRoot, cellOf: () => null });
    const oldRows = readFileSync(join(oldHome, 'pr-triage.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { cls: string; state: string });
    assert.equal(closed, 0);
    assert.equal(oldRows.at(-1)?.cls, 'keep');
    assert.equal(oldRun.r.protectedClose(number, 'unverified').ok, false);
    assert.equal(closed, 0);
    ctx.recorder.event('unverified-old-head', { closed, row: oldRows.at(-1) });

    // A green receipt must not make a sensitive PR change state.
    const secureRoot = join(root, 'sensitive'), secureHome = join(secureRoot, 'land-graph');
    mkdirSync(secureHome, { recursive: true });
    const green = policy.greenStatuses[0]!;
    const receipt = join(pregateLaneDir('PREGATE-GREEN', secureRoot), `${number}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr: number, head, status: green, steps: [] }));
    writeFileSync(join(receipt, 'SUMMARY.json'), JSON.stringify({ head, status: green }));
    const sensitivePr = [{ ...prs[0]!, draft: true, files: ['src/auth/change.ts'] }];
    let stateChanges = 0;
    const secureRun = await triageRunOnce({ stateRoot: secureRoot, listPrs: async () => sensitivePr,
      headTimes: () => new Map([[head, now.getTime()]]) }, policy, now,
      { enabled: true, force: true, started: Date.now() }, () => ({
        ready: () => { stateChanges++; return { ok: true }; }, close: () => { stateChanges++; return { ok: true }; },
        alive: () => false, incidents: () => ({ opened: [], open: 0 }) }),
      { board: [], queue: join(secureHome, 'queue'), facts: new Map(), decide: async () => assert.fail('unexpected decision'),
        jobPorts: { door: () => assert.fail('unexpected job') } }, { seatRoot: secureRoot, cellOf: () => null });
    assert.equal(stateChanges, 0);
    assert.equal(existsSync(join(secureHome, 'queue')), false);
    assert.equal(secureRun.r.ledger[0]?.cls, 'keep');
    assert.equal(secureRun.r.protectedClose(number, 'unverified').ok, false);
    ctx.recorder.event('sensitive-green', { stateChanges, row: secureRun.r.ledger[0] });
    const moneyRoot = join(root, 'money-sensitive'), moneyHome = join(moneyRoot, 'land-graph');
    mkdirSync(moneyHome, { recursive: true });
    const moneyReceipt = join(pregateLaneDir('PREGATE-GREEN', moneyRoot), `${number}-${head.slice(0, 12)}-sim`);
    mkdirSync(moneyReceipt, { recursive: true });
    writeFileSync(join(moneyReceipt, 'receipt.json'), JSON.stringify({ pr: number, head, status: green, steps: [] }));
    writeFileSync(join(moneyReceipt, 'SUMMARY.json'), JSON.stringify({ head, status: green }));
    const moneyPr = [{ ...prs[0]!, draft: true, title: 'money change', files: ['src/payments/change.ts'] }];
    let moneyChanges = 0;
    await triageRunOnce({ stateRoot: moneyRoot, listPrs: async () => moneyPr,
      headTimes: () => new Map([[head, now.getTime()]]) }, policy, now,
      { enabled: true, force: true, started: Date.now() }, () => ({
        ready: () => { moneyChanges++; return { ok: true }; }, close: () => { moneyChanges++; return { ok: true }; },
        alive: () => false, incidents: () => ({ opened: [], open: 0 }) }),
      { board: [], queue: join(moneyHome, 'queue'), facts: new Map(), decide: async () => assert.fail('unexpected decision'),
        jobPorts: { door: () => assert.fail('unexpected job') } }, { seatRoot: moneyRoot, cellOf: () => null });
    assert.equal(moneyChanges, 0, `money-sensitive PR mutations: expected 0, observed ${moneyChanges}`);
    return { ok: true };
  },
}];
