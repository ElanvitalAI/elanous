// The words are those of 12-23 (spot-workers/events.jsonl, 34 onboard-fail rows): what the step said, how often, and on what kind of machine.
// Every case goes through the real nodePrepare → graphs/guardian/machine-prepare.yaml → spot-ready@1. Only the guest and the cloud are pretended.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, nodePrepare, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { stringify } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { readyHandlers, type StopCode } from '../../../kit/spot-ready/index.js';
import { liveRealWork } from '../../../res-graphs/machine-prepare.js';
import { onboardHost } from '../../../res-graphs/onboard-door.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type At = 'detect' | 'source' | 'catchup' | 'register' | 'think' | 'commit' | 'store' | 'smoke';
interface Case { says: string; at: At; /** how often it is said · Infinity = for good */ times: number; taken?: boolean; hand?: boolean; ram?: number; laters?: number }
interface Seen { state: string | undefined; roles: string[]; exit: string; repaired: StopCode[]; ended: boolean; asked: Record<string, number>; laters: number; why?: string }

const GIT = "source_tree_fresh: fatal: could not read Username for 'https://github.com': No such device or address";
const LOCK = 'acquireLockSync: timed out at resource-ledger/events.jsonl.lock after 240 attempts', PENDING = 'readiness pending';
const TOOL = 'error: GET https://registry.npmjs.org/a-tool/-/a-tool-0.180.0.tgz - 404';
const SPOTGONE = 'Connection to 100.64.0.9 closed by remote host.';
/** [how many rows, where, what it said, the cloud had taken the machine] */
const DAY: readonly (readonly [number, At, string, boolean?])[] = [
  [4, 'source', GIT], [5, 'source', 'source_tree_fresh: unmanaged-or-worktree'], [2, 'register', LOCK], [1, 'register', 'spot fleet ledger lock held > 20 s'],
  [1, 'catchup', 'fatal: error in object: unshallow 02da079caf624e8ad778e1c882cb412a99f588f8'], [2, 'source', 'send-pack: unexpected disconnect while reading sideband packet'],
  [3, 'source', 'mkdir: cannot create directory ‘mirror’: File exists'], [2, 'catchup', TOOL], [3, 'catchup', 'bun add v1.4.2 (744846f84) | Resolving dependencies'],
  [5, 'register', PENDING], [2, 'source', SPOTGONE, true], [1, 'catchup', SPOTGONE, true], [3, 'detect', 'ssh: connect to host 100.64.0.9 port 22: Operation timed out', true],
];

async function prepare(dir: string, c: Case): Promise<Seen> {
  const asked: Record<string, number> = {};
  const w = spotWorld(dir, { lease: async () => ({ ok: true, detail: '' }) }), base = w.deps(), offer = base.policy.offers.find(o => o.market === 'spot')!, host = base.newHost!(offer);
  const says = (at: At): string | null => { asked[at] = (asked[at] ?? 0) + 1; if (at !== c.at || asked[at]! > c.times) return null; if (c.taken) w.cloud[host] = { state: 'terminated', reason: 'Server.SpotInstanceTermination' }; return c.says; };
  const bad = (why: string) => ({ status: 1, stdout: '', stderr: why }), step = { version: 'catchup', smoke: 'smoke' } as Record<string, At>;
  const d: SpotDeps = { ...base, policy: { ...base.policy, onboard: { ...base.policy.onboard, againS: 0 } },
    spotAsync: async (s, h, args) => { const why = step[s] ? says(step[s]!) : null; return why ? bad(why) : base.spot(s, h, args); },
    resAsync: async (s, h, tag) => {
      const why = s === 'detect' ? says('detect') : s === 'sanitize' ? says('source') : null;
      if (why) return bad(why);
      return s === 'detect' && c.ram ? { status: 0, stderr: '', stdout: JSON.stringify({ os: 'linux-ubuntu', cpus: 4, ramGiB: c.ram, container: 'none', wsl: false }) } : base.res(s, h, tag);
    },
    facts: { ...base.facts, register: (h, row) => { const why = says('register'); if (why) throw new Error(why); base.facts.register(h, row); } },
    tryWork: { think: async () => says('think'), commit: async () => says('commit'), store: async () => says('store') },
  };
  const at = d.now.toISOString();
  w.cloud[host] = { state: 'running' };
  if (c.hand) {
    const proofs = join(w.root, 'spot-workers', d.policy.onboard.hand!.proofDir);
    mkdirSync(proofs, { recursive: true });
    writeFileSync(join(proofs, `${offer.imageFamily.replace(/[^A-Za-z0-9._-]/g, '-')}.json`), JSON.stringify({ imageFamily: offer.imageFamily, host: 'earlier', batch: 'b', at, envelopes: [] }));
  }
  saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host, instanceId: `i-${host}`, publicIp: null, tailnetIp: '100.64.0.9', hourlyUsd: offer.maxHourlyUsd,
    state: 'onboarding', launchedAt: at, stateAt: at, ...(c.laters ? { prepareLaters: c.laters } : {}) }] });
  try { await nodePrepare(d, 5); } finally { w.restoreEnv(); }
  const row = w.fleet().workers[0], ready = w.events().filter(e => e.kind === 'spot-ready').at(-1) as { exit?: string; repaired?: { code: StopCode }[] } | undefined;
  return { state: row?.state, roles: [...row?.roles ?? []].sort(), exit: ready?.exit ?? 'none', repaired: (ready?.repaired ?? []).map(r => r.code),
    ended: w.calls.some(x => x.startsWith('terminate:')), asked, laters: row?.prepareLaters ?? 0, why: row?.why?.slice(0, 160) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-DIFFERENT-STILL-WORKS',
  title: 'A new machine that stops at one step is put right there, or keeps the work it can do',
  async run(ctx) {
    let n = 0;
    const go = (c: Case) => prepare(join(ctx.universeRoot, `m${n++}`), c), wrong: string[] = [];
    const want = (name: string, seen: Seen, ok: boolean) => { ctx.recorder.event('spot.ready', { name, ...seen }); if (!ok) wrong.push(`${name}: ${JSON.stringify(seen)}`); };

    // «lock held» is already waited for inside the step. The day again: every row was a machine thrown away. The step stops once, in those words, and is asked again.
    const day = { kept: 0, lost: 0 };
    for (const [times, at, says, taken] of DAY) {
      const seen = await go({ at, says, times: 1, taken });
      want(`day ${at} «${says.slice(0, 40)}»`, seen, taken ? seen.state !== 'ready' && seen.repaired.length === 0 : seen.state === 'ready' && seen.exit === 'limited' && (seen.repaired.length === 1 || says.includes('lock held')) && !seen.ended);
      day[seen.state === 'ready' ? 'kept' : 'lost'] += times;
    }
    want('the day in all', { state: `${day.kept} kept, ${day.lost} taken by the cloud` } as Seen, day.kept === 28 && day.lost === 6);

    // It stays broken: only the work that needs the step is lost.
    const whole = await go({ at: 'think', says: '', times: 0, hand: true });
    want('nothing is wrong', whole, whole.exit === 'ready' && whole.roles.join() === 'gate,hand,test' && whole.asked.think === 1 && whole.asked.commit === 1);
    const noTest = await go({ at: 'smoke', says: 'task failed on host: SPOT_TASK rc=1', times: Infinity, hand: true });
    want('no test passes', noTest, noTest.state === 'ready' && noTest.roles.join() === 'hand' && noTest.asked.smoke === 2);
    for (const at of ['think', 'commit'] as const) {
      const seen = await go({ at, says: 'no brain answered: closed', times: Infinity, hand: true });
      want(`no ${at}`, seen, seen.state === 'ready' && seen.roles.join() === 'gate,test' && seen.asked[at] === 2 && (at === 'commit' || seen.asked.commit === undefined));
    }
    const small = await go({ at: 'source', says: GIT, times: 1, ram: 16, hand: true });
    want('another size, one stop', small, small.state === 'ready' && small.roles.join() === 'hand,test');
    const nothing = await go({ at: 'store', says: 'No space left on device', times: Infinity, hand: true });
    want('nothing can be written', nothing, nothing.exit === 'lost' && nothing.ended && nothing.asked.store === 2);

    // Our own measurement is late: the machine stays and is asked again, but not for ever.
    for (const says of [PENDING, LOCK]) {
      const late = await go({ at: 'register', says, times: Infinity, hand: true });
      want(`late «${says.slice(0, 20)}»`, late, late.exit === 'later' && late.state === 'onboarding' && !late.ended && late.laters === 1);
    }
    const tooLate = await go({ at: 'register', says: PENDING, times: Infinity, hand: true, laters: 5 });
    want('late for good', tooLate, tooLate.exit === 'lost' && tooLate.ended);

    // The same unit twice in one graph, with other values: each call answers for its own machine.
    const graphs = join(ctx.universeRoot, 'graphs'), IN = ['host', 'kind', 'roles', 'laters'], EXITS = ['ready', 'limited', 'later', 'lost'], rows: string[] = [];
    mkdirSync(join(graphs, 'units'), { recursive: true });
    for (const at of [graphs, join(graphs, 'units')]) writeFileSync(join(at, 'recipes.yaml'), '{}\n');
    cpSync(join(import.meta.dir, '../../../../graphs/units/spot-ready.yaml'), join(graphs, 'units/spot-ready.yaml'));
    const both = 'twice', end = 'done';
    const call = (node_id: string) => ({ node_id, kind: 'subgraph', recipe: 'none', call: 'spot-ready@1', max_visits: 1, budget: { inner_steps: 40 }, contract: { inputs: IN, tools: 'machine', outputs: ['result', 'evidence'] },
      input: Object.fromEntries(IN.map(k => [k, `$input.${node_id}.${k}`])) });
    writeFileSync(join(graphs, 'twice.yaml'), stringify({ graph_id: both, version: 1, entry_node: 'one', terminal_nodes: ['done'], nodes: [call('one'), call('two'), { node_id: end, kind: 'gate', recipe: 'none', max_visits: 1 }],
      edges: [['one', 'two'], ['two', 'done']].map(([from, to]) => ({ from, on: 'outcome', map: Object.fromEntries(EXITS.map(x => [x, to])) })) }));
    const twice = await runGraph(join(graphs, 'twice.yaml'), { quiet: true, input: { one: { host: 'pod-1', kind: 'pod', roles: ['test'], laters: 0 }, two: { host: 'fixed-1', kind: 'fixed', roles: ['test', 'hand'], laters: 2 } },
      deps: { root: join(ctx.universeRoot, 'twice'), inProcessHandlers: readyHandlers({ now: () => 0, steps: { check: async ask => ask.kind === 'fixed' ? 'no test passes' : null }, record: r => { rows.push(`${r.host} ${r.exit} ${r.roles.join('+')}`); } }) } });
    if (twice.status !== 'done' || rows.join() !== 'pod-1 ready test,fixed-1 limited hand') wrong.push(`twice: ${twice.status} ${twice.reason ?? ''} ${rows.join()}`);
    // A fixed server that comes back goes through the same unit: one stop is put right, and what cannot be put right refuses it with its step.
    const act: Record<string, string> = { detect: '{"os":"linux","cpus":8,"ramGiB":32,"container":"none","wsl":false}' };
    const back = async (name: string, step: string, times: number, note: string | null = null) => {
      const calls: string[] = [], end = await onboardHost(join(ctx.universeRoot, name), 'back-1', { requester: 'OP', reason: 'it was repaired' }, { registryHealth: () => {}, registryRow: () => {}, store: async () => note,
        actuate: s => { calls.push(s); return s === step && calls.filter(c => c === s).length <= times ? { status: 1, stdout: '', stderr: 'ssh: connect timed out' } : { status: 0, stdout: act[s] ?? 'ok', stderr: '' }; } });
      ctx.recorder.event('spot.ready', { name, calls, ...end });
      return { outcome: end.outcome, step: end.outcome === 'incident' ? end.step : null, calls: calls.join() };
    };
    for (const [name, got, outcome, step, calls] of [
      ['one stop', await back('fixed-once', 'sanitize', 1), 'registered', null, 'detect,sanitize,sanitize,catchup,auth'],
      ['it stays broken', await back('fixed-broken', 'auth', Infinity), 'incident', 'auth', 'detect,sanitize,catchup,auth,auth'],
      ['nothing can be written', await back('fixed-full', '', 0, 'No space left on device'), 'incident', 'smoke', 'detect,sanitize,catchup,auth'],
    ] as const) if (got.outcome !== outcome || got.step !== step || got.calls !== calls) wrong.push(`fixed, ${name}: ${JSON.stringify(got)}`);
    // 12-24 12:25: a new spot's copy was bare and its HEAD named no branch, so its first commit failed and it lost the role that writes code.
    const home = join(ctx.universeRoot, 'bare-home'), bare = join(home, 'repo.git'), hq = join(ctx.universeRoot, 'hq.git');
    const git = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { encoding: 'utf8' }).stdout.trim();
    mkdirSync(home, { recursive: true }); git('init', '-q', '--bare', '-b', 'nobody', bare); git('--git-dir=' + bare, 'config', 'user.name', 't'); git('--git-dir=' + bare, 'config', 'user.email', 't@localhost');
    const first = async () => liveRealWork({ hqRepo: () => hq, repoDir: '$HOME/repo.git', brain: () => null, timeoutMs: 20_000,   // 출처: #53734
      ssh: async (_, script) => { const r = spawnSync('bash', ['-s'], { input: script, encoding: 'utf8', env: { ...process.env, HOME: home } }); return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 }; } }).commit('m');
    const none = await first();
    const base = git('--git-dir=' + bare, 'commit-tree', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', '-m', 'base') || git('--git-dir=' + bare, 'commit-tree', git('--git-dir=' + bare, 'mktree'), '-m', 'base');
    git('--git-dir=' + bare, 'update-ref', 'refs/remotes/origin/main', base); git('clone', '-q', '--mirror', bare, hq);
    const some = await first(); ctx.recorder.event('spot.first-commit', { none, some });
    if (!none?.includes('no commit came out') || some !== null) wrong.push(`a bare copy: ${none} / ${some}`);
    return wrong.length ? simWorldFailure(`judged wrongly: ${wrong.join(' | ')}`, wrong.join('\n')) : { ok: true };
  },
}];
