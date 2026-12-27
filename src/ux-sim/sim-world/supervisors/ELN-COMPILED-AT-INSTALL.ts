// The shipped builder and the shipped switch over an install root on disk. Only the compiler and the two answers of a probe are stand-ins.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { COMPILED, COMPILED_READY, compiledCli, NOT_STARTED, putCompiledAside, scriptLeftOut } from '../../../version/directory-lease.js';
import { compileAheadCli, installDevBuild } from '../../../cli/self-update.js';
import { buildCompiledCli, buildInstalled, compiledCliPolicy, type CompiledCliPorts } from '../../../version/compiled-cli-build.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Case = 'NEXT-IS-BUILT' | 'AS-INSTALLED' | 'READY' | 'DIFFERENT' | 'TYPE-ERROR' | 'NEXT-INSTALL' | 'LITTLE-MEMORY' | 'BUSY-THEN-FREE' | 'ALWAYS-BUSY' | 'NO-ANSWER'
  | 'AHEAD' | 'AHEAD-BUSY' | 'AHEAD-LATE' | 'AHEAD-LITTLE-MEMORY';
const PLATFORM = `${process.platform}-${process.arch}`;

function play(ctx: SimWorldScenarioContext, which: Case) {
  const root = join(ctx.universeRoot, 'install'), versions = join(root, 'versions');
  for (const v of ['old', 'new', 'newer']) mkdirSync(join(versions, v, 'node_modules/elanous/bin'), { recursive: true });
  mkdirSync(join(versions, 'old/compiled/bin'), { recursive: true });
  const point = (v: string) => { try { unlinkSync(join(root, 'current')); } catch { /* first */ } symlinkSync(join(versions, v), join(root, 'current')); };
  // the version before this install was compiled too
  for (const f of [COMPILED, COMPILED_READY]) writeFileSync(join(versions, 'old', f), '{}');
  // COMPILED-BEFORE-SWITCH: the new version is on disk and the old one still serves
  const ahead = which.startsWith('AHEAD');
  point(ahead ? 'old' : 'new');
  const shipped = compiledCliPolicy(undefined, join(ctx.universeRoot, 'no-ledger'));
  const policy = which === 'AHEAD-LATE' ? { ...shipped, beforeSwitchMin: 0 } : shipped;
  let probes = 0, minutes = 0, loadAtBuild = -1, unchecked = false;
  const load = () => which === 'ALWAYS-BUSY' || which === 'AHEAD-BUSY' || (which === 'BUSY-THEN-FREE' && minutes < 7) ? policy.maxLoadPerCore + 1 : 1;
  const ports: CompiledCliPorts = { policy, bun: 'bun', bunVersion: '1.5.0', freeGb: () => which.endsWith('LITTLE-MEMORY') ? policy.minFreeGb - 1 : 64, load, place: 0.5, sleep: ms => { minutes += ms / 60_000; }, sources: () => ['src/a.ts'],
    run: (_file, args) => {
      if (args[0] === 'compile') {
        loadAtBuild = load();
        const config = JSON.parse(readFileSync(args.find(a => a.startsWith('--tsconfig-override='))!.split('=')[1]!, 'utf8')) as { extends?: string; compilerOptions: { noCheck: boolean } };
        // the compiler stops on a config it cannot follow, and an installed copy has no tsconfig.json to follow (e4b4935458ec, 12-23: no machine compiled)
        if (config.extends && !existsSync(config.extends)) return { status: 1, stdout: '', stderr: `error: TS5083: Cannot read file '${config.extends}'.` };
        unchecked = config.compilerOptions.noCheck;
        if (which === 'TYPE-ERROR') return { status: 1, stdout: '', stderr: "error: TS2322: Type 'string' is not assignable to type 'number'.\n    at /x/src/a.ts:1:7" };
        writeFileSync(args[args.indexOf('--outfile') + 1]!, 'program');
        if (which === 'NEXT-INSTALL' || which === 'NEXT-IS-BUILT') point('newer');
        return { status: 0, stdout: '', stderr: '' };
      }
      probes++;
      if (which === 'NO-ANSWER') return { status: null, stdout: '', stderr: '' };
      const compiled = args[0]!.startsWith('--aot-program-file=');
      return which === 'DIFFERENT' && compiled && args.includes('job') ? { status: 1, stdout: '', stderr: 'error: Cannot load src/kit/gate-desk/cli.ts' } : { status: 0, stdout: 'same', stderr: '' };
    } };
  const built = ahead ? buildCompiledCli(root, ports, 'new') : (which === 'NEXT-IS-BUILT' ? buildInstalled : buildCompiledCli)(root, ports);
  const oldServes = existsSync(join(versions, 'old', COMPILED_READY));
  // the switch, and the build that every install starts after it
  const again = () => { point('new'); const from = [probes, minutes]; const later = buildCompiledCli(root, ports); return { later, asked: probes - from[0]!, waited: minutes - from[1]! }; };
  const bin = join(versions, 'new', 'node_modules/elanous/bin');
  const call = (o: { argv?: string[]; env?: Record<string, string | undefined>; bun?: string; execArgv?: string[]; channel?: boolean } = {}) =>
    compiledCli({ packageBin: bin, argv: ['bun', join(bin, 'elanous.mjs'), ...(o.argv ?? ['loop', 'view'])], execArgv: o.execArgv ?? [], env: o.env ?? {}, bun: o.bun ?? '1.5.0', platform: PLATFORM, channel: o.channel ?? false }) !== null;
  return { root, versions, bin, built, probes, minutes, loadAtBuild, unchecked, policy, call, again, oldServes, old: existsSync(join(versions, 'old', COMPILED)), record: JSON.parse(readFileSync(join(root, 'compiled-cli.json'), 'utf8')) as { outcome: string; why: string } };
}

const CASES: Record<Case, { title: string; check: (r: ReturnType<typeof play>) => Record<string, boolean> }> = {
  READY: { title: 'A compiled version that answers like its source is used, and only where that is safe', check: r => {
    const used = { ready: r.built.outcome === 'ready', typesNotAsked: r.unchecked, compiled: r.call(), oldFileGone: !r.old,
      testRunStaysInSource: !r.call({ env: { NODE_ENV: 'test' } }), otherBun: !r.call({ bun: '1.4.2' }), landingStaysInSource: !r.call({ argv: ['land', 'train', 'serve'] }),
      boardRead: r.call({ argv: ['release', 'checklist', 'list', '--json'] }), boardWriteStaysInSource: !r.call({ argv: ['release', 'checklist', 'assign', 'CELL-1'] }), groupAloneStaysInSource: !r.call({ argv: ['release'] }),
      messageChannel: !r.call({ channel: true }), switchedOff: !r.call({ env: { ELANOUS_COMPILED_CLI: '0' } }), bunFlags: !r.call({ execArgv: ['--smol'] }) };
    const file = join(r.versions, 'new', COMPILED), whole = readFileSync(file);
    // COMPILED-ONE-SCRIPT-NOT-ALL: a script the file does not hold runs from source, by name, and every other command stays compiled
    const script = (name: string): string[] => ['node-script', name, 'round'];
    const oneScript = { heldScript: r.call({ argv: script('src/a.ts') }), otherScriptFromSource: !r.call({ argv: script('src/b.ts') }), othersStayCompiled: r.call(),
      named: scriptLeftOut(r.bin, ['bun', 'elanous.mjs', ...script('src/b.ts')]) === 'src/b.ts', heldNotNamed: scriptLeftOut(r.bin, ['bun', 'elanous.mjs', ...script('src/a.ts')]) === null };
    writeFileSync(file, 'pro');
    const cutShort = !r.call();
    writeFileSync(file, whole);
    // an ordinary error leaves the file in place, a module it cannot load puts it aside for the next command
    const ordinary = !putCompiledAside(r.bin, new Error('no such seat'), true) && r.call();
    const aside = putCompiledAside(r.bin, Object.assign(new Error('Cannot load'), { code: 'ERR_MODULE_NOT_FOUND' }), true) && !r.call();
    // so does a node script that was read there and did not start
    const ready = join(r.versions, 'new', COMPILED_READY);
    renameSync(`${ready}.aside`, ready);
    const silent = r.call() && putCompiledAside(r.bin, Object.assign(new Error('did not start'), { code: NOT_STARTED }), true) && !r.call();
    return { ...used, ...oneScript, cutShort, ordinary, aside, silent };
  } },
  DIFFERENT: { title: 'One command that answers differently keeps the whole version on its source', check: r => ({ source: r.built.outcome === 'source' && !r.call(), named: r.record.why.includes('job status --json') }) },
  'TYPE-ERROR': { title: 'A build that stops leaves the version on its source and says why', check: r => ({ source: r.built.outcome === 'source' && !r.call(), named: r.record.why.includes('TS2322'), notAsked: r.probes === 0 }) },
  'NEXT-INSTALL': { title: 'A version that is replaced during its build leaves no file', check: r => ({ source: r.built.outcome === 'source' && !r.call(), nothingLeft: !existsSync(join(r.versions, 'new', `${COMPILED}.next`)) }) },
  'NEXT-IS-BUILT': { title: 'A version installed during a build is compiled after it', check: r => ({ ready: r.built.outcome === 'ready' && r.built.version === 'newer',
    itsFile: existsSync(join(r.versions, 'newer', COMPILED_READY)), notTheOld: !existsSync(join(r.versions, 'new', COMPILED)) }) },
  'LITTLE-MEMORY': { title: 'A server without room for the build keeps the source', check: r => ({ source: r.built.outcome === 'source' && !r.call(), notAsked: r.probes === 0, named: r.record.why.includes('memory') }) },
  'BUSY-THEN-FREE': { title: 'A busy server builds once its load is down', check: r => ({ ready: r.built.outcome === 'ready' && r.call(), waited: r.minutes >= 7, calm: r.loadAtBuild === 1 }) },
  'ALWAYS-BUSY': { title: 'A server that stays busy keeps the source and gives up', check: r => ({ source: r.built.outcome === 'source' && !r.call(), notBuilt: r.loadAtBuild === -1, named: r.record.why.includes('load'),
    ends: r.minutes <= r.policy.waitMin + r.policy.spreadMin }) },
  'AS-INSTALLED': { title: 'An installed copy, which ships no tsconfig.json, compiles', check: r => ({ ready: r.built.outcome === 'ready' && r.call(),
    copyHasNone: !existsSync(join(r.versions, 'new/node_modules/elanous/tsconfig.json')),
    notShipped: !(JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')) as { files: string[] }).files.includes('tsconfig.json') }) },
  AHEAD: { title: 'A version is compiled before the switch, while the old one keeps its own file; the build after the switch finds it done', check: r => {
    const first = { ready: r.built.outcome === 'ready' && r.built.version === 'new' && r.call(), noWait: r.minutes === 0, oldServes: r.oldServes }, after = r.again();
    return { ...first, done: after.later.outcome === 'ready' && after.asked === 0 && after.waited === 0, stillThere: r.call(), oldFileGone: !existsSync(join(r.versions, 'old', COMPILED)) };
  } },
  'AHEAD-BUSY': { title: 'A busy machine compiles before the switch too: the source it would run instead costs more', check: r => ({ ready: r.built.outcome === 'ready' && r.call(), noWait: r.minutes === 0 }) },
  'AHEAD-LATE': { title: 'A build that is not ready when the time is up lets the switch go on from source, and the build after the switch does it', check: r => {
    const first = { source: r.built.outcome === 'source' && !r.call(), named: r.record.why.includes('the switch waits'), oldServes: r.oldServes }, after = r.again();
    return { ...first, builtLater: after.later.outcome === 'ready' && r.call() };
  } },
  'AHEAD-LITTLE-MEMORY': { title: 'Without room for the build the switch does not wait', check: r => ({ source: r.built.outcome === 'source' && !r.call(), noWait: r.minutes === 0, notAsked: r.probes === 0, oldServes: r.oldServes }) },
  'NO-ANSWER': { title: 'Two probes that both run out of time are not the same answer', check: r => ({ source: r.built.outcome === 'source' && !r.call() }) },
};

const fileScenarios: readonly SimWorldScenario[] = (Object.keys(CASES) as Case[]).map(which => ({ id: `ELN-COMPILED-${which}`, title: CASES[which].title,
  async run(ctx: SimWorldScenarioContext) {
    const got = CASES[which].check(play(ctx, which)), wrong = Object.keys(got).filter(k => !got[k]);
    return wrong.length ? { ok: false as const, reason: 'the compiled file is used wrongly', diff: wrong.join(', ') } : { ok: true as const };
  } }));

/** The shipped installer: which version was `current` while the new one was compiled, and where it stands after. */
function install(root: string, compileAhead: (root: string, versionName: string) => void) {
  const sha = 'b'.repeat(40), old = `0.4.1-${'a'.repeat(12)}`, next = `0.4.1-${sha.slice(0, 12)}`;
  const put = (v: string, receipt: string, commit: string) => { const bin = join(root, 'versions', v, 'node_modules/elanous/bin'); mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, 'elanous.mjs'), ''); writeFileSync(receipt, JSON.stringify({ versionDir: `versions/${v}`, commit })); };
  put(old, join(root, 'install.json'), 'a'.repeat(40));
  symlinkSync(`versions/${old}`, join(root, 'current'));
  const during: string[][] = [], now = () => basename(realpathSync(join(root, 'current')));
  installDevBuild(root, sha, { installRoot: root, noScreen: true, runInstaller: token => { put(next, join(root, `.stage-${token}.json`), sha); return { status: 0, stderr: '' }; },
    compileAhead: (at, v) => { during.push([v, now()]); compileAhead(at, v); } });
  return { during, after: now(), old, next };
}

// A real builder starts two generations, each recording its PID before waiting indefinitely.
async function timedInstall(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, 'timed'); mkdirSync(root, { recursive: true });
  const script = join(root, 'builder.cjs');
  writeFileSync(script, `const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const root = process.argv[2], generation = Number(process.argv[3]) || 0;
writeFileSync(join(root, 'pid-' + generation), String(process.pid));
if (generation < 2) spawn(process.execPath, [__filename, root, String(generation + 1)], { stdio: 'ignore' }).unref();
setInterval(() => {}, 1000);
`);
  const pids: number[] = [];
  const alive = (pid: number) => {
    try {
      // An orphan already killed but awaiting its init's reap is not a running process.
      if (process.platform === 'linux' && /^\d+ \(.*\) Z /u.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))) return false;
      process.kill(pid, 0); return true;
    } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
  };
  try {
    const started = Date.now();
    const result = install(root, (at, version) => {
      const policyDir = join(at, 'versions', version, 'node_modules/elanous/graphs/policies');
      mkdirSync(policyDir, { recursive: true });
      writeFileSync(join(policyDir, 'compiled-cli.yaml'), readFileSync(join(import.meta.dir, '../../../../graphs/policies/compiled-cli.yaml')));
      compileAheadCli(at, version, { bun: process.execPath, builder: script, beforeSwitchMin: 2 / 60 });
    });
    const elapsed = Date.now() - started;
    for (let i = 0; i < 3; i++) {
      try { const pid = Number(readFileSync(join(root, `pid-${i}`), 'utf8')); if (Number.isSafeInteger(pid) && pid > 1) pids.push(pid); } catch { /* failed to start */ }
    }
    for (let i = 0; i < 20 && pids.some(alive); i++) await new Promise(resolve => setTimeout(resolve, 50));
    return { result, elapsed, pids, remaining: pids.filter(alive) };
  } finally {
    // Also clean up on a failing (or mutated) implementation, without touching another group.
    for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [...fileScenarios,
  ...(['ON-TIME', 'NO-CHILD-LEFT'] as const).map(which => ({
    id: `ELN-COMPILED-AHEAD-${which}`, title: which === 'ON-TIME' ? 'A stuck build lets the switch go on at its deadline' : 'A timed-out build leaves no child or grandchild running',
    async run(ctx: SimWorldScenarioContext) {
      const r = await timedInstall(ctx);
      const switched = r.result.after === r.result.next && JSON.stringify(r.result.during) === JSON.stringify([[r.result.next, r.result.old]]);
      const ok = which === 'ON-TIME' ? switched && r.pids.length === 3 && r.elapsed >= 1800 && r.elapsed < 5000 : switched && r.pids.length === 3 && r.remaining.length === 0;
      return ok ? { ok: true as const } : { ok: false as const, reason: 'timed build did not stop and switch as required', diff: JSON.stringify(r) };
    },
  })),
  { id: 'ELN-COMPILED-BEFORE-SWITCH', title: 'The installer compiles the new version while the old one is current, and switches whatever came of it',
    async run(ctx: SimWorldScenarioContext) {
      for (const [name, compile] of [['compiled', () => {}], ['failed', () => { throw new Error('the builder could not start'); }]] as const) {
        const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
        const r = install(root, compile);
        if (JSON.stringify(r.during) !== JSON.stringify([[r.next, r.old]]) || r.after !== r.next) return { ok: false as const, reason: `${name}: the switch did not wait, or did not happen`, diff: JSON.stringify(r) };
      }
      return { ok: true as const };
    } },
];
