// Synthetic gate, clock, SSH and Darwin stat; all dispatch and cache logic is the generated product wrapper.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { createHqGate } from '../../../kit/hq-query-gate/index.js';
import { callHqTool, formatHqDoorAnswer, type HqDoorRun } from '../../../kit/remote-hand/hq-ledger.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';

export async function exerciseHq503Edges(root: string) {
  const dir = mkdtempSync(join(root, 'hq-edge-'));
  let mode = 'ok';
  let answer = 'live';
  let requests = 0;
  const gate = createHqGate({ run: async () => ({ kind: 'answered', code: 0,
    stdout: formatHqDoorAnswer({ ok: true, result: answer }), stderr: '', ageMs: 0, source: 'door' }) });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    requests++;
    if (mode === 'timeout') { await Bun.sleep(250); return new Response('', { status: 503 }); }
    if (mode === 'empty') return new Response('', { status: 200 });
    if (mode === 'broken') return new Response('broken line', { status: 200, headers: { 'x-eln-exit': '0' } });
    if (mode !== 'ok') return new Response('', { status: Number(mode) });
    return gate.handle(req);
  } });
  const endpoint = String(server.url).replace(/\/$/, '');
  const alternate = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => gate.handle(req) });
  const alternateEndpoint = String(alternate.url).replace(/\/$/, '');
  const prepare = (name: string, platform: 'linux' | 'darwin' = 'linux') => {
    const home = join(dir, name); mkdirSync(home, { recursive: true });
    const wrapper = join(home, 'wrapper');
    writeFileSync(wrapper, remoteHandWrapper('holder-a', 'HAND-01', home, { platform }), { mode: 0o700 });
    writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho hop >> "$HOME/hops"\necho \'ELN-HQ-ANSWER {"ok":true,"result":"ssh"}\'\n', { mode: 0o700 });
    writeFileSync(join(home, 'date'), '#!/bin/sh\nif [ "$1" = +%s ]; then echo 1700000000; else exec /bin/date "$@"; fi\n', { mode: 0o700 });
    if (platform === 'darwin') {
      writeFileSync(join(home, 'uname'), '#!/bin/sh\nif [ "$1" = -s ]; then echo Darwin; else exec /usr/bin/uname "$@"; fi\n', { mode: 0o700 });
      const darwinStat = process.platform === 'darwin' ? '/usr/bin/stat -f %m "$3"' : '/usr/bin/stat -c %Y "$3"';
      writeFileSync(join(home, 'stat'), `#!/bin/sh\nif [ "$1" = -f ] && [ "$2" = %m ]; then exec ${darwinStat}; fi\nexec /usr/bin/stat "$@"\n`, { mode: 0o700 });
    }
    const run = (holder = 'holder-a', url = endpoint): HqDoorRun => async argv => {
      const p = Bun.spawn([...argv], { env: { HOME: home, PATH: home + ':/usr/bin:/bin', ELANOUS_HQ_HOLDER: holder,
        ELANOUS_HQ_GATE_URL: url, ELANOUS_HQ_FORWARDED: '1', ELANOUS_HQ_WAIT_SECONDS: '0', ELANOUS_HQ_GATE_MAX_TIME: '0.1' }, stdout: 'pipe', stderr: 'pipe' });
      const [status, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
      return { status, stdout, stderr };
    };
    const call = async (tool: string, args: object = {}, holder = 'holder-a', url = endpoint) => {
      try { return { ok: true, value: await callHqTool(wrapper, tool, args, { surface: 'tui' }, { run: run(holder, url), log: () => {} }) }; }
      catch (e) { return { ok: false, error: e instanceof Error ? e.name : 'unknown', message: String(e) }; }
    };
    const hops = () => existsSync(join(home, 'hops')) ? readFileSync(join(home, 'hops'), 'utf8').trim().split('\n').length : 0;
    const pool = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home) + '.gate';
    const snapshot = (name: string) => readdirSync(pool).map(d => join(pool, d, name)).find(existsSync)!;
    const age = (file: string, seconds: number) => utimesSync(file, 1700000000 - seconds, 1700000000 - seconds);
    const setFresh = () => { for (const d of readdirSync(pool)) { const f = join(pool, d, 'account-pace'); if (existsSync(f)) age(f, 0); } };
    return { home, call, hops, snapshot, age, setFresh };
  };
  try {
    const failures = prepare('failure');
    const failureRows = [];
    for (const m of ['403', '404', '429', '500', 'empty', 'broken', 'timeout']) {
      mode = m;
      const result = await failures.call('msg_list', { to: 'HAND-01' });
      failureRows.push({ mode: m, ok: result.ok, error: result.error, denied: result.message?.includes('HQ gate denied the request') ?? false, hops: failures.hops() });
    }
    mode = '503';
    const write = await failures.call('msg_post', { to: 'HAND-01', body: 'synthetic' });
    const other = await failures.call('work-cells');
    const failureHops = failures.hops();
    mode = 'ok'; answer = '';
    const emptyValue = await failures.call('msg_list', { to: 'HAND-01' });

    const expiry = prepare('expiry');
    answer = 'saved'; await expiry.call('account-pace');
    const file = expiry.snapshot('account-pace');
    mode = '503';
    const expiryRows = [];
    for (const seconds of [29, 30, 299, 300]) {
      rmSync(file + '.failed', { force: true }); expiry.age(file, seconds);
      const before = requests;
      const result = await expiry.call('account-pace');
      expiryRows.push({ seconds, value: result.value, gateCalls: requests - before, hops: expiry.hops() });
    }
    // Future and damaged cached records cannot be returned as valid snapshots.
    writeFileSync(file, 'broken line\n'); expiry.age(file, 31);
    const brokenSnapshot = await expiry.call('account-pace');
    expiry.age(file, -1);
    const futureSnapshot = await expiry.call('account-pace');
    const expiryHops = expiry.hops();

    mode = 'ok';
    const a = prepare('account-a'); const b = prepare('account-b');
    answer = 'account-a'; const aFirst = await a.call('account-pace');
    answer = 'account-b'; const bFirst = await b.call('account-pace');
    answer = 'holder-b'; const moved = await a.call('account-pace', {}, 'holder-b');
    answer = 'endpoint-b'; const endpointFirst = await a.call('account-pace', {}, 'holder-a', alternateEndpoint);
    a.setFresh(); b.setFresh();
    answer = 'unexpected'; const aAgain = await a.call('account-pace');
    const bAgain = await b.call('account-pace'); const movedAgain = await a.call('account-pace', {}, 'holder-b');
    const endpointAgain = await a.call('account-pace', {}, 'holder-a', alternateEndpoint);

    const darwin = prepare('darwin', 'darwin');
    answer = 'mac-cache'; const macWarm = await darwin.call('account-pace');
    const macFile = darwin.snapshot('account-pace'); darwin.age(macFile, 30);
    mode = '503'; const macStale = await darwin.call('account-pace');
    rmSync(macFile + '.failed', { force: true }); darwin.age(macFile, 300);
    const macExpired = await darwin.call('account-pace');
    return { failureRows, write, other, failureHops, emptyValue, expiryRows, brokenSnapshot, futureSnapshot, expiryHops,
      isolation: [aFirst.value, bFirst.value, moved.value, endpointFirst.value, aAgain.value, bAgain.value, movedAgain.value, endpointAgain.value],
      darwin: [macWarm.value, macStale.value, macExpired.value, darwin.hops()] };
  } finally { server.stop(true); alternate.stop(true); rmSync(dir, { recursive: true, force: true }); }
}
