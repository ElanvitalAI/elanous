// COMPILED-START-WITH-CONFIG-DIR: the shipped selector (compiledCli) and the shipped policy over an install root on disk. Nothing of ours is played:
// only the compiled file is a few bytes instead of a program, and the «start» of a command is the argv the shipped hop would hand on.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { COMPILED, COMPILED_READY, commandStart, compiledCli } from '../../../version/directory-lease.js';
import { compiledCliPolicy } from '../../../version/compiled-cli-build.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const PLATFORM = `${process.platform}-${process.arch}`, BUN = '1.5.0';
type File = 'both' | 'old' | 'none';

function install(ctx: SimWorldScenarioContext, file: File) {
  const version = join(ctx.universeRoot, file, 'versions', 'now'), bin = join(version, 'node_modules/elanous/bin');
  mkdirSync(bin, { recursive: true });
  const roots = compiledCliPolicy(undefined, join(ctx.universeRoot, 'no-ledger')).roots;
  if (file !== 'none') {
    mkdirSync(join(version, 'compiled/bin'), { recursive: true });
    writeFileSync(join(version, COMPILED), 'program');
    // an old file: written by the Bun of an earlier install
    writeFileSync(join(version, COMPILED_READY), JSON.stringify({ bun: file === 'old' ? '1.4.2' : BUN, platform: PLATFORM, roots, bytes: 7, scripts: ['src/a.ts'] }));
  }
  const started = (...argv: string[]) => {
    const all = ['bun', join(bin, 'elanous.mjs'), ...argv];
    const compiled = compiledCli({ packageBin: bin, argv: all, execArgv: [], env: {}, bun: BUN, platform: PLATFORM, channel: false });
    // what the shipped hop hands on (directory-lease.ts enterCompiledCli): every word after the entry, unchanged
    return { as: compiled ? 'compiled' as const : 'source' as const, handedOn: all.slice(2), file: compiled };
  };
  return { version, started, roots };
}
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((w, i) => w === b[i]);
const fail = (reason: string, got: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(got) });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'COMPILED-START-FILE-THERE-OLD-NONE', title: 'A reading command of the land train starts compiled when the file is there and of this Bun, and from source with an old file or none',
    async run(ctx: SimWorldScenarioContext) {
      const facts = ['land', 'train', 'intake-facts', '63901', '63902'];
      const got = { both: install(ctx, 'both').started(...facts).as, old: install(ctx, 'old').started(...facts).as, none: install(ctx, 'none').started(...facts).as };
      if (got.both !== 'compiled' || got.old !== 'source' || got.none !== 'source') return fail('expected compiled, source, source for file there, old file, no file', got);
      // what lands and what serves stay in the source, as the policy says
      const r = install(ctx, 'both');
      const stay = { serve: r.started('land', 'train', 'serve').as, run: r.started('land', 'train', 'run', '63901').as, steward: r.started('land', 'steward', 'tick', '--json').as, mainStatus: r.started('land', 'train', 'main-status').as };
      if (Object.values(stay).some(as => as !== 'source')) return fail('expected every acting or serving land command from source', stay);
      return { ok: true as const };
    } },
  { id: 'COMPILED-START-CONFIG-DIR-BEFORE-THE-NAME', title: 'A command with --config-dir before its name starts compiled, and the flag reaches it unchanged for each of two state folders',
    async run(ctx: SimWorldScenarioContext) {
      const r = install(ctx, 'both'), a = join(ctx.universeRoot, 'state-a'), b = join(ctx.universeRoot, 'state-b');
      for (const dir of [a, b]) {
        for (const flag of [['--config-dir', dir], [`--config-dir=${dir}`]]) {
          const argv = [...flag, 'hq', 'heartbeat'], s = r.started(...argv);
          if (s.as !== 'compiled') return fail('expected a compiled start with the flag before the name', { argv, s });
          if (!same(s.handedOn, argv)) return fail('expected the words handed on unchanged', { argv, handedOn: s.handedOn });
          // the folder the started command reads is the one in its own argv: the hop adds, drops and reorders nothing
          const at = s.handedOn.indexOf('--config-dir'), folder = at >= 0 ? s.handedOn[at + 1] : s.handedOn[0]!.split('=')[1];
          if (folder !== dir) return fail('expected the same state folder to reach the command', { dir, folder });
        }
      }
      const edges = {
        // a flag that is not --config-dir keeps the source, as before
        otherFlag: r.started('--provider', 'x', 'hq', 'heartbeat').as, flagWithoutValue: r.started('--config-dir').as,
        // a command outside the list stays in the source also behind the flag
        acting: r.started('--config-dir', a, 'land', 'win-receipt', 'run', '--once').as,
        // a node script is found by its place: behind a flag it is an ordinary command from source
        script: r.started('--config-dir', a, 'node-script', 'src/a.ts').as, scriptAlone: r.started('node-script', 'src/a.ts').as,
        twice: r.started('--config-dir', a, '--config-dir', b, 'hq', 'heartbeat').as,
      };
      const want = { otherFlag: 'source', flagWithoutValue: 'source', acting: 'source', script: 'source', scriptAlone: 'compiled', twice: 'compiled' };
      if (JSON.stringify(edges) !== JSON.stringify(want)) return fail('edges differ', { edges, want });
      if (commandStart(['bun', 'elanous.mjs', 'loop', 'view']) !== 2) return fail('expected a plain command to begin at its usual place', {});
      return { ok: true as const };
    } },
  { id: 'COMPILED-START-POLICY-HAS-A-PROBE', title: 'The shipped policy names the new reading command and probes it before any machine uses the file',
    async run() {
      const policy = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/compiled-cli.yaml'), 'utf8')) as { roots: string[]; probes: string[][] };
      const root = policy.roots.includes('land train intake-facts'), probe = policy.probes.some(p => p.slice(0, 3).join(' ') === 'land train intake-facts');
      const acting = ['land train serve', 'land train run', 'land steward tick', 'land triage run', 'land win-receipt run', 'land'].filter(r => policy.roots.includes(r));
      return root && probe && acting.length === 0 ? { ok: true as const } : fail('expected the root with its probe and no acting land command', { root, probe, acting });
    } },
];
