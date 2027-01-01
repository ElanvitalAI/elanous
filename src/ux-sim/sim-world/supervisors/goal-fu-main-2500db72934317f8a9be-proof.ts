import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-2500DB72934317F8A9BE';
const file = 'scripts/ci-typecheck-changed.test.ts';
const names = [
  '루트 필수 export 승격은 PWA 변경 없이도 설정별 전체 범위를 관측하고 PWA 검사를 실행한다',
  '승격 PWA 검사는 비PWA 진단을 소유하지 않고 기존 검사 로그 문면을 유지한다',
  '혼합 변경은 root와 PWA가 서로 겹치지 않는 입력 범위를 관측하고 각각 실행한다',
  'JSX .tsx optional 필드 변경은 판정기와 게이트 모두 기존 touch-clean 경로를 유지한다',
  'refused baseline slot is unmeasured rather than a confirmed regression',
  '승격은 기준에 없던 실제 broken consumer를 계속 막는다',
  '승격은 기준의 무관 진단을 파일명과 수로 보이게 면제한다',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-2500DB72934317F8A9BE-PROOF',
  title: 'Run recovery checks, retry a failed capsule and simulate harvesting an open PR',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const result = spawnSync('bun', ['test', file, '-t', names.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')], { cwd: root, encoding: 'utf8', timeout: 60000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.status !== 0 || !/^\s*7 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output))
      return simWorldFailure('named recovery checks did not all pass', output);

    let batch = '', views = 0;
    const world = rig(join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), id, () => false, {
      readBatch: () => batch || null,
      prView: () => { views++; return { state: 'OPEN', branch: 'sim/change', head: 'a'.repeat(40), isDraft: true, labels: [], title: 'sim' }; },
    });
    world.hosts = ['host-a', 'host-b'];
    let deps = world.d(new Date('2026-12-12T12:00:00Z'));
    const ledger = readLedger(deps);
    ledger.goals[id]!.files = [file];
    writeFileSync(join(world.dir, 'ledger.json'), JSON.stringify(ledger));
    const first = nodePlace(deps);
    batch = JSON.stringify({ envelopes: [{ id, state: 'failed', summary: 'ssh: connect to host host-a port 22: connection timed out' }] });
    const failed = nodeHarvest(deps);
    nodeAutopsy(deps);
    const requeued = readLedger(deps).goals[id];
    batch = '';
    deps = world.d(new Date('2026-12-12T12:01:00Z'));
    const retry = nodePlace(deps);
    const retryBatch = world.launches[1]?.batch;
    batch = JSON.stringify({ envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=321 head=aaaaaaaaaaaa` }] });
    const openPr = deps.ports.prView(321);
    const harvest = nodeHarvest(deps);
    const after = readLedger(deps);
    const checks = {
      first: first.outcome === 'placed' && world.launches[0]?.host === 'host-a',
      failed: failed.outcome === 'failures' && requeued?.status === 'verified' && requeued.cls === 'infra',
      pinned: JSON.stringify(requeued?.files) === JSON.stringify([file]) && retry.outcome === 'placed' && world.launches[1]?.host === 'host-b' && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
      harvested: harvest.outcome === 'ok' && JSON.stringify(harvest.queued) === '[321]' && openPr?.state === 'OPEN' && views > 0 && after.goals[id]?.status === 'done' && after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
    };
    ctx.recorder.event('recovery.conductor', { checks, views });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('recovery conductor mismatch', JSON.stringify(checks));
  },
}];
