import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { livePorts, missionHome, policyPath, runPrTriageNode } from '../../../kit/pr-triage/node.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-OBSERVE-INCREMENTAL',
  title: 'Observe refreshes only changed PR receipts and heals a corrupt cursor',
  async run(ctx) {
    const root = ctx.universeRoot;
    const fixture = parse(readFileSync(policyPath(), 'utf8')).observe_sim;
    const prs: PrInfo[] = Array.from({ length: fixture.open_prs }, (_, i) => ({
      number: i + 1, state: 'OPEN', head: 'current', title: 'current', draft: false,
      author: '', files: [], base: 'main', updatedAt: new Date(i).toISOString(),
    }));
    // An older RED directory forces every cache miss through the carry reader.
    for (const p of prs) mkdirSync(join(pregateLaneDir('PREGATE-RED', root), p.number + '-old'), { recursive: true });
    const reads: number[] = [];
    const ports = await livePorts({
      stateRoot: root, listPrs: async () => prs, headTimes: () => new Map(),
      receipt(pr) { reads.push(pr); return null; },
    }, { seatRoot: root, cellOf: () => null });
    const path = join(missionHome(root), 'facts.json');
    const observe = async () => {
      reads.length = 0;
      const result = await runPrTriageNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: root } }, outputs: {} }, ports);
      assert.equal(result.outcome, 'ok');
      return JSON.parse(readFileSync(path, 'utf8')).prs as { pr: number; olderReceipt: boolean }[];
    };
    try {
      await observe();
      assert.equal(reads.length, prs.length);
      // Add older receipts to both folders. Only the changed PR should see one.
      for (const p of prs.slice(0, 2)) mkdirSync(join(pregateLaneDir('PREGATE-GREEN', root), p.number + '-old'), { recursive: true });
      prs[0]!.updatedAt = new Date(prs.length).toISOString();
      const start = performance.now();
      const rows = await observe();
      assert.ok(performance.now() - start < fixture.budget_ms);
      assert.deepEqual(reads, [prs[0]!.number]);
      assert.deepEqual(rows.slice(0, 2).map(r => r.olderReceipt), [true, false]);
      assert.deepEqual(rows.map(r => r.pr), prs.map(p => p.number));
      ctx.recorder.event('incremental', { open: rows.length, reads: [...reads] });
      writeFileSync(path, '{');
      assert.equal((await observe())[1]!.olderReceipt, true);
      assert.equal(reads.length, prs.length);
      // A single incomplete row invalidates the whole persisted cursor.
      const damaged = JSON.parse(readFileSync(path, 'utf8'));
      delete damaged.prs[0].updatedAt;
      writeFileSync(path, JSON.stringify(damaged));
      const repaired = await observe();
      assert.deepEqual(reads, prs.map(p => p.number));
      assert.deepEqual(repaired.map(r => r.pr), prs.map(p => p.number));
      const persisted = JSON.parse(readFileSync(path, 'utf8'));
      assert.deepEqual(persisted.prs.map((r: { updatedAt?: string }) => r.updatedAt), prs.map(p => p.updatedAt));
      prs[0]!.state = 'CLOSED';
      assert.deepEqual((await observe()).map(r => r.pr), prs.slice(1).map(p => p.number));
      assert.deepEqual(reads, []);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'PR receipt refresh', diff: String(error) };
    }
  },
}];
