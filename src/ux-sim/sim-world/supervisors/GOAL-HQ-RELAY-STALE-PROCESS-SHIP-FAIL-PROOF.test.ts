import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runStateConverge } from '../../../loop-agent/v3/state-converge.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { installInBackground, installRelayAgent, relayAgentSpec, relayBaseline, renderRelayAgentPlist, type InstallPorts } from '../../../llm/brain-relay/install.js';
import { swapRelayWithToken } from '../../../llm/brain-relay/swap.js';
import { claimSwap, relayBuild, residentPolicy, swapDir, swapping, writeCurrentGen, writePeerInfo } from '../../../llm/brain-relay/resident.js';

const full = lintAgentDir(join(import.meta.dir, '../../../../graphs/loop-agents/guardian')).compiled!.subs
  .find(s => s.id === 'host-baseline')!.stateConverge!;
const spec = { ...full, items: full.items.filter(i => i.id === 'brain-relay-resident') };
const policy = residentPolicy();

/** Generation 1 runs an older build · `eios`: how many starts launchd refuses · `silent`: the new one never answers · `legacy`: the running relay cannot hand over. */
function tick(o: { eios?: number; busy?: boolean; age?: number; silent?: boolean; freeAfter?: number; legacy?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'relay-world-')), dir = join(home, 'brain-relay');
  const options = { home, stateDir: home, execPath: process.execPath, cliPath: 'sim' };
  const plist = renderRelayAgentPlist(relayAgentSpec(options));
  const breaches: string[] = [], posts: string[] = [], stopped: string[] = [];
  let now = Date.now(), boots = 0, up = false, main = 'old', silentMs = 0;
  const start = now, installed = relayBuild();
  const row = (gen: number) => ({ pid: gen === 2 ? process.ppid : process.pid, gen, buildId: gen === 2 ? installed.buildId : 'previous', handoverUrl: `http://127.0.0.1:${gen}`,
    startedAt: new Date(gen === 2 ? now : start - (o.age ?? 0)).toISOString(), mainListening: gen === 2 ? main === 'new' : main === 'old', running: 0, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '' });
  if (!o.legacy) { writeCurrentGen(dir, 1); writePeerInfo(dir, row(1)); }
  const ports: InstallPorts = {
    platform: 'darwin', read: () => plist, write: () => {}, remove: () => {}, now: () => now, sleep: ms => { now += ms; if (main === 'none') silentMs += ms; },
    breach: detail => breaches.push(detail),
    probe: () => main === 'new' ? { ...row(2), version: installed.version, busy: false } : main === 'old' ? { ...row(1), version: installed.version, busy: o.busy === true } : null,
    probeHandover: url => url.endsWith(':1') ? { ...row(1), busy: o.busy === true } : up && !o.silent ? { ...row(2), busy: false } : null,
    postHandover: (url, path) => {
      posts.push(`${url.at(-1)}${path.slice(path.lastIndexOf('/'))}`);
      if (path.endsWith('/yield')) main = 'none';
      if (path.endsWith('/take')) main = 'new';
      if (path.endsWith('/resume')) main = 'old';
      return { ok: true };
    },
    launchctl: ([op, target]) => {
      if (op === 'print') return { status: 0, stderr: '', stdout: `environment = {\n ELANOUS_STATE_DIR => ${home}\n}` };
      if (op === 'bootout') stopped.push(target!.split('/').at(-1)!);
      if (op === 'bootstrap') {
        if (++boots <= (o.eios ?? 0) || now - start < (o.freeAfter ?? 0)) return { status: 5, stderr: 'Input/output error' };
        up = true; if (!o.silent) writePeerInfo(dir, row(2));
      }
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
          const r = swapRelayWithToken({ ...options, drain: true }, ports, randomUUID());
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
    const facts = existsSync(join(dir, 'resident.jsonl')) ? readFileSync(join(dir, 'resident.jsonl'), 'utf8') : '';
    return { status: report.results[0]?.status, boots, posts, stopped, breaches, facts, main, silentMs, took: now - start };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

test('idle stale build: one refused start is asked again, the new one is checked first, and the old one is only told to give up the port', () => {
  expect(tick({ eios: 1 })).toMatchObject({ status: 'converged', main: 'new', boots: 2, posts: ['1/yield', '2/take', '1/confirm'], stopped: [], breaches: [] });
});
test('busy stale relay switches immediately without stopping the old generation', () => {
  for (const age of [0, policy.age]) {
    const r = tick({ busy: true, age });
    expect(r).toMatchObject({ status: 'converged', main: 'new', boots: 1, posts: ['1/yield', '2/take', '1/confirm'], stopped: [], breaches: [] });
    expect(r.took).toBeLessThan(policy.drain);
  }
});
test('persistent EIO and loaded-but-silent: the old relay goes on answering, with a fact and a GUARDIAN breach', () => {
  for (const r of [tick({ eios: Infinity }), tick({ silent: true })]) {
    expect(r).toMatchObject({ status: 'fix-failed', main: 'old', posts: [] });   // never asked to give up its port
    expect(r.stopped).not.toContain('com.elanous.brain-relay.g1');
    expect(r.facts).toContain('install-failed');
    expect(r.breaches).toHaveLength(1);
  }
  expect(tick({ eios: Infinity }).took).toBeGreaterThanOrEqual(policy.bootstrapWait - policy.poll);
});
test('RELAY-SWAP-WAITS: a start that launchd refuses until almost the end of its time costs no moment without a relay', () => {
  const r = tick({ busy: true, age: policy.age, freeAfter: policy.bootstrapWait - policy.poll });
  expect(r).toMatchObject({ status: 'converged', main: 'new', silentMs: 0, breaches: [] });
  expect(r.took).toBeGreaterThanOrEqual(policy.bootstrapWait - policy.poll);
});
test('a running relay that cannot hand over is not stopped by the guardian: its first change is asked for by name', () => {
  expect(tick({ legacy: true })).toMatchObject({ status: 'fix-failed', main: 'old', boots: 0, posts: [], stopped: [] });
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
    for (const stateDir of [home, join(home, 'other')]) expect(await installRelayAgent({ stateDir, home }, { platform: 'darwin', token: randomUUID() })).toEqual({ ok: false, detail: `another swap is running (pid ${owner.pid})` });
    expect(installInBackground(['/bin/false'], home)).toEqual({ ok: true, detail: `a swap is already running (pid ${owner.pid})` });
    owner.kill('SIGKILL'); await owner.exited;   // it left its file behind
    expect(swapping(dir)).toBeNull();
    const release = claimSwap(dir)!; expect(swapping(dir)).toBe(process.pid);
    release(); expect(swapping(dir)).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 30_000);

test("the baseline's own command swaps a relay in the background while a client with shipped settings keeps asking", async () => {
  const home = mkdtempSync(join(tmpdir(), 'relay-cli-')), state = join(home, '.elanous-hqstate'), dir = join(state, 'brain-relay'), bin = join(home, 'bin'), own = join(home, '.local/share/elanous/bin'), src = join(import.meta.dir, '../../../..');
  const answerMs = 15_000; for (const d of [bin, dir, own]) mkdirSync(d, { recursive: true });
  // The relay: answers health and turns on a real port, and hands that port over. The old one takes `answerMs` for its answer.
  writeFileSync(join(home, 'relay.ts'), `import { generationProof, relayBuild, writeCurrentGen, writePeerInfo } from ${JSON.stringify(join(src, 'src/llm/brain-relay/resident.js'))};
import { readFileSync, writeFileSync } from 'node:fs';
const [dir, build, answerMs] = process.argv.slice(2), startedAt = new Date(Date.now() - ${policy.age}).toISOString();
let answering = 0, yielded = false;
const gen = build ? 1 : 2, key = process.env.ELANOUS_BRAIN_RELAY_TOKEN, row = { ...relayBuild(), ...(build ? { buildId: build } : {}), startedAt, pid: process.pid };
const port = build ? 0 : Number(new URL(readFileSync(dir + '/url', 'utf8').split('\\n')[0]).port);
const serve = () => Bun.serve({ port, hostname: '127.0.0.1', fetch: async q => {
  if (new URL(q.url).pathname.endsWith('/health')) return Response.json({ ...row, busy: answering > 0 });
  answering++; if (build) writeFileSync(dir + '/asked', '');
  await Bun.sleep(Number(answerMs)); setTimeout(() => { answering--; if (yielded && !answering) process.exit(0); }, 50);
  return new Response([{ admitted: { backend: 'agy', ref: 'agy:x', waitedMs: 0 } }, { event: { type: 'text', delta: build || 'new' } }, { done: {} }].map(f => JSON.stringify(f)).join('\\n'), { headers: { 'content-type': 'application/x-ndjson' } }); } });
let main = build ? serve() : null;
const side = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: q => {
  const u = new URL(q.url), what = u.pathname.split('/').at(-1), nonce = u.searchParams.get('prove');
  if (what === 'health') return Response.json({ ...row, gen, mainListening: main !== null, busy: answering > 0, proof: generationProof(key, nonce, process.pid, gen) });
  if (q.headers.get('authorization') !== 'Bearer ' + key) return Response.json({ ok: false }, { status: 401 });
  if (what === 'yield') { main.stop(false); main = null; yielded = true; }
  if (what === 'take') main = serve();
  return Response.json({ ok: true, ...(what === 'take' ? { url: 'http://127.0.0.1:' + main.port, start: row } : {}) }); } });
if (build) { writeCurrentGen(dir, 1); writeFileSync(dir + '/url', ['http://127.0.0.1:' + main.port, process.pid, JSON.stringify(row)].join('\\n')); }
writePeerInfo(dir, { ...row, gen, handoverUrl: 'http://127.0.0.1:' + side.port, mainListening: main !== null, running: 0, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '' });`);
  // launchd: refuses the first start with error 5.
  writeFileSync(join(bin, 'launchctl'), `#!/bin/bash
cd '${home}'; echo "$1 $2" >> calls
case $1 in
print) printf 'environment = {\\n ELANOUS_STATE_DIR => ${state}\\n}\\n' ;;
bootstrap) [[ -e refused ]] || { touch refused; echo 'Input/output error' >&2; exit 5; }
  '${process.execPath}' relay.ts '${dir}' '' 0 > new.log 2>&1 & echo $! >> pids ;;
esac
`, { mode: 0o755 });
  // The real command line of \`eln\`, on a machine that says it is a Mac.
  writeFileSync(join(home, 'eln.ts'), `Object.defineProperty(process, 'platform', { value: 'darwin' });
const { Command } = await import(${JSON.stringify(join(src, 'node_modules/commander'))}), { registerBrainRelayCommands } = await import(${JSON.stringify(join(src, 'src/llm/brain-relay/cli.js'))});
const eln = new Command(); registerBrainRelayCommands(eln.command('brain')); await eln.parseAsync(process.argv);`);
  writeFileSync(join(own, 'elanous'), `#!/bin/bash\nexec '${process.execPath}' '${join(home, 'eln.ts')}' "$@"\n`, { mode: 0o755 });
  mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true });
  writeFileSync(join(home, 'Library/LaunchAgents/com.elanous.brain-relay.g1.plist'), renderRelayAgentPlist(relayAgentSpec({ home, stateDir: state, execPath: 'x', cliPath: 'x', gen: 1 })));
  const env = { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_BRAIN_RELAY_TOKEN: randomUUID(), PATH: `${bin}:${process.env.PATH}` };
  const old = Bun.spawn([process.execPath, join(home, 'relay.ts'), dir, 'previous', String(answerMs)], { env });
  const text = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
  const until = async (what: () => boolean) => {
    for (const end = Date.now() + 30_000; !what(); await Bun.sleep(50))
      if (Date.now() > end) throw new Error(`waited 30 s for ${what} · ${text(join(home, 'calls'))} · ${text(join(dir, 'resident.jsonl'))} · ${text(join(home, 'new.log'))}`);
  };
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
    // The new relay answers while the old one is still giving the answer it had begun.
    await until(() => text(join(dir, 'current-gen')).trim() === '2');
    expect(await ask()).toBe('new');
    expect(answeredAt).toBe(0);
    expect(await running).toBe('previous');
    expect(Date.now() - began).toBeGreaterThanOrEqual(answerMs / 2);
    expect(await old.exited).toBe(0);   // it left by itself, after that answer
    const calls = text(join(home, 'calls')).trim().split('\n').map(l => l.split(' ')[0]);
    expect(calls).not.toContain('bootout');   // the guardian looked in the middle of the swap and took nothing away
    expect(calls.filter(c => c === 'bootstrap')).toHaveLength(2);
    expect(text(join(dir, 'resident.jsonl'))).not.toContain('install-failed');
  } finally {
    old.kill(); for (const pid of text(join(home, 'pids')).split('\n').filter(Boolean)) try { process.kill(Number(pid)); } catch { /* already gone */ }
    rmSync(home, { recursive: true, force: true });
  }
}, 90_000);
