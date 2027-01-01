// The recorded repair named a cause outside its PR. Exercise the real conductor with that answer.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadFleetConductorPolicy, nodeAutopsy, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

const answer = 'incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed · last tool Bash git status --short; git rev-parse --short=12 HEAD → b3d38abf0610) · nothing to ship · turns 2 · last reply: CHILD_RESULT LAND-REPAIR-64365 pr=64365 head=b3d38abf0610 tests=5/2 cause elsewhere: src/maturity/feature-maturity.ts, /running 등급 누락; src/maturity/feature-maturity.test.ts 및 apps/pwa/src/lib/route-maturity.test.ts, 고정 경로 목록에서 /running 누락';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-28C7E606F905465A4103-20305-PROOF',
  title: 'A repair that names a cause outside its PR is handed on',
  async run(ctx) {
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const version = '9.9.21', id = 'LAND-REPAIR-64365';
      const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      addItem(version, { id: 'STANDS', title: 'An existing cell', priority: 'P1', doneCriterion: 'done' });
      const asked: EdgeCell[] = [];
      const ports = {
        boards: () => [version], boardList: () => listChecklist(version).items,
        cellAdd: (cell: EdgeCell) => { asked.push(cell); addItem(version, { id: cell.id, title: cell.title, priority: 'P1', doneCriterion: cell.done, body: cell.body }); return 'added'; },
        openPrs: () => [{ number: 64365, files: [{ path: 'src/own.ts' }] }],
        mainNight: () => null, mainSubjectsRead: () => [], mergedPrs: () => new Set(), mail: () => true,
        crossStatus: () => crossVersionStatusMap(),
      } as unknown as ConductorPorts;
      const now = new Date();
      const deps: ConductorDeps = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
      const ledgerFile = join(dir, 'ledger.json');
      writeFileSync(ledgerFile, JSON.stringify({ batches: {}, pregates: {}, goals: { [id]: {
        id, version, kind: 'land-repair', world: 'land', priority: 'P0', title: id,
        done: 'Repair the PR', route: 'goal', why: 'sim', status: 'autopsy', at: now.toISOString(),
        attempts: 0, triedHosts: [], goal: 'Repair the PR\n\nTask: fix the failing gate', summary: answer,
      } } }));
      const result = nodeAutopsy(deps) as unknown as { decided: Record<string, string> };
      const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
      assert.equal(result.decided[id], 'cause elsewhere→wait');
      assert.equal(ledger.goals[id]?.status, 'failed');
      assert.deepEqual(ledger.prereqs?.[id]?.names, ['CAUSE-ELSEWHERE-54023C28DF']);
      assert.equal(asked.length, 1);
      assert.equal(asked[0]?.id, 'CAUSE-ELSEWHERE-54023C28DF');
      assert.ok(asked[0]?.done.includes('src/maturity/feature-maturity.ts'));
      assert.ok(asked[0]?.body?.includes('/running 등급 누락'));
      ctx.recorder.event('recorded-outcome', { decision: result.decided[id], prerequisite: ledger.prereqs?.[id]?.names });
      const again = nodeAutopsy(deps) as unknown as { decided: Record<string, string> };
      assert.equal(again.decided[id], undefined);
      assert.equal(asked.length, 1);
      return { ok: true };
    } finally {
      if (prev && source) setElanousConfigDir(prev, source); else resetElanousConfigDir();
    }
  },
}];