// LEASE-SPEAKS-BEFORE-IT-ENDS — the real guardian pulse over a real lease ledger, and the real tool list of a body over a real ended lease.
// Invented: the computers, the clock, the keys (there are none: every copy holds a word), the renewal command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { watchLeases } from '../../../kit/credential-keeper/lease-watch.js';
import { STATIC_LEASE_RECORD_FORMAT, type StaticLeaseRecord } from '../../../secret/static-lease.js';
import { STATIC_LEASE_COPY_FORMAT } from '../../../secret/static-lease-consumer.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'A-LEASE-SPEAKS-BEFORE-IT-ENDS', H = 3_600_000, REPO = join(import.meta.dir, '..', '..', '..', '..');
const T0 = Date.parse('2026-12-24T00:00:00Z');
const lease = (target: string, key: string, endsInH: number, more: Partial<StaticLeaseRecord> = {}): StaticLeaseRecord => ({
  format: STATIC_LEASE_RECORD_FORMAT, leaseId: `sl_${target}_${key}_${endsInH}`, kind: 'static', id: key, envName: `${key}_KEY`.toUpperCase(), cacheName: `${key}_key`, target, targetType: 'host',
  issuedAt: new Date(T0 + (endsInH - 72) * H).toISOString(), expiresAt: new Date(T0 + endsInH * H).toISOString(), ttlMs: 72 * H, fingerprint8: '00000000', ...more });

function guardian(root: string) {
  const leases = [lease('left-the-list', 'search', 11), lease('left-the-list', 'market', 40), lease('ended-quietly', 'search', -1), lease('both', 'market', -5), lease('both', 'search', 5),
    lease('renewed-since', 'search', -40), lease('renewed-since', 'search', 60), lease('taken-back', 'search', -1, { revokedAt: '2026-12-23T00:00:00Z' }), lease('retired', 'search', -1),
    lease('tab-host', 'search', 3), lease('silent-tab-host', 'search', 3), lease('a-spot', 'relay', 3, { spotKey: { sha256: '0', backends: [] } })];
  const inService = new Set(leases.map(l => l.target).filter(h => h !== 'retired'));
  let hours = 0, works = true;
  const asked: string[] = [], mails: string[] = [], memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const tick = (h: number): string[] => {
    hours = h; const from = asked.length, now = new Date(T0 + h * H);
    runResidentPulse({
      stateRoot: root, now, memory, onlySub: 'keys', probes: () => [{ host: 'sim', reachable: true, load1: 0.5, ncpu: 4 }], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [],
      heavy: () => { throw Error('not in this part'); }, beat: () => {},
      post: (key, to, body) => { if (key.includes('lease')) mails.push(`${to} ${key.split(':').slice(0, 2).join(':')} ${body}`); return mails.length; },
      // One tab host answers, with a lease its own disk shows as running; the other does not answer, so nobody has read its lease.
      remoteHosts: () => ['tab-host', 'silent-tab-host'], remoteProbe: host => host === 'tab-host' ? { accounts: [], leases: [] } : null,
      watchedLeases: (seen, before) => watchLeases(leases, inService, seen, +now, before),
      leaseRenew: (host, names) => {
        asked.push(`${host}:${names.join(',')}`);
        if (works) for (const n of names) { const old = leases.find(l => l.target === host && l.cacheName.toUpperCase() === n)!; leases.push({ ...old, leaseId: `${old.leaseId}-new-${h}`, issuedAt: now.toISOString(), expiresAt: new Date(+now + 72 * H).toISOString() }); }
        return { ok: works, line: works ? 'rc=0' : 'rc=1 refused' };
      },
    } satisfies PulseDeps);
    return asked.slice(from).sort();
  };
  // Eleven hours are left: the lease of a computer that is no tab host is renewed. Nothing that ended or was taken back is issued again.
  assert.deepEqual(tick(0), ['both:SEARCH_KEY', 'left-the-list:SEARCH_KEY', 'silent-tab-host:SEARCH_KEY']);
  const told = mails.filter(m => m.startsWith('OP ')).map(m => m.split(' ')[1]).sort();
  assert.deepEqual(told, ['guardian-lease-ended:both', 'guardian-lease-ended:ended-quietly'], JSON.stringify(mails));
  assert.ok(mails.every(m => /lease has ended/u.test(m) && /--renew/u.test(m)), mails.join('\n'));
  assert.deepEqual(tick(1), []);
  // A day later the other key comes near its end and the renewal is refused: OP hears it while the key still works.
  works = false; mails.length = 0;
  assert.deepEqual(tick(29), ['left-the-list:MARKET_KEY']);
  const word = mails.find(m => m.includes('guardian-lease-ending:left-the-list'));
  assert.ok(word?.startsWith('OP ') && word.includes('MARKET_KEY ends at 2026-12-25T16:00:00.000Z') && word.includes('renewal did not work'), JSON.stringify(mails));
  return { asked, told, hours };
}

/** The list of tools a body gets, in a process of its own whose home holds a Grok key lease in the named state. */
function toolsOfABody(root: string, state: 'ended' | 'running' | 'none') {
  const home = join(root, `home-${state}`), meta = join(home, '.elanous', 'secrets-lease', 'meta'), cache = join(home, '.cache');
  mkdirSync(meta, { recursive: true }); mkdirSync(cache, { recursive: true });
  const copyPath = join(cache, 'xai_api_key');
  if (state !== 'none') {
    writeFileSync(copyPath, 'an-invented-word', { mode: 0o600 });
    writeFileSync(join(meta, 'xai_api_key.json'), JSON.stringify({ format: STATIC_LEASE_COPY_FORMAT, leaseId: 'sl_scene', kind: 'static', id: 'xai', cacheName: 'xai_api_key', target: 'sim', issuedAt: '2026-12-21T00:00:00Z',
      expiresAt: state === 'ended' ? '2026-12-24T00:00:00Z' : '2099-01-01T00:00:00Z', copyPath }), { mode: 0o600 });
  }
  const code = `
    const { withConfiguredWebSearch } = await import('./src/core-turn/configured-web-search.ts');
    const { listWebSearchProviders } = await import('./src/web-search/index.ts');
    const { getGrokApiKey } = await import('./src/config.ts');
    let own = 'no key'; try { if (getGrokApiKey()) own = 'key'; } catch (e) { own = e.name; }
    const built = withConfiguredWebSearch({ specs: [{ name: 'Bash' }], dispatch: async () => 'ran' }, 'agent');
    console.log('@@' + JSON.stringify({ tools: built.specs.map(s => s.name), ran: await built.dispatch('Bash', {}), grok: listWebSearchProviders().find(p => p.id === 'grok').available, own }));`;
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: home, ELANOUS_KEY_CACHE_DIR: cache, ELANOUS_STATE_DIR: join(home, '.elanous'), ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  const r = spawnSync(process.execPath, ['-e', code], { cwd: REPO, env, encoding: 'utf8', timeout: 60_000 }); // wait-reason: one short process of this scene
  const line = r.stdout.split('\n').find(l => l.startsWith('@@'));
  assert.ok(line, `${state}: the body ended before its first turn\n${r.stderr.slice(-1500)}`);
  return JSON.parse(line.slice(2)) as { tools: string[]; ran: string; grok: boolean; own: string };
}

export function leaseScene(root: string) {
  const g = guardian(join(root, 'hq'));
  const ended = toolsOfABody(root, 'ended'), running = toolsOfABody(root, 'running'), none = toolsOfABody(root, 'none');
  // The body keeps its tools and works. The Grok search is «not available», as without a key. A brain that needs this key is still stopped by name.
  assert.deepEqual([ended.ran, ended.grok, ended.own], ['ran', false, 'StaticLeaseExpiredError']);
  assert.deepEqual([running.grok, running.own, none.grok, none.own], [true, 'key', false, 'no key']);
  assert.deepEqual(ended.tools, none.tools);
  return { guardian: g, ended, running, none };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'A key lease is renewed or spoken of before it ends, and an ended key of an optional tool ends no body',
  async run(ctx) { mkdirSync(join(ctx.universeRoot, 'hq'), { recursive: true }); ctx.recorder.event('lease', leaseScene(ctx.universeRoot)); return { ok: true }; },
}];
