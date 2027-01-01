import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePlaceBookFromCsv } from '../../../../scripts/places/make-place-book.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { debug } from '../../../debug/log.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-PLACES-NEAR-BY-KIND',
  title: 'A named square and nearby shops from the local place book',
  brainPath: { door: 'scripted', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const root = join(ctx.universeRoot, 'config');
    const book = join(root, 'place-book');
    const logs: string[] = [];
    const unhook = debug.registerSink({ emit: (record: unknown) => { logs.push(JSON.stringify(record)); } } as never);
    try {
      mkdirSync(book, { recursive: true });
      const header = '상호명,지점명,상권업종소분류명,도로명주소,건물명,법정동명,시군구코드,시군구명,시도명,경도,위도';
      const rows = Array.from({ length: 6 }, (_, i) => `약국${5 - i},,약국,서울 중구 주소${5 - i},,태평로,11140,중구,서울특별시,126.978,${37.566 + (5 - i) * 0.0001}`);
      const manifest = makePlaceBookFromCsv([header, ...rows].join('\n'), book, { date: '2026-12-30', datasetId: '15083033' });
      mkdirSync(join(book, 'districts'));
      for (const entry of manifest.districts) renameSync(join(book, entry.file), join(book, 'districts', entry.file));
      writeFileSync(join(book, 'named-places.json'), JSON.stringify([
        { name: '서울광장', address: '서울 중구', lat: 37.566, lon: 126.978 },
        { name: '공원', address: '서울 중구', lat: 37.566, lon: 126.978 },
        { name: '공원', address: '서울 종로구', lat: 37.57, lon: 126.98 },
      ]));
      setElanousConfigDir(root);
      const surface = toolSurface('chat');
      assert.ok(surface.specs.some(spec => spec.name === 'PlacesNear'), 'expected PlacesNear in chat tool surface; saw no such tool');
      const call = (place: string, kind: string, address?: string) => surface.dispatch('PlacesNear', { place, kind, distanceMeters: 300, ...(address ? { address } : {}) }, {} as never) as Promise<any>;
      const result = await call('서울광장', '약국');
      assert.equal(result.status, 'ok', `expected ok; saw ${JSON.stringify(result)}`);
      assert.equal(result.date, '2026-12-30', `expected list date 2026-12-30; saw ${result.date}`);
      assert.equal(result.source, '소상공인시장진흥공단_상가(상권)정보', `expected place book source; saw ${result.source}`);
      assert.deepEqual(result.results.slice(0, 5).map((r: { name: string }) => r.name), ['약국0', '약국1', '약국2', '약국3', '약국4'], `expected five nearest pharmacies in order; saw ${JSON.stringify(result.results)}`);
      assert.equal(result.results[0].address, '서울 중구 주소0', `expected address for nearest; saw ${JSON.stringify(result.results[0])}`);
      assert.match(result.limitations, /Opening hours, prices and reviews/, `expected unavailable fields notice; saw ${result.limitations}`);
      const none = await call('서울광장', '없는업종');
      assert.deepEqual(none.results, [], `expected no results for absent kind; saw ${JSON.stringify(none)}`);
      const unclear = await call('공원', '약국');
      assert.equal(unclear.status, 'clarify', `expected clarification; saw ${JSON.stringify(unclear)}`);
      assert.equal(unclear.candidates.length, 2, `expected two possible places; saw ${JSON.stringify(unclear)}`);
      const chosen = await call('공원', '약국', '서울 중구');
      assert.equal(chosen.status, 'ok', `expected chosen address to resolve; saw ${JSON.stringify(chosen)}`);
      for (const sensitive of ['서울광장', '없는업종', '약국', '공원']) assert.ok(!logs.join('\n').includes(sensitive), `expected query excluded from logs; saw sensitive content`);
      ctx.recorder.event('places-near.checked', { shops: result.results.length, candidates: unclear.candidates.length });
      ctx.recorder.event('simkit.metric', { completed: 1, tasks: 1, hints: 0 });
      return { ok: true };
    } catch (err) {
      return simWorldFailure(err instanceof Error ? err.stack ?? err.message : String(err), 'MAP-PLACES-NEAR-BY-KIND');
    } finally {
      unhook();
      if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
    }
  },
}];
