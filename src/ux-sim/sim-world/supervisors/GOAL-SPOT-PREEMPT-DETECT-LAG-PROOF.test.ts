// Real worker shell → IMDSv2 fixture → real notifier → HQ ingress → placement fact.
// Proc lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a;
// this cell changes notice ordering, not process ownership or termination.
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { makePregatePullHandlers } from '../../../llm/brain-relay/pregate-pull.js';
import { healSpot, spotDrain } from '../../../worker/spot-park.js';
import { relayReadiness, type SpotRelayKit } from '../../../res-graphs/spot-workers.js';
import { readGoingAwayFacts } from '../../../worker/fleet-pool-live.js';

const host = 'sim-preempt-worker';
const now = Date.parse('2026-12-21T11:02:43Z');
const time = new Date(now + 120_000).toISOString();

function scene(root: string) {
  const facts = join(root, 'going-away');
  let reservations = 0;
  const handler = makePregatePullHandlers({
    stateRoot: () => root,
    peers: async () => [{ hostName: host, dnsName: host, ips: ['127.0.0.1'], online: true }],
    hosts: () => [{ host, state: 'active', hq: false, tags: ['billing:spot'], preemptible: true }],
    healSpot: (r, h, s, t) => healSpot(r, h, s, t, { goingAwayDir: facts, now: () => now,
      reserve: () => { if (++reservations === 1) throw Error('synthetic registry unavailable'); },
    }),
  });
  return { facts, handler, reservations: () => reservations };
}

test('IMDS interruption publishes going-away immediately, even when registry maintenance fails; worker retries until ack', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-detect-'));
  const s = scene(root), bin = join(root, 'bin');
  mkdirSync(bin);
  // Transport boundary only: exercise the live shell (not --simulate), including token header.
  writeFileSync(join(bin, 'curl'), `#!/bin/bash
case "\${*: -1}" in
  */api/token) printf 'fixture-token' ;;
  */spot/instance-action)
    [[ "$*" == *'X-aws-ec2-metadata-token: fixture-token'* ]] || exit 22
    printf '%s' '{"action":"terminate","time":"${time}"}' ;;
  *) exit 22 ;;
esac
`, { mode: 0o755 });
  // Spot workers run GNU date (`date -d`). On a BSD-date dev host, route to gdate when present.
  const gdate = Bun.spawnSync(['date', '-u', '-d', '@0']).exitCode === 0 ? null : Bun.which('gdate');
  if (gdate) writeFileSync(join(bin, 'date'), `#!/bin/bash\nexec ${JSON.stringify(gdate)} "$@"\n`, { mode: 0o755 });
  const deliveries: boolean[] = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    expect(new URL(request.url).pathname).toBe('/v1/brain/relay/spot');
    expect(request.headers.get('authorization')).toBe('Bearer synthetic-not-a-credential');
    try {
      const result = await s.handler.spotNotice('127.0.0.1', await request.json(), request.signal);
      return Response.json(result, { status: result.ok ? 200 : result.status });
    } catch {
      // This must already be true BEFORE any retry or scheduled guardian watch.
      deliveries.push(readGoingAwayFacts(s.facts, now).has(host));
      return new Response('retry', { status: 503 });
    }
  } });
  const child = Bun.spawn(['bash', 'scripts/res/spot-notice-watch.sh', host, 'aws', 'live', '1', resolve('.')], {
    env: { HOME: root, TMPDIR: root, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, ELANOUS_KEY_CACHE_DIR: join(root, 'keys'),
      ELANOUS_BRAIN_RELAY_URL: server.url.origin, ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic-not-a-credential' },
    stdout: 'ignore', stderr: 'pipe',
  });
  try {
    const ack = join(root, '.elanous/spot/ack');
    const until = Date.now() + 20_000;
    while (!existsSync(ack) && Date.now() < until) await Bun.sleep(50);
    expect(existsSync(ack)).toBe(true);
    expect(deliveries).toEqual([true]);
    expect(s.reservations()).toBe(2);
    expect(existsSync(join(root, '.elanous/spot/draining'))).toBe(true);
    expect(JSON.parse(readFileSync(join(root, '.elanous/spot/notice.json'), 'utf8')).source).toBe('aws-instance-action');
    expect(spotDrain(root, host)).toMatchObject({ signal: 'interrupt', at: now, time });
    expect(readGoingAwayFacts(s.facts, now).get(host)?.source).toBe('aws-instance-action');
    expect(Date.parse(readGoingAwayFacts(s.facts, now).get(host)!.goneBy)).toBe(Date.parse(time));
  } finally {
    child.kill(); await child.exited;
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('HQ rejects invalid time and mismatched peer; rebalance never becomes an interruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-ingress-'));
  try {
    const s = scene(root), signal = new AbortController().signal;
    expect(await s.handler.spotNotice('127.0.0.1', { host, signal: 'interrupt', time: 'bad' }, signal)).toMatchObject({ ok: false, status: 400 });
    expect(await s.handler.spotNotice('127.0.0.2', { host, signal: 'interrupt', time }, signal)).toMatchObject({ ok: false, status: 403 });
    expect(readGoingAwayFacts(s.facts, now).size).toBe(0);
    await expect(s.handler.spotNotice('127.0.0.1', { host, signal: 'rebalance', time }, signal)).rejects.toThrow('synthetic registry unavailable');
    expect(readGoingAwayFacts(s.facts, now).size).toBe(0);
    await s.handler.spotNotice('127.0.0.1', { host, signal: 'interrupt', time }, signal);
    await s.handler.spotNotice('127.0.0.1', { host, signal: 'rebalance', time }, signal);
    expect(spotDrain(root, host)?.signal).toBe('interrupt');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// SPOT-NOTICE-PATH (12-21~22: 25 reclaims, none reached HQ as a notice): the watcher was given a bare repository, where the notifier does
// not exist, and every send failed in silence. The spot's own test signal walks the same shell, notifier and HQ door and takes nothing back.
test('the watcher finds the notifier beside a bare repository, and a test signal reaches HQ without a reclaim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-notifier-'));
  const s = scene(root), bare = join(root, 'repo.git'), state = join(root, '.elanous/spot');
  mkdirSync(bare);
  const seen: unknown[] = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const body = await request.json() as { signal: string };
    seen.push(body.signal);
    const result = await s.handler.spotNotice('127.0.0.1', body, request.signal);
    return Response.json(result, { status: result.ok ? 200 : result.status });
  } });
  const watch = async (mode: string) => {
    const child = Bun.spawn(['bash', 'scripts/res/spot-notice-watch.sh', host, 'aws', mode, '1', bare], {
      env: { HOME: root, TMPDIR: root, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root,
        ELANOUS_KEY_CACHE_DIR: join(root, 'keys'), ELANOUS_BRAIN_RELAY_URL: server.url.origin, ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic-not-a-credential' },
      stdout: 'ignore', stderr: 'ignore' });
    return await child.exited;
  };
  try {
    expect([await watch('locate'), await watch('test'), existsSync(join(state, 'notifier'))]).toEqual([1, 1, false]);
    mkdirSync(join(root, '.local/share/elanous/current/node_modules'), { recursive: true });
    symlinkSync(resolve('.'), join(root, '.local/share/elanous/current/node_modules/elanous'));
    expect([await watch('locate'), await watch('test')]).toEqual([0, 0]);
    expect(seen).toEqual(['test']);
    expect([existsSync(join(state, 'notice.json')), existsSync(join(state, 'draining')), spotDrain(root, host), readGoingAwayFacts(s.facts, now).size]).toEqual([false, false, null, 0]);
    expect(await s.handler.spotNotice('127.0.0.2', { host, signal: 'test' }, new AbortController().signal)).toMatchObject({ ok: false, status: 403 });
  } finally { server.stop(true); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('an implementation spot whose notice does not reach HQ is held with that reason', async () => {
  const kit: SpotRelayKit = { hqUrl: () => ({ url: 'http://hq.invalid', why: '' }), writeUrl: async () => ({ ok: true, detail: '' }),
    renew: async () => ({ ok: true, detail: '' }), status: async () => ({ ok: true, detail: '' }), notice: async () => ({ ok: false, detail: 'no spot-notify.ts on this host' }) };
  expect(await relayReadiness(kit, host)).toEqual({ relay: 'no-notice', why: `a reclaim notice from ${host} does not reach HQ: no spot-notify.ts on this host` });
  expect((await relayReadiness({ ...kit, notice: async () => ({ ok: true, detail: '' }) }, host)).relay).toBe('ok');
});

test('a warning HQ refuses is asked again more and more slowly, and the two-minute notice still goes out at once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-backoff-')), bin = join(root, 'bin'), reclaim = join(root, 'reclaim');
  mkdirSync(bin);
  writeFileSync(join(bin, 'curl'), `#!/bin/bash
case "\${*: -1}" in
  */api/token) printf 'fixture-token' ;;
  */spot/instance-action) [[ -e ${reclaim} ]] && printf '%s' '{"action":"terminate","time":"${time}"}' || exit 22 ;;
  */recommendations/rebalance) printf '%s' '{"noticeTime":"${time}"}' ;;
  *) exit 22 ;;
esac
`, { mode: 0o755 });
  const gdate = Bun.spawnSync(['date', '-u', '-d', '@0']).exitCode === 0 ? null : Bun.which('gdate');
  if (gdate) writeFileSync(join(bin, 'date'), `#!/bin/bash\nexec ${JSON.stringify(gdate)} "$@"\n`, { mode: 0o755 });
  const seen: string[] = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) { seen.push((await request.json() as { signal: string }).signal); return new Response('no', { status: 403 }); } });
  const child = Bun.spawn(['bash', 'scripts/res/spot-notice-watch.sh', host, 'aws', 'live', '0.1', resolve('.')], {
    env: { HOME: root, TMPDIR: root, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, ELANOUS_KEY_CACHE_DIR: join(root, 'keys'),
      ELANOUS_BRAIN_RELAY_URL: server.url.origin, ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic-not-a-credential' }, stdout: 'ignore', stderr: 'ignore' });
  try {
    await Bun.sleep(9_000);
    const warned = seen.length;
    expect(warned).toBeGreaterThanOrEqual(2);
    expect(warned).toBeLessThanOrEqual(5);   // after 0, 1, 3 and 7 seconds; every pass before
    expect(existsSync(join(root, '.elanous/spot/draining'))).toBe(false);   // advice does not close the machine to new work
    writeFileSync(reclaim, '');
    const until = Date.now() + 5_000;
    while (!seen.includes('interrupt') && Date.now() < until) await Bun.sleep(50);
    expect(seen).toContain('interrupt');
  } finally { child.kill(); await child.exited; server.stop(true); rmSync(root, { recursive: true, force: true }); }
}, 30_000);
