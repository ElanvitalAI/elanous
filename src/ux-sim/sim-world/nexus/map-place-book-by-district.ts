// MAP-PLACE-BOOK-BY-DISTRICT — A place book of Korea in 256 small files, fetched by district and kept on the computer
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { makePlaceBook } from '../../../../scripts/places/make-place-book.js';
import { debug } from '../../../debug/log.js';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SENSITIVE_QUERY_TERMS = [
  '블루보틀',
  '스타벅스',
  '인하칼국수',
  '광화문국밥',
  '테헤란로',
  '영동대로',
  '인하로',
  '세종대로',
  '강남구',
  '미추홀구',
  '종로구',
] as const;

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headersText: string;
  readonly bodyText: string;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAP-PLACE-BOOK-BY-DISTRICT',
    title: 'A place book of Korea in 256 small files, fetched by district and kept on the computer',
    async run(ctx) {
      const beforeDir = getElanousConfigDirOverride();
      const beforeSource = getElanousConfigDirOverrideSource();
      const configDir = join(ctx.universeRoot, 'config');
      const serverDir = join(ctx.universeRoot, 'place-book-server');
      const csvPath = join(ctx.universeRoot, 'data-go-kr-15083033.csv');
      mkdirSync(configDir, { recursive: true });

      const playedCsvText = readFileSync(resolve(import.meta.dir, 'support/data-go-kr-15083033-sample.csv'), 'utf8');
      const publicPortalServer = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/15083033/2026-10-30/shops.csv') {
            return new Response(playedCsvText, { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8' } });
          }
          return new Response('not found', { status: 404 });
        },
      });

      const logLines: string[] = [];
      const unhook = debug.registerSink({ emit: (record: unknown) => { logLines.push(JSON.stringify(record)); } } as never);
      setElanousConfigDir(configDir);

      const opts = { metaApi: { bearerToken: 'fixture-owner' } } as NexusHttpServerOpts;
      const callLookup = async (body: Record<string, unknown>, auth = true) => {
        const req = new Request('http://127.0.0.1/v1/places/lookup', {
          method: 'POST',
          headers: {
            ...(auth ? { authorization: 'Bearer fixture-owner' } : {}),
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        return (await routeRequest(req, opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, { get: () => null } as never))!;
      };

      const requestedPaths: string[] = [];
      const requestedRequests: RecordedRequest[] = [];
      const recordRequest = async (req: Request): Promise<URL> => {
        const url = new URL(req.url);
        const path = url.pathname + url.search;
        const bodyText = await req.text();
        const headersText = [...req.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');
        requestedPaths.push(path);
        requestedRequests.push({ method: req.method, path, headersText, bodyText });
        return url;
      };

      let server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        async fetch(req) {
          const url = await recordRequest(req);
          const fileName = url.pathname.replace(/^\/+/, '');
          const target = join(serverDir, fileName);
          if (!existsSync(target)) return new Response('not found', { status: 404 });
          return new Response(readFileSync(target), { status: 200 });
        },
      });

      try {
        // U1: Fetch the played 39-column data.go.kr 15083033 public CSV and convert it into 3 district files + dated manifest.
        const portalRes = await fetch(`${publicPortalServer.url.origin}/15083033/2026-10-30/shops.csv`);
        assert.equal(portalRes.status, 200, `expected 200 from played public portal; saw ${portalRes.status}`);
        writeFileSync(csvPath, await portalRes.text(), 'utf8');
        publicPortalServer.stop(true);

        const manifest = makePlaceBook(csvPath, serverDir, { date: '2026-10-30' });
        assert.equal(manifest.districtCount, 3, `expected 3 districts; saw ${manifest.districtCount}`);
        assert.equal(manifest.totalShops, 4, `expected 4 shops; saw ${manifest.totalShops}`);
        assert.deepEqual(manifest.districts.map((d) => d.code), ['11110', '11680', '28177']);
        for (const entry of manifest.districts) {
          const gzBytes = readFileSync(join(serverDir, entry.file));
          assert.equal(gzBytes.byteLength, entry.size, `size mismatch for ${entry.file}`);
          assert.equal(createHash('sha256').update(gzBytes).digest('hex'), entry.sha256, `sha256 mismatch for ${entry.file}`);
        }
        const gangnamPayload = JSON.parse(gunzipSync(readFileSync(join(serverDir, '11680.json.gz'))).toString('utf8'));
        assert.deepEqual(Object.keys(gangnamPayload.shops[0]).sort(), ['branch', 'building', 'category', 'lat', 'lon', 'name', 'neighbourhood', 'roadAddress']);

        // Auth check on shipped Nexus route.
        const unauthRes = await callLookup({ name: '블루보틀', address: '서울특별시 강남구 테헤란로 129', baseUrl: server.url.origin }, false);
        assert.equal(unauthRes.status, 401, `expected 401 without owner auth; saw ${unauthRes.status}`);

        // C1: First lookup fetches only manifest + 11680.json.gz; no query text leaves in path, query, headers, or body.
        const firstRes = await callLookup({ name: '블루보틀', address: '서울특별시 강남구 테헤란로 129', baseUrl: server.url.origin });
        assert.equal(firstRes.status, 200, `expected 200 on first lookup; saw ${firstRes.status}`);
        const firstBody = await firstRes.json() as { ok: boolean; districtCode: string; cacheHit: boolean; results: { name: string; branch: string; lat: number; lon: number }[] };
        assert.equal(firstBody.ok, true);
        assert.equal(firstBody.districtCode, '11680');
        assert.equal(firstBody.cacheHit, false);
        assert.equal(firstBody.results.length, 1);
        assert.equal(firstBody.results[0]!.name, '블루보틀');
        assert.equal(firstBody.results[0]!.branch, '역삼점');
        assert.deepEqual(requestedPaths, ['/manifest.json', '/11680.json.gz'], `expected only district fetch; saw ${JSON.stringify(requestedPaths)}`);
        assert.ok(
          requestedRequests.every((r) => r.method === 'GET' && r.bodyText === '' && !SENSITIVE_QUERY_TERMS.some((term) => r.path.includes(term) || r.headersText.includes(term) || r.bodyText.includes(term))),
          'no shop name or address may leave in path, query, headers, or request body',
        );

        // Offline second lookup: stop server completely, lookup another shop in 11680.
        server.stop(true);
        const secondRes = await callLookup({ name: '스타벅스', address: '서울특별시 강남구 영동대로 513', baseUrl: server.url.origin });
        assert.equal(secondRes.status, 200, `expected 200 offline; saw ${secondRes.status}`);
        const secondBody = await secondRes.json() as { ok: boolean; cacheHit: boolean; results: { name: string; branch: string }[] };
        assert.equal(secondBody.cacheHit, true, 'expected second lookup to hit local cache offline');
        assert.equal(secondBody.results.length, 1);
        assert.equal(secondBody.results[0]!.branch, '코엑스점');

        // Restart simulated server for E2, concurrent race, unread HTTP 503, & E1 checks.
        let failJongnoWith503 = false;
        server = Bun.serve({
          port: 0,
          hostname: '127.0.0.1',
          async fetch(req) {
            const url = await recordRequest(req);
            const fileName = url.pathname.replace(/^\/+/, '');
            if (failJongnoWith503 && fileName === '11110.json.gz') {
              return new Response('service unavailable', { status: 503 });
            }
            const target = join(serverDir, fileName);
            if (!existsSync(target)) return new Response('not found', { status: 404 });
            return new Response(readFileSync(target), { status: 200 });
          },
        });

        // E2 + race: Two concurrent lookups for renamed district (인천광역시 남구 -> 28177 미추홀구) coalesce into 1 fetch.
        const [renamedRes, renamedRes2] = await Promise.all([
          callLookup({ name: '인하칼국수', address: '인천광역시 남구 인하로 100', baseUrl: server.url.origin }),
          callLookup({ name: '인하칼국수', address: '인천광역시 남구 인하로 100', baseUrl: server.url.origin }),
        ]);
        assert.equal(renamedRes.status, 200, `expected 200 for renamed district; saw ${renamedRes.status}`);
        assert.equal(renamedRes2.status, 200, `expected 200 for concurrent renamed district; saw ${renamedRes2.status}`);
        const renamedBody = await renamedRes.json() as { ok: boolean; districtCode: string; results: { name: string }[] };
        const renamedBody2 = await renamedRes2.json() as { ok: boolean; districtCode: string; results: { name: string }[] };
        assert.equal(renamedBody.districtCode, '28177', `expected code 28177; saw ${renamedBody.districtCode}`);
        assert.equal(renamedBody.results.length, 1);
        assert.equal(renamedBody.results[0]!.name, '인하칼국수');
        assert.equal(renamedBody2.districtCode, '28177', `expected concurrent code 28177; saw ${renamedBody2.districtCode}`);
        assert.equal(renamedBody2.results.length, 1);
        const michuholFetches = requestedPaths.filter((p) => p === '/28177.json.gz').length;
        assert.equal(michuholFetches, 1, `expected concurrent lookups for 28177 to coalesce into 1 fetch; saw ${michuholFetches}`);

        // Unread: Upstream HTTP 503 fails explicitly with 503 fetch-failed (never empty results or silent success).
        failJongnoWith503 = true;
        const unreadRes = await callLookup({ name: '광화문국밥', address: '서울특별시 종로구 세종대로21길 53', baseUrl: server.url.origin });
        assert.equal(unreadRes.status, 503, `expected 503 when upstream returns 503; saw ${unreadRes.status}`);
        const unreadBody = await unreadRes.json() as { error: string };
        assert.equal(unreadBody.error, 'fetch-failed', `expected fetch-failed on upstream 503; saw ${unreadBody.error}`);
        assert.equal(existsSync(join(configDir, 'place-book', 'districts', '11110.json.gz')), false, 'failed 503 response must not be cached');
        failJongnoWith503 = false;

        // E1: Cut-off or tampered district file is rejected and never cached; existing cached 11680 stays usable.
        const jongnoBytes = readFileSync(join(serverDir, '11110.json.gz'));
        writeFileSync(join(serverDir, '11110.json.gz'), jongnoBytes.subarray(0, Math.max(1, jongnoBytes.byteLength - 4)));
        const cutRes = await callLookup({ name: '광화문국밥', address: '서울특별시 종로구 세종대로21길 53', baseUrl: server.url.origin });
        assert.equal(cutRes.status, 422, `expected 422 for cut-off file; saw ${cutRes.status}`);
        assert.equal(existsSync(join(configDir, 'place-book', 'districts', '11110.json.gz')), false, 'cut-off file must not be cached');

        const gangnamBytes = readFileSync(join(serverDir, '11680.json.gz'));
        const tampered = Buffer.from(gangnamBytes);
        tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
        writeFileSync(join(serverDir, '11680.json.gz'), tampered);
        const badSumRes = await callLookup({ name: '블루보틀', address: '서울특별시 강남구 테헤란로 129', baseUrl: server.url.origin, forceFetch: true });
        assert.equal(badSumRes.status, 422, `expected 422 for wrong checksum; saw ${badSumRes.status}`);
        const badSumBody = await badSumRes.json() as { error: string };
        assert.equal(badSumBody.error, 'checksum-mismatch');

        // Existing cached 11680 remains usable offline after failed replacement.
        server.stop(true);
        const afterBadRes = await callLookup({ name: '블루보틀', address: '서울특별시 강남구 테헤란로 129', baseUrl: server.url.origin });
        assert.equal(afterBadRes.status, 200, 'existing cached district must remain usable after failed replacement');
        const afterBadBody = await afterBadRes.json() as { cacheHit: boolean; results: { name: string }[] };
        assert.equal(afterBadBody.cacheHit, true);
        assert.equal(afterBadBody.results.length, 1);

        // Privacy: no searched shop name, road address, phone, or owner in debug logs.
        const joinedLogs = logLines.join('\n');
        for (const sensitive of ['블루보틀', '스타벅스', '테헤란로', '홍길동', '02-1234-5678']) {
          assert.ok(!joinedLogs.includes(sensitive), `sensitive value ${sensitive} must not enter logs`);
        }

        ctx.recorder.event('place-book.checked', { districts: manifest.districtCount, shops: manifest.totalShops, offlineHit: true, checksumRejected: true });
        ctx.recorder.event('simkit.metric', { completed: 1, tasks: 1, hints: 0 });
        return { ok: true };
      } catch (err) {
        return simWorldFailure(err instanceof Error ? err.stack ?? err.message : String(err), 'MAP-PLACE-BOOK-BY-DISTRICT');
      } finally {
        publicPortalServer.stop(true);
        server.stop(true);
        unhook();
        if (beforeDir) setElanousConfigDir(beforeDir, beforeSource);
        else resetElanousConfigDir();
      }
    },
  },
];
