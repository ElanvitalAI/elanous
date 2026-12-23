// The shipped builder and the shipped switch over an install root on disk. Only the compiler and the two answers of a probe are stand-ins.
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMPILED, COMPILED_READY, compiledCli, putCompiledAside } from '../../../version/directory-lease.js';
import { buildCompiledCli, buildInstalled, compiledCliPolicy, type CompiledCliPorts } from '../../../version/compiled-cli-build.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Case = 'NEXT-IS-BUILT' | 'AS-INSTALLED' | 'READY' | 'DIFFERENT' | 'TYPE-ERROR' | 'NEXT-INSTALL' | 'LITTLE-MEMORY' | 'BUSY-THEN-FREE' | 'ALWAYS-BUSY' | 'NO-ANSWER';
const PLATFORM = `${process.platform}-${process.arch}`;

function play(ctx: SimWorldScenarioContext, which: Case) {
  const root = join(ctx.universeRoot, 'install'), versions = join(root, 'versions');
  for (const v of ['old', 'new', 'newer']) mkdirSync(join(versions, v, 'node_modules/elanous/bin'), { recursive: true });
  mkdirSync(join(versions, 'old/compiled/bin'), { recursive: true });
  const point = (v: string) => { try { unlinkSync(join(root, 'current')); } catch { /* first */ } symlinkSync(join(versions, v), join(root, 'current')); };
  // the version before this install was compiled too
  for (const f of [COMPILED, COMPILED_READY]) writeFileSync(join(versions, 'old', f), '{}');
  point('new');
  const policy = compiledCliPolicy(undefined, join(ctx.universeRoot, 'no-ledger'));
  let probes = 0, minutes = 0, loadAtBuild = -1, unchecked = false;
  const load = () => which === 'ALWAYS-BUSY' || (which === 'BUSY-THEN-FREE' && minutes < 7) ? policy.maxLoadPerCore + 1 : 1;
  const ports: CompiledCliPorts = { policy, bun: 'bun', bunVersion: '1.5.0', freeGb: () => which === 'LITTLE-MEMORY' ? policy.minFreeGb - 1 : 64, load, place: 0.5, sleep: ms => { minutes += ms / 60_000; }, sources: () => ['src/a.ts'],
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
  const built = (which === 'NEXT-IS-BUILT' ? buildInstalled : buildCompiledCli)(root, ports);
  const bin = join(versions, 'new', 'node_modules/elanous/bin');
  const call = (o: { argv?: string[]; env?: Record<string, string | undefined>; bun?: string; execArgv?: string[] } = {}) =>
    compiledCli({ packageBin: bin, argv: ['bun', join(bin, 'elanous.mjs'), ...(o.argv ?? ['loop', 'view'])], execArgv: o.execArgv ?? [], env: o.env ?? {}, bun: o.bun ?? '1.5.0', platform: PLATFORM }) !== null;
  return { root, versions, bin, built, probes, minutes, loadAtBuild, unchecked, policy, call, old: existsSync(join(versions, 'old', COMPILED)), record: JSON.parse(readFileSync(join(root, 'compiled-cli.json'), 'utf8')) as { outcome: string; why: string } };
}

const CASES: Record<Case, { title: string; check: (r: ReturnType<typeof play>) => Record<string, boolean> }> = {
  READY: { title: 'A compiled version that answers like its source is used, and only where that is safe', check: r => {
    const used = { ready: r.built.outcome === 'ready', typesNotAsked: r.unchecked, compiled: r.call(), oldFileGone: !r.old,
      testRunStaysInSource: !r.call({ env: { NODE_ENV: 'test' } }), otherBun: !r.call({ bun: '1.4.2' }), landingStaysInSource: !r.call({ argv: ['land', 'train', 'serve'] }),
      boardRead: r.call({ argv: ['release', 'checklist', 'list', '--json'] }), boardWriteStaysInSource: !r.call({ argv: ['release', 'checklist', 'assign', 'CELL-1'] }), groupAloneStaysInSource: !r.call({ argv: ['release'] }),
      messageChannel: !r.call({ env: { NODE_CHANNEL_FD: '3' } }), switchedOff: !r.call({ env: { ELANOUS_COMPILED_CLI: '0' } }), bunFlags: !r.call({ execArgv: ['--smol'] }) };
    const file = join(r.versions, 'new', COMPILED), whole = readFileSync(file);
    writeFileSync(file, 'pro');
    const cutShort = !r.call();
    writeFileSync(file, whole);
    // an ordinary error leaves the file in place, a module it cannot load puts it aside for the next command
    const ordinary = !putCompiledAside(r.bin, new Error('no such seat'), true) && r.call();
    const aside = putCompiledAside(r.bin, Object.assign(new Error('Cannot load'), { code: 'ERR_MODULE_NOT_FOUND' }), true) && !r.call();
    return { ...used, cutShort, ordinary, aside };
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
  'NO-ANSWER': { title: 'Two probes that both run out of time are not the same answer', check: r => ({ source: r.built.outcome === 'source' && !r.call() }) },
};

export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(CASES) as Case[]).map(which => ({ id: `ELN-COMPILED-${which}`, title: CASES[which].title,
  async run(ctx: SimWorldScenarioContext) {
    const got = CASES[which].check(play(ctx, which)), wrong = Object.keys(got).filter(k => !got[k]);
    return wrong.length ? { ok: false as const, reason: 'the compiled file is used wrongly', diff: wrong.join(', ') } : { ok: true as const };
  } }));
