import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import policy from '../../../../graphs/policies/compute-grant.yaml';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { deviceSeatsFile, readSeats, redeemCode, releaseSeat, seatBadge, seatsFile } from '../../../kit/compute-grant/client.js';
import { holdMicros, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { studioMcpPolicy } from '../../../kit/studio-mcp/connect.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const glb = Buffer.from('676c5446020000000c000000', 'hex');
const job = studioMcpPolicy.seat_jobs.find(j => j.engine === 'meshy')!.id;
const grantPolicy = parseGrantPolicy(policy);
const cost = holdMicros(grantPolicy.jobs[job]!);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-MCP-NO-SEATS-ARG',
  title: 'Redeem through the CLI and use a standard class seat over stdio',
  async run(ctx) {
    const home = await mkdtemp(join(tmpdir(), 'studio-stdio-'));
    const root = join(home, 'instance');
    const env = { ...process.env, HOME: home, USERPROFILE: home, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', LC_ALL: 'en' };
    const store = new GrantStore(':memory:');
    let runs = 0;
    let modelUrl = '';
    const relay = makeGrantRelay({
      store, policy: () => grantPolicy, peer: () => 'fixture', record: () => {}, keyFor: async () => crypto.randomUUID(),
      adapters: { meshy: { id: 'meshy', async run() {
        runs++;
        return { ok: true, seconds: 0, costMicros: cost, output: { modelUrl, format: 'glb' } };
      } } },
    });
    const server = Bun.serve({ hostname: policy.relay.bind, port: 0, fetch: req =>
      req.url === modelUrl ? new Response(glb) : relay.handle(req) });
    modelUrl = new URL('/model.glb', server.url).href;
    const failures: string[] = [];
    function check(name: string, actual: string | boolean | number, expected: typeof actual) {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (actual !== expected) failures.push(`${name}: expected ${expected}, got ${actual}`);
    }
    const entry = join(repo, 'apps/desktop/src/studio-mcp/entry.ts');
    const live = spawn(process.execPath, [entry], { cwd: home, env, stdio: 'pipe' });
    const exited = once(live, 'exit');
    live.stderr.resume();
    try {
      const image_path = join(home, 'photo.png');
      await writeFile(image_path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFTkAAAAASUVORK5CYII=', 'base64'));
      const request = { jsonrpc: '2.0', id: ctx.seed, method: 'tools/call', params: { name: 'gen3d', arguments: { image_path } } };
      async function call(...args: string[]) {
        const proc = Bun.spawn([process.execPath, entry, ...args], {
          cwd: home, env, stdin: new Blob([JSON.stringify(request) + '\n']), stdout: 'pipe', stderr: 'pipe',
        });
        const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
        if (exit) throw new Error('studio stdio failed');
        const { code, glb_path, message } = JSON.parse(stdout).result.structuredContent;
        return { code: code ?? 'model', glb_path, message, noted: stderr.includes('seat-file') };
      }
      const responses = createInterface({ input: live.stdout })[Symbol.asyncIterator]();
      async function liveCall() {
        live.stdin.write(JSON.stringify(request) + '\n');
        const line = await responses.next();
        if (line.done) throw new Error('studio stdio closed early');
        return JSON.parse(line.value).result.structuredContent;
      }
      const empty = await liveCall();
      check('empty home', empty.code, 'no-credit');
      check('redeem guidance', empty.message === studioMcpPolicy.refusals['no-credit'].en, true);
      check('unreadable path noted', (await call('--seats', home)).noted, true);
      const grant = store.createGrant({
        label: 'Class', provider: 'meshy', secretRef: 'fixture', budgetMicros: cost * 4, perSeatMicros: cost * 2,
        expiresAt: new Date(Date.now() + grantPolicy.jobs[job]!.maxSeconds * 1000).toISOString(),
        allow: [job], runsPerHour: policy.defaults.runs_per_seat_per_hour, concurrent: policy.defaults.concurrent_per_seat,
      });
      const link = new URL('/g/' + store.share(grant.id, 2, null).code, server.url).href;
      const cli = spawnElanous(['--config-dir', root, 'grant', 'redeem', link, '--yes', '--name', 'fixture'],
        { cwd: home, stateDir: root, env, stdio: 'ignore' });
      const [exit] = await once(cli, 'exit');
      const instance = seatsFile(root);
      const seat = readSeats(instance)[0];
      if (exit !== 0 || !seat) throw new Error('CLI redeem failed');
      const before = await seatBadge(seat);
      const next = await liveCall();
      check('same stdio after CLI redeem', next.code ?? 'model', 'model');
      check('GLB after redeem', Boolean(next.glb_path && (await readFile(next.glb_path)).equals(glb)), true);
      const after = await seatBadge(seat);
      check('one run charged', before.ok && after.ok && before.badge.leftMicros! - after.badge.leftMicros! === cost, true);
      const { code, redeemKey, benefit, until, ...legacySeat } = seat;
      await writeFile(instance, JSON.stringify({ seats: [null, 'invalid', { jobs: [] }, legacySeat] }));
      check('readSeats retains legacy jobs', readSeats(instance).some(s => s?.jobs?.includes(job)), true);
      const result = await call();
      check('invalid entry noted', result.noted, true);
      await writeFile(instance, JSON.stringify({ seats: [seat] }));
      check('mixed CLI seat', result.code, 'model');
      check('GLB', Boolean(result.glb_path && (await readFile(result.glb_path)).equals(glb)), true);
      check('release', (await releaseSeat(seat, instance)).ok, true);
      check('released', (await call()).code, 'no-credit');
      const device = deviceSeatsFile(home);
      const redeemed = await redeemCode(link, { seatsPath: device, install: crypto.randomUUID(), name: 'fixture' });
      if (!redeemed.ok) throw new Error('device redeem failed');
      check('explicit empty', (await call('--seats', instance)).code, 'no-credit');
      await writeFile(instance, JSON.stringify({ seats: [null] }));
      check('invalid seat skipped', (await call('--seats', instance)).code, 'no-credit');
      await writeFile(instance, '{');
      const fallback = await call();
      check('device seat', fallback.code, 'model');
      check('malformed file noted', fallback.noted, true);
      store.revokeSeat(grant.id, readSeats(device)[0]!.seat);
      check('revoked', (await call()).code, 'seat-ended');
      check('provider runs', runs, 3);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      live.stdin.end();
      await exited;
      server.stop(true);
      store.close();
      await rm(home, { recursive: true, force: true });
    }
  },
}];
