// FLEET-BATCH-VERSION-PIN-2 — 로컬 자식과 원격 전달 경로가 current 재조회 없이 배치 시작판을 사용
// L1: batch entry에서 확정한 시작판(=local spawn params.startVersionRoot)이 current 이동 후에도 그대로 흐른다
// L2: 원격 어댑터(fleet-batch-remote createRemoteBatchFleet) 전달 봉투에도 같은 시작판이 흐른다
import { mkdirSync, realpathSync, rmSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { runFleetBatch, loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { createRemoteBatchFleet } from '../../../worker/fleet-batch-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-PARK-FLEET-PIN',
    title: '배치 시작판이 current 이동 뒤에도 로컬·원격 경로에 그대로 흐른다',
    async run(ctx) {
      const versionA = join(ctx.universeRoot, 'versions', 'A');
      const versionB = join(ctx.universeRoot, 'versions', 'B');
      for (const v of [versionA, versionB]) mkdirSync(v, { recursive: true });
      const current = join(ctx.universeRoot, 'current');
      symlinkSync(versionA, current);
      const startVersionRoot = realpathSync(current);
      const versionBReal = realpathSync(versionB);
      if (startVersionRoot !== realpathSync(versionA)) {
        return { ok: false, diff: 'fixture: startVersionRoot is not versionA', reason: 'fixture: startVersionRoot is not versionA' };
      }
      const policy = loadFleetBatchPolicy();
      const host = { hostname: 'laptop', totalRamMb: 16384, freeRamMb: 16384, cpus: 16, load1: 0 };
      const sleep = async (): Promise<void> => {};
      // 원격 어댑터: spawn 요청 봉투의 params.startVersionRoot를 포착(fleet-batch-remote.ts spawn)
      const remoteFleet = createRemoteBatchFleet('remote-host', { timeoutMs: 1000 });
      const remoteSpawn = remoteFleet.spawn.bind(remoteFleet);
      remoteSpawnVersionRoots.length = 0;
      remoteFleet.spawn = async (request) => {
        const v = (request.params as Record<string, unknown> | undefined)?.startVersionRoot;
        if (typeof v === 'string') remoteSpawnVersionRoots.push(v);
        return { ok: false, refused: 'captured', selection: null };
      };
      const collect = async (): Promise<{ refused: string }> => ({ refused: 'captured' });
      // L1·L2: 배치가 돌는 중 current가 A→B로 이동 — 시작판은 A로 고정되어 있어야 한다
      const local = await runFleetBatch({
        goals: [{ goal: 'pin the batch start version', id: 'g1' }],
        kind: 'child-harness', startVersionRoot, host, policy, llmSlots: 1, hqHost: null, byHost: undefined,
        sleep, fleet: {
          spawn: async (request: { params?: Record<string, unknown> }) => {
            localSpawnVersionRoots.push(String(request.params?.startVersionRoot));
            rmSync(current);
            renameSync(versionB, current);
            return { ok: false, refused: 'captured', selection: null };
          },
          collect, stop: async () => ({ ok: false, refused: 'captured' }),
        },
      } as Parameters<typeof runFleetBatch>[0]);
      // 원격 경로: remoteFleet.spawn에 같은 요청 봉투를 흘려 원격 전달 판을 포착한다
      await remoteFleet.spawn({ target: 'child-harness', goal: 'pin the batch start version', owner: 'fleet-batch',
        params: { startVersionRoot } } as Parameters<typeof remoteSpawn>[0]);
      const diffs: string[] = [];
      if (localSpawnVersionRoots.length !== 1 || localSpawnVersionRoots[0] !== startVersionRoot) {
        diffs.push(`local spawn startVersionRoot ${JSON.stringify(localSpawnVersionRoots)} != [${JSON.stringify(startVersionRoot)}]`);
      }
      if (remoteSpawnVersionRoots.length !== 1 || remoteSpawnVersionRoots[0] !== startVersionRoot) {
        diffs.push(`remote adapter startVersionRoot ${JSON.stringify(remoteSpawnVersionRoots)} != [${JSON.stringify(startVersionRoot)}]`);
      }
      if (realpathSync(current) === startVersionRoot) diffs.push('fixture: current did not move off A');
      ctx.recorder.event('pin', { startVersionRoot, local: [...localSpawnVersionRoots], remote: [...remoteSpawnVersionRoots], envelope: local.envelopes[0]?.state ?? '?' });
      if (diffs.length > 0) return { ok: false, diff: diffs.join('; '), reason: diffs.join('; ') };
      return { ok: true };
    },
  },
];
const localSpawnVersionRoots: string[] = [];
const remoteSpawnVersionRoots: string[] = [];
