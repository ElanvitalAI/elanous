import { deepStrictEqual, equal, ok, rejects } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { redeemOnDevice } from '../../../kit/compute-grant/cli.js';
import * as client from '../../../kit/compute-grant/client.js';
import * as seatState from '../../../kit/compute-grant/seat-state.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-CLIENT-3B5F76';
const kitDir = resolve(import.meta.dir, '../../../kit/compute-grant');

function inspectModule(fileName: string) {
  const fullPath = join(kitDir, fileName);
  const text = readFileSync(fullPath, 'utf8');
  const lines = text.split('\n').length;
  const info = ts.preProcessFile(text, true, true);
  const imports = info.importedFiles.map((f) => f.fileName);
  return { fullPath, lines, imports };
}

function makeFakeRelayFetch(seed: number, seenUrls: string[]) {
  const grantId = `g_split_${seed}`;
  const seatId = `s_split_${seed}`;
  const token = `tok_split_${seed}`;
  const until = '2027-01-15T00:00:00.000Z';

  return async (url: string): Promise<Response> => {
    seenUrls.push(url);
    if (url.endsWith('/v1/grant/preview')) {
      return new Response(
        JSON.stringify({
          kind: 'credits',
          offer: { from: 'Class', jobs: ['text-to-3d'], perSeat: '$5.00', left: '$5.00', until },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/v1/grant/redeem')) {
      return new Response(
        JSON.stringify({
          grant: grantId,
          seat: seatId,
          token,
          badge: { from: 'Class', jobs: ['text-to-3d'], left: '$5.00', until },
          benefit: { kind: 'credits', name: 'Class', until },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: { code: 'not-found', message: 'unexpected url' } }), { status: 404 });
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'compute-grant client.ts splits seat-state.ts with 0 cycles and preserves real entry behavior',
  async run(ctx) {
    // C1: Structural separation (2+ modules, reference graph, 0 local cycles) & compatibility surface
    const clientMod = inspectModule('client.ts');
    const seatMod = inspectModule('seat-state.ts');
    ok(clientMod.lines > 0 && seatMod.lines > 0, 'both client.ts and seat-state.ts must be non-empty');
    ok(seatMod.lines < clientMod.lines, 'seat-state.ts must be smaller than client.ts');
    ok(clientMod.imports.includes('./seat-state.js'), 'client.ts must import ./seat-state.js');
    ok(!seatMod.imports.some((d) => d.startsWith('./')), 'seat-state.ts must have no relative imports in compute-grant (0 cycles)');

    // Compatibility re-exports on client.ts point to the exact functions in seat-state.ts
    equal(client.seatsFile, seatState.seatsFile);
    equal(client.readSeats, seatState.readSeats);
    equal(client.deviceSeatsFile, seatState.deviceSeatsFile);
    equal(client.deviceInstallIdFile, seatState.deviceInstallIdFile);
    equal(client.deviceInstallId, seatState.deviceInstallId);
    equal(client.adoptSeatsInto, seatState.adoptSeatsInto);

    // C1: Behavior invariance for device identity & seat adoption
    const home = join(ctx.universeRoot, `home-${ctx.seed}`);
    const legacyId = 'a'.repeat(64);
    equal(client.deviceInstallId(home, legacyId), legacyId);
    equal(client.deviceInstallId(home, 'later-app-id-1234'), legacyId);

    const appSeats = join(home, 'appData', 'compute-grant', 'seats.json');
    const devSeats = client.deviceSeatsFile(home);
    mkdirSync(dirname(appSeats), { recursive: true });
    mkdirSync(dirname(devSeats), { recursive: true });
    const s1 = {
      relay: 'https://relay.test',
      grant: 'g_a',
      seat: 's1',
      token: 'tok-app',
      from: 'Class',
      jobs: ['text-to-3d'],
      until: '2027-01-15T00:00:00.000Z',
      redeemedAt: '2026-12-20T00:00:00.000Z',
      code: 'ELN-AAAA-BBBB',
    };
    const s2 = { ...s1, grant: 'g_b', seat: 's2', token: 'tok-2' };
    writeFileSync(appSeats, JSON.stringify({ seats: [s1, s2], pending: [] }));
    writeFileSync(devSeats, JSON.stringify({ seats: [{ ...s1, token: 'tok-device' }], pending: [] }));

    const adopted = await client.adoptSeatsInto(appSeats, devSeats);
    deepStrictEqual(adopted, { moved: 1 });
    equal(existsSync(appSeats), false);
    equal(existsSync(`${appSeats}.moved-to-device`), true);
    deepStrictEqual(
      client.readSeats(devSeats).map((s) => `${s.grant}/${s.token}`).sort(),
      ['g_a/tok-device', 'g_b/tok-2'],
    );

    // E1: Closest wrong inputs (corrupt seat file left untouched; invalid code refused)
    const corruptAppSeats = join(home, 'corrupt-app-seats.json');
    writeFileSync(corruptAppSeats, '{corrupt');
    await rejects(
      () => client.adoptSeatsInto(corruptAppSeats, devSeats),
      /seat file is not valid/,
    );
    equal(readFileSync(corruptAppSeats, 'utf8'), '{corrupt');

    const corruptRedeemSeats = join(home, 'corrupt-redeem-seats.json');
    writeFileSync(corruptRedeemSeats, '{corrupt');
    const e1Seen: string[] = [];
    const corruptRes = await client.redeemCode('ELN-AAAA-BBBB', {
      relay: 'https://relay.test',
      install: legacyId,
      name: 'sim-host',
      seatsPath: corruptRedeemSeats,
      fetch: makeFakeRelayFetch(ctx.seed, e1Seen),
    });
    equal(corruptRes.ok, false);
    if (!corruptRes.ok) equal(corruptRes.code, 'seat-file');
    equal(readFileSync(corruptRedeemSeats, 'utf8'), '{corrupt');

    const invalidPreview = await client.previewCode('not-a-valid-code');
    equal(invalidPreview.ok, false);
    if (!invalidPreview.ok) equal(invalidPreview.code, 'invalid-code');

    // U1: Synthetic event injected into the real shipped CLI entry point (redeemOnDevice, no shadow mode)
    const stateDir = join(ctx.universeRoot, `state-${ctx.seed}`);
    mkdirSync(stateDir, { recursive: true });
    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    const prevStateDirSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = stateDir;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';

    const u1Seats = client.seatsFile(stateDir);
    const u1Urls: string[] = [];
    const u1Out: string[] = [];
    try {
      const fakeFetch = makeFakeRelayFetch(ctx.seed, u1Urls);
      const first = await redeemOnDevice('ELN-AAAA-BBBB', {
        relay: 'https://relay.test',
        name: 'sim-host',
        seatsPath: u1Seats,
        fetch: fakeFetch,
        out: (line) => u1Out.push(line),
      });
      ok(first.ok, 'redeemOnDevice must succeed on valid synthetic relay');
      ok(u1Out.some((l) => l.includes('Accepted — Credit by Class')), 'real redeemOnDevice must format Accepted output');
      ok(u1Urls.some((u) => u.endsWith('/v1/grant/preview')), 'real path must call /v1/grant/preview');
      ok(u1Urls.some((u) => u.endsWith('/v1/grant/redeem')), 'real path must call /v1/grant/redeem');

      const savedSeats = client.readSeats(u1Seats);
      equal(savedSeats.length, 1);
      equal(savedSeats[0]!.grant, `g_split_${ctx.seed}`);
      equal(savedSeats[0]!.seat, `s_split_${ctx.seed}`);

      const countBeforeRetry = u1Urls.length;
      const second = await redeemOnDevice('ELN-AAAA-BBBB', {
        relay: 'https://relay.test',
        name: 'sim-host',
        seatsPath: u1Seats,
        fetch: fakeFetch,
        out: (line) => u1Out.push(line),
      });
      ok(second.ok, 'second redeemOnDevice must return existing seat');
      if (second.ok) equal(second.seat?.seat, `s_split_${ctx.seed}`);
      ok(u1Out.some((l) => l.includes('This device already has a seat on this code')), 'idempotent retry must announce held seat');
      equal(u1Urls.length, countBeforeRetry, 'idempotent retry must read local seat-state without hitting relay');
    } finally {
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
      if (prevStateDirSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
      else process.env.ELANOUS_STATE_DIR_SOURCE = prevStateDirSource;
    }

    ctx.recorder.event('hot-file-split.client', {
      clientLines: clientMod.lines,
      seatStateLines: seatMod.lines,
      clientImports: clientMod.imports,
      seatStateImports: seatMod.imports,
      u1Calls: u1Urls.length,
    });
    return { ok: true };
  },
}];
