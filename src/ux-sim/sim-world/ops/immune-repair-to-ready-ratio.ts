import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRepairRow } from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { repairReadyKpi } from '../../../kit/immune/repair-ready.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-REPAIR-TO-READY-RATIO',
  title: 'Repair to ready KPI row',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-22T12:00:00Z');
    const cases = [
      { part: 'C1.1 CLI exit and matching output rows with one landed repair', event: { repairs: 1, ready: 1 }, expect: 'repair_to_ready_ratio · 1.000 · 1/1 repaired heads ready' },
      { part: 'E1.1 CLI exit and matching output rows with no repairs', event: { repairs: 0, ready: 0 }, expect: 'repair_to_ready_ratio · unmeasured' },
      { part: 'U1.1 CLI exit and matching output rows with two landed repairs out of four', event: { repairs: 4, ready: 2 }, expect: 'repair_to_ready_ratio · 0.500 · 2/4 repaired heads ready' },
    ];
    const failures: string[] = [];
    for (const { part, event, expect } of cases) {
      const caseRoot = join(root, 'sealed-cases', part.split(' ')[0]);
      const ledgerDir = join(caseRoot, 'land-graph');
      mkdirSync(ledgerDir, { recursive: true });
      writeFileSync(join(ledgerDir, 'repair-lane.jsonl'), '');
      writeFileSync(join(ledgerDir, 'ledger.jsonl'), '');
      for (let pr = 1; pr <= event.repairs; pr++) {
        appendRepairRow(caseRoot, { at: '2026-12-22T11:59:59Z', pr, head: 'old', newHead: 'new', result: 'repaired', why: 'fixture', synthetic: false });
        if (pr <= event.ready) appendLedger(caseRoot, { at: '2026-12-22T12:00:00Z', mode: 'live', pr, head: 'new', event: 'landed' });
      }
      const previous = process.env.ELANOUS_STATE_DIR;
      const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      let output = '';
      let observed = '';
      try {
        process.env.ELANOUS_STATE_DIR = caseRoot;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        const status = await runFedKpiCli({ window: '2h' }, { now: () => new Date(now), observeIdle: async () => null, print: text => { output = text; } });
        const rows = output.split('\n').filter(line => line.startsWith('repair_to_ready_ratio · '));
        observed = `exit ${status}, ${rows.length} KPI rows: ${JSON.stringify(rows)}`;
        if (status !== 0 || rows.length !== 1 || !(rows[0] === expect || rows[0].startsWith(expect + ' in '))) {
          failures.push(`${part}: expected exit 0 and exactly one ${expect}, observed ${observed}`);
        }
      } catch (error) {
        failures.push(`${part}: expected ${expect}, observed exception ${String(error)}`);
      } finally {
        if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = previous;
        if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
      }
    }
    if (failures.length) throw new Error(failures.join('\u2028'));
    { const observed = repairReadyKpi(root, now).line; assert.equal(observed, 'repair_to_ready_ratio · unmeasured', `E1 KPI text with an empty root: expected repair_to_ready_ratio · unmeasured, observed ${JSON.stringify(observed)}`); }
    const at = '2026-12-22T11:59:59Z';
    for (const pr of [1, 1, 2, 3]) {
      appendRepairRow(root, { at, pr, head: 'old', newHead: 'new', result: 'repaired', why: 'fixture', synthetic: false });
    }
    { const observed = repairReadyKpi(root, now).repair_to_ready_ratio; assert.equal(observed, null, `C1 ratio field after repair rows without landings: expected null, observed ${JSON.stringify(observed)}`); }
    appendLedger(root, { at: '2026-12-22T12:00:00Z', mode: 'live', pr: 1, head: 'new', event: 'decision', action: 'wait', why: 'slots 2 full' });
    appendLedger(root, { at: '2026-12-22T12:00:00Z', mode: 'live', pr: 2, head: 'new', event: 'landed' });
    { const observed = repairReadyKpi(root, now).repair_to_ready_ratio; assert.equal(observed, 2 / 3, `U1 ratio field after wait and landed events: expected ${2 / 3}, observed ${observed}`); }
    const previous = process.env.ELANOUS_STATE_DIR;
    const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const log = console.log;
    let output = '';
    try {
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      console.log = (...args: unknown[]) => { output += args.join(' '); };
      const status = await runFedKpiCli({ window: '2h' }, { now: () => new Date(now), observeIdle: async () => null });
      assert.equal(status, 0, `C1 CLI exit after wait and landed events: expected 0, observed ${status}`);
    } finally {
      console.log = log;
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
      if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
      else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    }
    assert.match(output, /repair_to_ready_ratio · 0\.667 · 2\/3 repaired heads ready/, `U1 CLI output after wait and landed events: expected text containing repair_to_ready_ratio · 0.667 · 2/3 repaired heads ready, observed ${JSON.stringify(output)}`);
    return { ok: true };
  },
}];
