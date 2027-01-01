import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { makePlaceBookFromCsv } from '../../scripts/places/make-place-book.js';
import { loadPlaceBookPolicy, lookupPlace, PlaceBookError } from './place-book.js';

const SAMPLE_CSV = [
  '상호명,지점명,상권업종소분류명,도로명주소,건물명,법정동명,시군구코드,시군구명,시도명,전화번호,대표자명,경도,위도',
  '블루보틀,역삼점,카페,서울특별시 강남구 테헤란로 129,강남N타워,역삼동,11680,강남구,서울특별시,02-1234-5678,홍길동,127.0365,37.5007',
  '스타벅스,코엑스점,카페,서울특별시 강남구 영동대로 513,코엑스,삼성동,11680,강남구,서울특별시,02-0000-0000,김철수,127.0592,37.5125',
  '광화문국밥,본점,한식,서울특별시 종로구 세종대로21길 53,광화문빌딩,당주동,11110,종로구,서울특별시,02-1111-2222,이영희,126.9742,37.5718',
  '인하칼국수,,한식,인천광역시 미추홀구 인하로 100,인하프라자,용현동,28177,미추홀구,인천광역시,032-555-6666,박민수,126.6531,37.4501',
].join('\n');

test('loads the policy from the relocated runtime root and fails if it is missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'place-book-runtime-'));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  try {
    const policies = join(root, 'graphs', 'policies');
    mkdirSync(policies, { recursive: true });
    const policy = join(policies, 'place-book.yaml');
    writeFileSync(policy, readFileSync(join(import.meta.dir, '../../graphs/policies/place-book.yaml'), 'utf8').replace('id: "15083033"', 'id: "relocated-dataset"'));
    process.env.ELANOUS_RUNTIME_ROOT = root;
    expect(loadPlaceBookPolicy().dataset.id).toBe('relocated-dataset');
    rmSync(policy);
    expect(() => loadPlaceBookPolicy()).toThrow();
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

describe('place-book', () => {
  test('converts public CSV keeping only whitelisted fields, looks up by district, reuses offline cache, resolves renamed district, and rejects bad checksum', async () => {
    const root = mkdtempSync(join(tmpdir(), 'place-book-test-'));
    try {
      const serverDir = join(root, 'server');
      const cacheDir = join(root, 'cache');
      const manifest = makePlaceBookFromCsv(SAMPLE_CSV, serverDir, { date: '2026-10-30' });

      expect(manifest.districtCount).toBe(3);
      expect(manifest.totalShops).toBe(4);
      const gangnamRaw = JSON.parse(gunzipSync(readFileSync(join(serverDir, '11680.json.gz'))).toString('utf8'));
      expect(gangnamRaw.shops[0]).toEqual({
        name: '블루보틀',
        branch: '역삼점',
        category: '카페',
        roadAddress: '서울특별시 강남구 테헤란로 129',
        building: '강남N타워',
        neighbourhood: '역삼동',
        lat: 37.5007,
        lon: 127.0365,
      });
      expect('전화번호' in gangnamRaw.shops[0]).toBe(false);
      expect('대표자명' in gangnamRaw.shops[0]).toBe(false);

      const requestedUrls: string[] = [];
      const fakeFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        requestedUrls.push(url);
        const fileName = url.split('/').pop()!;
        const filePath = join(serverDir, fileName);
        if (!existsSync(filePath)) return new Response('not found', { status: 404 });
        return new Response(readFileSync(filePath), { status: 200 });
      }) as typeof fetch;

      const first = await lookupPlace({
        name: '블루보틀',
        address: '서울특별시 강남구 테헤란로 129',
        cacheDir,
        baseUrl: 'http://places.sim.local',
        fetchImpl: fakeFetch,
      });
      expect(first.cacheHit).toBe(false);
      expect(first.districtCode).toBe('11680');
      expect(first.results.length).toBe(1);
      expect(first.results[0]!.name).toBe('블루보틀');
      expect(requestedUrls).toEqual(['http://places.sim.local/manifest.json', 'http://places.sim.local/11680.json.gz']);

      // Second lookup works offline (fetch throws if called).
      const offlineFetch = (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch;
      const second = await lookupPlace({
        name: '스타벅스',
        address: '서울특별시 강남구 영동대로 513',
        cacheDir,
        baseUrl: 'http://places.sim.local',
        fetchImpl: offlineFetch,
      });
      expect(second.cacheHit).toBe(true);
      expect(second.results.length).toBe(1);
      expect(second.results[0]!.branch).toBe('코엑스점');

      // Renamed district (인천광역시 남구 -> 28177 미추홀구) with concurrent coalescing.
      const beforeMichuhol = requestedUrls.filter((u) => u.endsWith('/28177.json.gz')).length;
      const [renamed, renamedConcurrent] = await Promise.all([
        lookupPlace({
          name: '인하칼국수',
          address: '인천광역시 남구 인하로 100',
          cacheDir,
          baseUrl: 'http://places.sim.local',
          fetchImpl: fakeFetch,
        }),
        lookupPlace({
          name: '인하칼국수',
          address: '인천광역시 남구 인하로 100',
          cacheDir,
          baseUrl: 'http://places.sim.local',
          fetchImpl: fakeFetch,
        }),
      ]);
      expect(renamed.districtCode).toBe('28177');
      expect(renamed.results.length).toBe(1);
      expect(renamedConcurrent.districtCode).toBe('28177');
      expect(requestedUrls.filter((u) => u.endsWith('/28177.json.gz')).length - beforeMichuhol).toBe(1);

      // Upstream HTTP 503 fails with fetch-failed rather than empty results or size-mismatch.
      const failingFetch = (async () => new Response('unavailable', { status: 503 })) as unknown as typeof fetch;
      let httpErr: unknown;
      try {
        await lookupPlace({
          name: '광화문국밥',
          address: '서울특별시 종로구 세종대로21길 53',
          cacheDir,
          baseUrl: 'http://places.sim.local',
          fetchImpl: failingFetch,
        });
      } catch (err) {
        httpErr = err;
      }
      expect(httpErr).toBeInstanceOf(PlaceBookError);
      expect((httpErr as PlaceBookError).code).toBe('fetch-failed');

      // Corrupt file on server is rejected and existing cached 11680 remains usable.
      writeFileSync(join(serverDir, '11110.json.gz'), Buffer.from('corrupt-bytes'));
      let rejected: unknown;
      try {
        await lookupPlace({
          name: '광화문국밥',
          address: '서울특별시 종로구 세종대로21길 53',
          cacheDir,
          baseUrl: 'http://places.sim.local',
          fetchImpl: fakeFetch,
        });
      } catch (err) {
        rejected = err;
      }
      expect(rejected).toBeInstanceOf(PlaceBookError);
      expect((rejected as PlaceBookError).code).toBe('size-mismatch');
      expect(existsSync(join(cacheDir, 'districts', '11110.json.gz'))).toBe(false);

      // Existing 11680 stays usable even if a forced replacement fails with wrong checksum.
      const originalGangnam = readFileSync(join(serverDir, '11680.json.gz'));
      const tampered = Buffer.from(originalGangnam);
      tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
      writeFileSync(join(serverDir, '11680.json.gz'), tampered);
      let replacementErr: unknown;
      try {
        await lookupPlace({
          name: '블루보틀',
          address: '서울특별시 강남구 테헤란로 129',
          cacheDir,
          baseUrl: 'http://places.sim.local',
          forceFetch: true,
          fetchImpl: fakeFetch,
        });
      } catch (err) {
        replacementErr = err;
      }
      expect((replacementErr as PlaceBookError).code).toBe('checksum-mismatch');

      const stillUsable = await lookupPlace({
        name: '블루보틀',
        address: '서울특별시 강남구 테헤란로 129',
        cacheDir,
        baseUrl: 'http://places.sim.local',
        fetchImpl: offlineFetch,
      });
      expect(stillUsable.cacheHit).toBe(true);
      expect(stillUsable.results.length).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test('includes normalized main building entrances after shops and skips missing coordinates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'place-book-buildings-'));
  try {
    const shops = 'name,roadAddress,districtCode,districtName,sido,lon,lat\nMuseum,Seoul Jung Road 10,11140,Jung,Seoul,127.1,37.1';
    const buildings = [
      'roadAddress,building,districtCode,districtName,sido,lon,lat,entrance',
      'Seoul Jung Road 20,Office,11140,Jung,Seoul,127.2,37.2,main',
      'Seoul Jung Road 30,School,11140,Jung,Seoul,127.3,37.3,side',
      'Seoul Jung Road 30,School,11140,Jung,Seoul,127.4,37.4,main',
      'Seoul Jung Road 10,Museum,11140,Jung,Seoul,127.5,37.5,main',
      'Seoul Jung Road 40,Bad,11140,Jung,Seoul,,37.6,main',
    ].join('\n');
    const book = join(root, 'book');
    makePlaceBookFromCsv([shops, buildings], book);
    const fetchImpl = (async (input: string | URL | Request) => {
      const file = join(book, new URL(String(input)).pathname.slice(1));
      return existsSync(file) ? new Response(readFileSync(file)) : new Response('missing', { status: 404 });
    }) as typeof fetch;
    const lookup = (address: string, name?: string) => lookupPlace({ address, name, cacheDir: join(root, 'cache'), baseUrl: 'http://fixture.local', fetchImpl });
    const [office, repeat] = await Promise.all([lookup('Seoul Jung Road 20'), lookup('Seoul Jung Road 20')]);
    expect(office.results.map(p => [p.lat, p.lon])).toEqual([[37.2, 127.2]]);
    expect(repeat.results).toEqual(office.results);
    expect((await lookup('Seoul Jung Road 30')).results.map(p => [p.lat, p.lon])).toEqual([[37.4, 127.4]]);
    expect((await lookup('Seoul Jung Road 10', 'Museum')).results.map(p => [p.lat, p.lon])).toEqual([[37.1, 127.1], [37.5, 127.5]]);
    expect((await lookup('Seoul Jung Road 40')).results).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
