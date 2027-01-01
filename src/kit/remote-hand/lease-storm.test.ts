// HAND-TUI-LEASE-STATUS-SPAWN-STORM · wrapper-1203.fixture from fff4238b9fe (synthetic facts).
import { expect, test, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { hostPath, hostPathAbsolute } from '../../worker/host-layout.js';
import { askLeaseHolder, liveHqMailBase, wrapperFacts } from './hq-mail-client.js';
import { liveHqMailPolicy } from './hq-mail-policy.js';
import { refreshHandWrapper } from './wrapper-refresh.js';
import { adoptRemoteHandMark } from './cli-forward.js';
import { prepScript } from '../hand-spawn/live.js';

const old = readFileSync(join(import.meta.dir, 'fixtures', 'wrapper-1203.fixture'), 'utf8');
const homes: string[] = [];
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture(holder = 'leader', beforeAnswer = '') {
  const home = mkdtempSync(join(tmpdir(), 'hand-lease-'));
  homes.push(home);
  const root = join(home, 'seats');
  const bin = join(home, '.local/share/elanous/bin');
  const real = join(bin, 'eln');
  const counter = join(home, 'asks');
  const cache = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home);
  expect(cache.startsWith(home + '/')).toBe(true);
  mkdirSync(bin, { recursive: true });
  writeFileSync(counter, '');
  writeFileSync(real, `#!/bin/sh
[ "$*" = 'hq lease status --json' ] || { echo "$*" > "$HOME/sweep"; exit 1; }
echo $$ >> "$HOME/asks"
${beforeAnswer}
[ ! -e "$HOME/fail" ] || exit 1
echo '{"ok":true,"expired":false,"record":{"holder":"${holder}"}}'
`, { mode: 0o755 });
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\necho ssh\n', { mode: 0o755 });
  const env = { HOME: home, PATH: bin + ':' + process.env.PATH };
  function install(seat: string, text = old.replace('HAND-OLD', seat)) {
    const file = join(root, seat, '.hq-bin/eln');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, { mode: 0o755 });
    return file;
  }
  return { home, root, env, real, cache, install, count: () => readFileSync(counter, 'utf8').split('\n').length - 1 };
}

function wrapperCall(beforeAnswer: string) {
  const { home, env, install, count, real, cache } = fixture('H2', beforeAnswer);
  const file = install('HAND-OLD');
  expect(refreshHandWrapper(file).changed).toBe(true);
  writeFileSync(join(dirname(real), 'ssh'), '#!/bin/sh\necho "$5"\n');
  const invoke = async () => {
    const p = Bun.spawn([file, 'msg', 'list'], {
      env: { ...env, ELANOUS_HQ_GATE_OFF: '1', ELANOUS_HQ_LEASE_ASK_CAP: '2' }, stdout: 'pipe',
    });
    expect(await p.exited).toBe(0);
    return (await new Response(p.stdout).text()).trim();
  };
  return { home, invoke, count, cache };
}

function seedFutureHolder(cache: string) {
  mkdirSync(dirname(cache), { recursive: true });
  writeFileSync(cache, 'H1\n');
  utimesSync(cache, 0, new Date(Date.now() + 3_600_000));
}

test('mail replaces a future-dated holder and reuses the answer on reconnect', async () => {
  const { cache, install, env, count } = fixture('H2');
  const base = liveHqMailBase(install('HAND-OLD'), env);
  seedFutureHolder(cache);
  expect(await base(2)).toStartWith('https://H2.gate.example:');
  expect(readFileSync(cache, 'utf8')).toBe('H2\n');
  expect(await base(3)).toStartWith('https://H2.gate.example:');
  expect(count()).toBe(1);
});

test('wrapper asks REAL and replaces a future-dated holder', async () => {
  const { cache, invoke, count } = wrapperCall('');
  seedFutureHolder(cache);
  expect(await invoke()).toBe('H2');
  expect(count()).toBe(1);
  expect(readFileSync(cache, 'utf8').trim()).toBe('H2');
});

test('cold wrappers wait for one delayed ask instead of routing to the maker', async () => {
  const { invoke, count } = wrapperCall('sleep 0.5');
  expect(await Promise.all(Array.from({ length: 4 }, invoke))).toEqual(Array(4).fill('H2'));
  expect(count()).toBe(1);
});

test('wrapper reaps a timed-out ask before falling back', async () => {
  const { home, invoke } = wrapperCall('exec sleep 30');
  expect(await invoke()).toBe('maker');
  const pid = Number(readFileSync(join(home, 'asks'), 'utf8'));
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
}, 10000);

test('slow mail ask preserves a newer holder for the next reconnect', async () => {
  const { home, real, cache, install, env, count } = fixture('H1', 'sleep 0.5');
  const base = liveHqMailBase(install('HAND-OLD'), env);
  mkdirSync(dirname(cache), { recursive: true });
  const pending = askLeaseHolder(real, home);
  for (let i = 0; i < 100 && !count(); i++) await Bun.sleep(10);
  writeFileSync(cache, 'H2\n');
  expect(await pending).toBe('H1');
  expect(readFileSync(cache, 'utf8')).toBe('H2\n');
  expect(await base(2)).toStartWith('https://H2.gate.example:');
  expect(count()).toBe(1);
});

test('six running hands pick up the host sweep on their next hq-tool exec', async () => {
  const { env, root, install, count } = fixture();
  const paths = Array.from({ length: 6 }, (_, i) => install('HAND-' + i));
  const gate = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req =>
    new Response(new URL(req.url).searchParams.get('seat'), { headers: { 'x-eln-exit': '0' } }) });
  try {
    const invoke = async (file: string) => {
      const p = Bun.spawn([file, 'work', 'hq-tool', 'account-pace', '--args-b64', 'e30=', '--surface', 'tui'],
        { env: { ...env, ELANOUS_HQ_GATE_URL: gate.url.origin }, stdout: 'pipe' });
      expect(await p.exited).toBe(0);
      return new Response(p.stdout).text();
    };
    const sweep = await simCli(['hand', 'wrapper-refresh', '--seats-root', root, '--json'], {
      mode: 'spawn', allowPaths: [['hand', 'wrapper-refresh']], cwd: env.HOME, env, stateRoot: join(env.HOME, 'test-state'),
    });
    expect(sweep.exitCode).toBe(0);
    const replies = await Promise.all(paths.map(invoke));
    expect(count()).toBe(1);
    expect(replies).toEqual(['HAND-0', 'HAND-1', 'HAND-2', 'HAND-3', 'HAND-4', 'HAND-5']);
    expect(JSON.parse(sweep.stdout.toString()).filter((r: { changed: boolean }) => r.changed)).toHaveLength(6);
    expect(await invoke(paths[0]!)).toBe('HAND-0');
    expect(count()).toBe(1);
    expect(new Set(paths.map(p => readFileSync(p, 'utf8').split('\n')[1])).size).toBe(1);
  } finally { gate.stop(true); }
}, 30000);

test('boot keeps maker, gate, root, seat and executable copies with one backup', () => {
  const { home, install } = fixture();
  const file = install('HAND-OLD');
  const dir = dirname(file);
  writeFileSync(join(dir, 'elanous'), old);
  adoptRemoteHandMark({ HOME: home }, dirname(dir));
  const text = readFileSync(file, 'utf8');
  expect(text).toMatch(/^# hq-wrapper-rev: [a-f0-9]+$/m);
  expect(wrapperFacts(text)).toEqual({ gateDomain: 'gate.example', madeBy: 'maker' });
  expect(text).toContain('SEAT=HAND-OLD\n');
  expect(text).toContain('mkdir -p /srv/hq/seats/$SEAT');
  expect(readFileSync(join(dir, 'elanous'), 'utf8')).toBe(text);
  expect(statSync(file).mode & 0o777).toBe(0o755);
  expect(refreshHandWrapper(file)).toEqual({ changed: false, reason: 'current' });
  expect(readFileSync(join(dir, '.eln.prev'), 'utf8')).toBe(old);
});

test('foreign, ambiguous and unsafe facts stay byte-identical', () => {
  const { install } = fixture();
  for (const text of ['#!/bin/sh\nexit 0', old + 'SEAT=OTHER\n', old.replace('gate.example', 'a;b'), old.replaceAll('/srv', '/a;bad')]) {
    const file = install('HAND-OLD', text);
    expect(refreshHandWrapper(file)).toEqual({ changed: false, reason: expect.any(String) });
    expect(readFileSync(file, 'utf8')).toBe(text);
  }
});

test('eight reconnects share one child and then read the host cache', async () => {
  const { home, real, count, cache } = fixture();
  const burst = () => Promise.all(Array.from({ length: 8 }, () => askLeaseHolder(real, home)));
  const answers = await burst();
  expect(count()).toBe(1);
  expect(answers).toEqual(Array(8).fill('leader'));
  expect(readFileSync(cache, 'utf8')).toBe('leader\n');
  writeFileSync(cache, 'new-leader\n');
  expect(await burst()).toEqual(Array(8).fill('new-leader'));
  expect(count()).toBe(1);
});

test('a holder published in the same millisecond as the integer clock is kept (fractional mtime)', async () => {
  const { home, real, cache, count } = fixture('H1', 'sleep 0.5');
  const clock = Date.now();
  mkdirSync(dirname(cache), { recursive: true });
  const pending = askLeaseHolder(real, home, () => clock);
  for (let i = 0; i < 100 && !count(); i++) await Bun.sleep(10);
  writeFileSync(cache, 'H2\n');
  utimesSync(cache, 0, (clock + 0.6) / 1000);
  expect(statSync(cache).mtimeMs).toBeGreaterThan(clock);
  expect(await pending).toBe('H1');
  expect(readFileSync(cache, 'utf8')).toBe('H2\n');
});

test('expired cache, minimum interval, failure doubling, cap and recovery', async () => {
  const { home, real, count, cache } = fixture();
  const { holderAskMinMs: min, reconnectMaxMs: cap } = liveHqMailPolicy();
  let clock = Date.now();
  const ask = () => askLeaseHolder(real, home, () => clock);
  expect(await ask()).toBe('leader');
  utimesSync(cache, 0, 0);
  writeFileSync(join(home, 'fail'), '');
  expect(await ask()).toBeNull();
  expect(count()).toBe(1);
  clock += min;
  for (let i = 0; i < 6; i++) {
    expect(await ask()).toBeNull();
    clock += Math.min(cap, min * 2 ** i) - 1;
    expect(await ask()).toBeNull();
    expect(count()).toBe(i + 2);
    clock++;
  }
  rmSync(join(home, 'fail'));
  expect(await ask()).toBe('leader');
});

test('spawn prep sweeps the remote parent and tolerates an older CLI', () => {
  const { home, root, env } = fixture();
  const script = prepScript({ home, dir: join(root, 'HAND-OLD'), hqRoot: home, ensure: 'true',
    wrapper: old, launch: 'true', files: [], runtime: 'codex' });
  expect(Bun.spawnSync(['bash', '-c', script], { env }).exitCode).toBe(0);
  expect(readFileSync(join(home, 'sweep'), 'utf8').trim()).toBe('hand wrapper-refresh --seats-root ' + root);
});
