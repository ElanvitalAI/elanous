import { spawnSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runStateConverge } from '../../../loop-agent/v3/state-converge.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { installInBackground, installRelayAgent, relayAgentSpec, relayBaseline, renderRelayAgentPlist, type InstallPorts } from '../../../llm/brain-relay/install.js';
import { claimSwap, draining, relayBuild, residentPolicy, swapDir, swapping } from '../../../llm/brain-relay/resident.js';

const full = lintAgentDir(join(import.meta.dir, '../../../../graphs/loop-agents/guardian')).compiled!.subs
  .find(s => s.id === 'host-baseline')!.stateConverge!;
const spec = { ...full, items: full.items.filter(i => i.id === 'brain-relay-resident') };
const policy = residentPolicy();

/** `freeAfter`: launchd refuses a start for this long after the old process was told to go · `endsAfter`: when the running answer ends. */
function tick(eios: number, busy = false, age = 0, silent = false, freeAfter = 0, endsAfter = Infinity) {
  const home = mkdtempSync(join(tmpdir(), 'relay-world-'));
  const options = { home, stateDir: home, execPath: process.execPath, cliPath: 'sim' };
  const plist = renderRelayAgentPlist(relayAgentSpec(options));
  const breaches: string[] = [];
  let now = Date.now(), boots = 0, verified = 0, loaded = true;
  let waited: number | undefined, away = 0, out = 0, resensed: boolean | undefined;
  const start = now;
  const ports: InstallPorts = {
    platform: 'darwin', read: () => plist, write: () => {}, now: () => now, sleep: ms => { now += ms; },
    breach: detail => breaches.push(detail),
    probe: () => {
      if (!loaded) return null;
      if (!boots) return { ...relayBuild(), buildId: 'previous', startedAt: new Date(start - age).toISOString(), busy: busy && now - start < endsAfter, pid: 1 };
      verified++;
      return silent ? null : { ...relayBuild(), startedAt: new Date(now).toISOString(), busy: false, pid: 2 };
    },
    launchctl: ([op]) => {
      if (op === 'print') return { status: loaded ? 0 : 113, stderr: '', stdout: `environment = {\n ELANOUS_STATE_DIR => ${home}\n}` };
      if (op === 'bootout') {
        loaded = false; out = now;
        resensed = relayBaseline(ports, home, home).resident; // the guardian looks while nothing is loaded
        if (draining(join(home, 'brain-relay'), 1, start)) waited = now - start;
      }
      if (op === 'bootstrap' && (away = now - out, !(loaded = ++boots > eios && now - out >= freeAfter))) return { status: 5, stderr: 'Input/output error' };
      return { status: 0, stderr: '' };
    },
  };
  try {
    const report = runStateConverge(spec, {
      at: new Date(now).toISOString(), nowMs: now, stateRoot: home, sent: {}, mark: () => {}, post: () => 1,
      exec: (_, program) => {
        const a = JSON.parse(Buffer.from(program.split("'")[1]!, 'base64').toString());
        if (a.op === 'fix') {
          if (a.fix.argv.slice(1).join(' ') !== 'brain relay install --hq --drain --background') return null;
          const r = installRelayAgent({ ...options, drain: true }, ports);
          return JSON.stringify(r.ok ? { line: r.detail } : { error: r.detail });
        }
        const sense = (s: { argv: string[]; count: string }) => {
          if (s.argv.slice(1).join(' ') !== 'brain relay resident --hq') return null;
          const r = relayBaseline(ports, home, home);
          return Number(new RegExp(s.count).test(`resident=${r.resident ? 'yes' : 'no'}`));
        };
        return JSON.stringify(a.senses ? { values: a.senses.map(sense) } : { value: sense(a.sense) });
      },
    });
    const facts = boots ? readFileSync(join(home, 'brain-relay/resident.jsonl'), 'utf8') : '';
    return { status: report.results[0]?.status, boots, verified, breaches, waited, facts, away, resensed, took: now - start };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

test('idle stale build drains before bootout, retries one EIO and verifies before guardian re-senses', () => {
  expect(tick(1)).toMatchObject({ status: 'converged', waited: 0, boots: 2, verified: 2, breaches: [] });
});
test('busy stale relay defers until max age, then waits the bounded drain', () => {
  expect(tick(0, true)).toMatchObject({ status: 'ok', boots: 0 });
  expect(tick(0, true, policy.age)).toMatchObject({ status: 'converged', waited: policy.drain });
});
test('persistent EIO and loaded-but-silent both leave a fact and GUARDIAN breach', () => {
  for (const r of [tick(Infinity), tick(0, false, 0, true)]) {
    expect(r.status).toBe('fix-failed');
    if (r.verified) expect(r.boots).toBe(1);
    else expect(r.away).toBeGreaterThanOrEqual(policy.bootstrapWait - policy.poll);
    expect(r.facts).toContain('install-failed');
    expect(r.breaches).toHaveLength(1);
  }
});
test('RELAY-SWAP-WAITS: a running answer ends before the old relay goes, and a start that launchd refuses for seconds still comes up', () => {
  const answerMs = policy.drain / 2, refusedMs = policy.bootstrapWait / 2;
  const r = tick(0, true, policy.age, false, refusedMs, answerMs);
  expect(r).toMatchObject({ status: 'converged', breaches: [], resensed: true });
  expect(r.waited).toBeGreaterThanOrEqual(answerMs);
  expect(r.waited).toBeLessThan(policy.drain);
  expect(r.away).toBeLessThan(refusedMs + policy.poll * 2);
});
test('two swaps started together: one runs, and it is held for as long as its process lives', async () => {
  const home = mkdtempSync(join(tmpdir(), 'relay-swap-')), dir = swapDir(home);
  const module = JSON.stringify(join(import.meta.dir, '../../../llm/brain-relay/resident.js'));
  try {
    const one = () => Bun.spawn([process.execPath, '-e', `const { claimSwap } = require(${module}); const got = claimSwap(${JSON.stringify(dir)}); console.log(got ? 'mine' : 'taken'); if (got) setInterval(() => {}, 1000);`], { stdout: 'pipe' });
    const both = [one(), one(), one()];
    const said = await Promise.all(both.map(async p => new TextDecoder().decode((await p.stdout.getReader().read()).value).trim()));
    expect([...said].sort()).toEqual(['mine', 'taken', 'taken']);
    const owner = both[said.indexOf('mine')]!;
    expect(swapping(dir)).toBe(owner.pid);
    // The agent is one per user: a swap for another state folder waits for this one too.
    for (const stateDir of [home, join(home, 'other')]) expect(installRelayAgent({ stateDir, home }, { platform: 'darwin' })).toEqual({ ok: false, detail: `another swap is running (pid ${owner.pid})` });
    expect(installInBackground(['/bin/false'], home)).toEqual({ ok: true, detail: `a swap is already running (pid ${owner.pid})` });
    owner.kill('SIGKILL'); await owner.exited;   // it left its file behind
    expect(swapping(dir)).toBeNull();
    const release = claimSwap(dir)!; expect(swapping(dir)).toBe(process.pid);
    release(); expect(swapping(dir)).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 30_000);

test("the baseline's own command swaps a relay in the background while a client with shipped settings keeps asking", async () => {
  const home = mkdtempSync(join(tmpdir(), 'relay-cli-')), state = join(home, '.elanous-hqstate'), dir = join(state, 'brain-relay'), bin = join(home, 'bin'), own = join(home, '.local/share/elanous/bin'), src = join(import.meta.dir, '../../../..');
  const answerMs = policy.drain / 2; for (const d of [bin, dir, own]) mkdirSync(d, { recursive: true });
  // The relay: answers health and turns on a real port. The old one takes `answerMs` for its answer and is busy for as long.
  writeFileSync(join(home, 'relay.ts'), `import { relayBuild, draining } from ${JSON.stringify(join(src, 'src/llm/brain-relay/resident.js'))};
import { readFileSync, writeFileSync } from 'node:fs';
const [dir, build, answerMs] = process.argv.slice(2), startedAt = new Date(Date.now() - ${policy.age}).toISOString();
let answering = 0;
const row = { ...relayBuild(), ...(build ? { buildId: build } : {}), startedAt, pid: process.pid };
// The new one takes the port of the old one, as the real relay does.
const port = build ? 0 : Number(new URL(readFileSync(dir + '/url', 'utf8').split('\\n')[0]).port);
const s = Bun.serve({ port, hostname: '127.0.0.1', fetch: async q => {
  if (new URL(q.url).pathname.endsWith('/health')) return Response.json({ ...row, busy: answering > 0 });
  if (draining(dir)) return Response.json({ error: { code: 'draining', status: 503, retryable: false } }, { status: 503 });
  answering++; if (build) writeFileSync(dir + '/asked', '');
  await Bun.sleep(Number(answerMs)); setTimeout(() => { answering--; }, 50);   // the answer is out before it counts as ended
  return new Response([{ admitted: { backend: 'agy', ref: 'agy:x', waitedMs: 0 } }, { event: { type: 'text', delta: build || 'new' } }, { done: {} }].map(f => JSON.stringify(f)).join('\\n'), { headers: { 'content-type': 'application/x-ndjson' } }); } });
writeFileSync(dir + '/url', ['http://127.0.0.1:' + s.port, process.pid, JSON.stringify(row)].join('\\n'));`);
  // launchd: refuses a start with error 5 until two seconds after the old process went.
  writeFileSync(join(bin, 'launchctl'), `#!/bin/bash
cd '${home}'; echo "$1 $(date +%s)" >> calls
case $1 in
print) [[ -e loaded ]] || exit 113; printf 'environment = {\\n ELANOUS_STATE_DIR => ${state}\\n}\\n' ;;
bootout) kill "$(sed -n 2p '${dir}/url')"; rm loaded; date +%s > out ;;
bootstrap) (( $(date +%s) - $(cat out) >= 2 )) || { echo 'Input/output error' >&2; exit 5; }; touch loaded
  '${process.execPath}' relay.ts '${dir}' '' 0 > /dev/null 2>&1 & echo $! >> pids ;;
esac
`, { mode: 0o755 });
  // The real command line of \`eln\`, on a machine that says it is a Mac.
  writeFileSync(join(home, 'eln.ts'), `Object.defineProperty(process, 'platform', { value: 'darwin' });
const { Command } = await import(${JSON.stringify(join(src, 'node_modules/commander'))}), { registerBrainRelayCommands } = await import(${JSON.stringify(join(src, 'src/llm/brain-relay/cli.js'))});
const eln = new Command(); registerBrainRelayCommands(eln.command('brain')); await eln.parseAsync(process.argv);`);
  writeFileSync(join(own, 'elanous'), `#!/bin/bash\nexec '${process.execPath}' '${join(home, 'eln.ts')}' "$@"\n`, { mode: 0o755 });
  writeFileSync(join(home, 'loaded'), '');
  const env = { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, PATH: `${bin}:${process.env.PATH}` };
  const old = Bun.spawn([process.execPath, join(home, 'relay.ts'), dir, 'previous', String(answerMs)], { env });
  const until = async (what: () => boolean) => { while (!what()) await Bun.sleep(50); };
  const text = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
  try {
    await until(() => text(join(dir, 'url')) !== '');
    _resetRelayClientForTest();
    const client = makeHqRelayProvider('agy', { url: () => text(join(dir, 'url')).split('\n')[0]!, token: () => 't', capsuleBase: () => 'c', log() {}, fallback: async () => null });
    const ask = async () => { let said = ''; for await (const e of client.streamChat!([{ role: 'user', content: 'x' }], {})) if (e.type === 'text') said += e.delta; return said; };
    let answeredAt = 0;
    const running = ask().finally(() => { answeredAt = Date.now(); }); await until(() => existsSync(join(dir, 'asked')));
    // The guardian's own repair, as it is shipped: it senses the old relay, runs the item's command and senses again.
    const began = Date.now(), report = runStateConverge(spec, { at: new Date(began).toISOString(), nowMs: began, stateRoot: state, sent: {}, mark: () => {}, post: () => 1,
      exec: (_, program) => spawnSync('python3', ['-c', program], { env, encoding: 'utf8' }).stdout });
    expect(report.results[0]?.status).toBe('converged');
    await Bun.sleep(0); expect(answeredAt).toBe(0);   // the repair came back while the old relay was still answering
    await until(() => draining(dir, old.pid));
    // Asked in the middle of the swap: the old relay finishes the answer it had begun, and the new one gives this one.
    expect(await Promise.all([running, ask()])).toEqual(['previous', 'new']);
    await until(() => swapping(swapDir(home)) === null);
    expect(Date.now() - began).toBeGreaterThanOrEqual(answerMs);
    const lines = text(join(home, 'calls')).trim().split('\n'), calls = lines.map(l => l.split(' ')[0]);
    const goneAt = Number(lines.find(l => l.startsWith('bootout'))!.split(' ')[1]) + 1;   // whole seconds
    expect(goneAt * 1000).toBeGreaterThanOrEqual(answeredAt);   // it was stopped after that answer, not in the middle of it
    expect(calls.filter(c => c === 'bootout')).toHaveLength(1);
    expect(calls.filter(c => c === 'bootstrap')).not.toHaveLength(1);   // refused at first
    expect(text(join(dir, 'resident.jsonl'))).not.toContain('install-failed');
  } finally {
    old.kill(); for (const pid of text(join(home, 'pids')).split('\n').filter(Boolean)) try { process.kill(Number(pid)); } catch { /* already gone */ }
    rmSync(home, { recursive: true, force: true });
  }
}, 90_000);

test('the longest swap ends inside what a client with shipped settings waits', async () => {
  // The simulated launchd refuses every start until the time for it is almost over, after an answer that used the whole drain.
  const r = tick(0, true, policy.age, false, policy.bootstrapWait - policy.poll);
  expect(r.status).toBe('converged');
  _resetRelayClientForTest();
  let clock = 0, back = false;
  const client = makeHqRelayProvider('agy', { url: () => 'http://100.64.0.9:7841', token: () => 't', capsuleBase: () => 'c', log() {}, fallback: async () => null, now: () => clock,
    sleep: async ms => { clock += ms; back = clock >= r.took; },
    fetch: (async () => { if (!back) throw new Error('connection refused');
      return new Response([{ admitted: { backend: 'agy', ref: 'agy:x', waitedMs: 0 } }, { event: { type: 'text', delta: 'new' } }, { done: {} }].map(f => JSON.stringify(f)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } }); }) as unknown as typeof fetch });
  let said = ''; for await (const e of client.streamChat!([{ role: 'user', content: 'x' }], {})) if (e.type === 'text') said += e.delta;
  expect(said).toBe('new');
  expect(clock).toBeGreaterThanOrEqual(policy.drain);
});
