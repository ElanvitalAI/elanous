// MAP-PLACE-BOOK-KNOWS-BUILDINGS — played, normalized building entrances and shops.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePlaceBook } from '../../../../scripts/places/make-place-book.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-PLACE-BOOK-KNOWS-BUILDINGS',
  title: 'Addressed buildings resolve offline',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const book = join(ctx.universeRoot, 'book');
    const shops = join(ctx.universeRoot, 'shops.csv');
    const buildings = join(ctx.universeRoot, 'buildings.csv');
    mkdirSync(ctx.universeRoot, { recursive: true });
    writeFileSync(shops, 'name,roadAddress,building,districtCode,districtName,sido,lon,lat\nMuseum Cafe,Seoul Jung Road 10,Museum,11140,Jung,Seoul,127.1,37.1\n');
    writeFileSync(buildings, 'roadAddress,building,districtCode,districtName,sido,lon,lat,entrance\nSeoul Jung Road 20,Office,11140,Jung,Seoul,127.2,37.2,main\nSeoul Jung Road 30,School,11140,Jung,Seoul,127.3,37.3,side\nSeoul Jung Road 30,School,11140,Jung,Seoul,127.4,37.4,main\nSeoul Jung Road 10,Museum Cafe,11140,Jung,Seoul,127.5,37.5,main\n');
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
      const path = join(book, new URL(req.url).pathname.replace(/^\/+/, ''));
      return existsSync(path) ? new Response(readFileSync(path)) : new Response('not found', { status: 404 });
    } });
    try {
      const manifest = makePlaceBook([shops, buildings], book, { date: '2026-12-30' });
      assert.equal(manifest.districtCount, 1, `expected one district; saw ${manifest.districtCount}`);
      setElanousConfigDir(join(ctx.universeRoot, 'config'));
      const opts = { metaApi: { bearerToken: 'fixture-owner' } } as NexusHttpServerOpts;
      const lookup = async (address: string, name?: string) => {
        const req = new Request('http://127.0.0.1/v1/places/lookup', { method: 'POST', headers: { authorization: 'Bearer fixture-owner', 'content-type': 'application/json' }, body: JSON.stringify({ address, name, baseUrl: server.url.origin }) });
        const res = (await routeRequest(req, opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, { get: () => null } as never))!;
        assert.equal(res.status, 200, `expected lookup HTTP 200; saw ${res.status}`);
        return await res.json() as { results: { name: string; lat: number; lon: number }[] };
      };
      const office = await lookup('Seoul Jung Road 20');
      assert.deepEqual(office.results.map(p => [p.lat, p.lon]), [[37.2, 127.2]], `expected office point; saw ${JSON.stringify(office.results)}`);
      const school = await lookup('Seoul Jung Road 30');
      assert.deepEqual(school.results.map(p => [p.lat, p.lon]), [[37.4, 127.4]], `expected main school entrance only; saw ${JSON.stringify(school.results)}`);
      const museum = await lookup('Seoul Jung Road 10', 'Museum Cafe');
      assert.deepEqual(museum.results.map(p => [p.lat, p.lon]), [[37.1, 127.1], [37.5, 127.5]], `expected shop before building; saw ${JSON.stringify(museum.results)}`);
      ctx.recorder.event('buildings.checked', { districtCount: manifest.districtCount, count: office.results.length });
      ctx.recorder.event('simkit.metric', { completed: 1, tasks: 1, hints: 0 });
      return { ok: true };
    } catch (err) {
      return simWorldFailure(err instanceof Error ? err.stack ?? err.message : String(err), 'MAP-PLACE-BOOK-KNOWS-BUILDINGS');
    } finally {
      server.stop(true);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
