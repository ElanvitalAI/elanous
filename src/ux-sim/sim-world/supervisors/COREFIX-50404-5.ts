import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { recordFact } from '../../../fed-state/ledger.js';
import type { OfficeJobReceipt } from '../../../fed-state/office-kpi.js';
import type { SimWorldScenario } from '../types.js';

const nowIso = '2026-12-21T12:00:00.000Z';
const nowMs = Date.parse(nowIso);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50404-5',
  title: 'Advanced fed kpi cache without office does not drop office rows or JSON office aggregate',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const root = mkdtempSync(join(ctx.universeRoot, 'adv-cache-'));
    const factsPath = join(root, 'fed-state', 'facts.jsonl');
    const receipt: OfficeJobReceipt = {
      jobHandle: 'fixture-job-a', pcHandle: 'fixture-pc-a',
      startedAt: '2026-12-21T11:10:00.000Z', finishedAt: '2026-12-21T11:20:00.000Z',
      outcome: 'completed', humanSteps: 1, layer1Steps: 3, totalSteps: 4,
    };
    assert.equal(recordFact({ ts: '2026-12-21T11:30:00.000Z', type: 'work', kind: 'office-job', officeJob: receipt }, factsPath), true);

    // Seed a pre-deploy FedKpi cache entry (fresh timestamp, but missing `office`)
    const snapDir = join(root, 'fed-state', 'snapshots');
    mkdirSync(snapDir, { recursive: true });
    writeFileSync(join(snapDir, 'kpi-1h.json'), JSON.stringify({
      at: Date.now(),
      value: {
        windowStart: '2026-12-21T11:00:00.000Z',
        windowEnd: nowIso,
        hours: 1,
        idleWithWorkHands: 0,
        idleWithWorkSeats: [],
        landed: 0,
        landedPerHour: 0,
        opInbound: 0,
        opInboundPerHour: 0,
        opTurns: 0,
        opTurnsByMail: 0,
        opTurnsByMailPct: null,
        aux: { workNext: 0, claims: 0, stewardWakes: 0, reclaims: 0, blocks: 0, greens: 0 },
      },
    }));

    const script = `
      import { runFedKpiCli } from ${JSON.stringify(join(repo, 'src/fed-state/fed-cli.ts'))};
      const out = [];
      const deps = { now: () => new Date(${nowMs}), factsPath: ${JSON.stringify(factsPath)}, observeIdle: async () => null, print: (s) => out.push(s) };
      const c1 = await runFedKpiCli({ window: '1h', advanced: true, json: true }, deps);
      const c2 = await runFedKpiCli({ window: '1h', advanced: true }, deps);
      console.log(JSON.stringify({ c1, c2, json: JSON.parse(out[0]), text: out[1] }));
    `;
    const child = spawnSync(process.execPath, ['-e', script], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root },
    });
    assert.equal(child.status, 0, `child failed: ${child.stderr}`);
    const parsed = JSON.parse(child.stdout.trim().split('\n').at(-1)!) as {
      c1: number; c2: number; json: { office?: { jobs?: number; completed?: number; pcs?: number } }; text: string;
    };
    assert.equal(parsed.c1, 0);
    assert.equal(parsed.c2, 0);
    assert.ok(parsed.json.office, 'expected office object in advanced --json output');
    assert.equal(parsed.json.office.jobs, 1);
    assert.equal(parsed.json.office.completed, 1);
    assert.equal(parsed.json.office.pcs, 1);
    const officeLines = parsed.text.split('\n').filter(l => l.startsWith('Office '));
    assert.equal(officeLines.length, 4, `expected 4 Office lines in advanced text output, got ${JSON.stringify(officeLines)}`);
    ctx.recorder.event('corefix.50404-5.verified', { office: parsed.json.office, lines: officeLines.length });
    return { ok: true };
  },
}];
