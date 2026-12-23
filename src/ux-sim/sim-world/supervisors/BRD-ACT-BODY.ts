import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveSelfBreachTick, selfBreachLogPath } from '../../../kit/elan-organ/self-breach-act.js';
import { loadPullPolicy, readRoster, writeRoster } from '../../../kit/work-pull/index.js';
import { situationDir } from '../../../kit/liaison/live.js';
import { SITUATION_FILE } from '../../../kit/liaison/index.js';
import { boardRecordPath } from '../../../release-loop/current-board.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { mutate, writeSchedule } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-ACT-BODY', title: 'BRD pulls the next roster through the shared breach door',
  async run(ctx) {
    const root = ctx.universeRoot; setElanousConfigDir(root);
    const current = '9.8.1', next = '9.8.2', now = new Date();
    const record = boardRecordPath(root); mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, JSON.stringify({ current, flippedAt: now.toISOString(), by: 'OP', cause: 'simulation', seq: 1 }));
    for (const [i, version] of [current, next].entries()) {
      writeSchedule(version, { cutAt: new Date(now.getTime() + (i + 1) * 86400000).toISOString() }, 'OP');
      mutate(version, '', current, data => {
        data.items.push({ id: version === current ? 'OLD' : 'NEXT', title: 'fixture', status: version === current ? 'done' : 'yellow', priority: 'P0', updatedAt: now.toISOString(), updatedBy: 'OP' });
        return true;
      });
    }
    writeRoster(root, { version: current, cells: ['OLD'], by: 'OP', nowMs: now.getTime() });
    mkdirSync(situationDir(root), { recursive: true });
    writeFileSync(join(situationDir(root), SITUATION_FILE), JSON.stringify({ readyToClaimPerH: 0 }));
    const first = liveSelfBreachTick(root, 'brd', now);
    assert(first.result, first.why ?? 'no BRD tick');
    assert.equal(first.result.flow?.kpi, 'ready_to_claim_per_hour');
    assert.equal(first.result.pulled[0]?.lever, 'brd-roster-pull', JSON.stringify(first));
    assert(listChecklist(current).items.some(c => c.id === 'NEXT'));
    assert(readRoster(root)?.cells.includes('NEXT'));
    const second = liveSelfBreachTick(root, 'brd', new Date(now.getTime() + 1));
    assert(second.result?.skipped.some(s => s.lever === 'brd-roster-pull' && s.why.includes('settling')), JSON.stringify(second));
    assert(second.result?.failed.some(s => s.lever === 'brd-ready-refill' && s.why.includes('no cell')), JSON.stringify(second));
    const rows = readFileSync(selfBreachLogPath(root, 'BRD'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { result: string; lever?: string });
    assert.equal(rows.filter(r => r.result === 'pulled' && r.lever === 'brd-roster-pull').length, 1);
    assert(loadPullPolicy().roster);
    ctx.recorder.event('brd.breach', { first: first.result, second: second.result });
    return { ok: true };
  },
}];
