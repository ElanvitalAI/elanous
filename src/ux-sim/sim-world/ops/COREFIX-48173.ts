import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldScenarios as original } from './seat-autopilot-default-off.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const check = `import ts from 'typescript';
const c=ts.readConfigFile('tsconfig.json',ts.sys.readFile);
const p=ts.parseJsonConfigFileContent(c.config,ts.sys,'.');
const f='src/ux-sim/sim-world/ops/seat-autopilot-default-off.ts';
const program=ts.createProgram([f],{...p.options,noEmit:true,incremental:false});
const source=program.getSourceFile(f);
if (!source) { console.log('target file missing'); process.exit(1); }
const d=[...program.getSyntacticDiagnostics(source),...program.getSemanticDiagnostics(source)];
console.log(ts.formatDiagnostics(d,{getCanonicalFileName:x=>x,getCurrentDirectory:ts.sys.getCurrentDirectory,getNewLine:()=>String.fromCharCode(10)}));
process.exit(d.length ? 1 : 0);`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48173',
  title: 'Coordinator scene target typechecks and its real boot cases stay off',
  engines: ['legacy'],
  async run(ctx) {
    const failures: string[] = [];
    const result = spawnSync(process.execPath, ['-e', check], { encoding: 'utf8', timeout: 120_000 });
    if (result.status !== 0) failures.push(`C1 target type diagnostics expected 0, observed ${result.status === null ? String(result.error) : result.stdout.trim() || result.stderr.trim()}`);
    const events: Array<{ phase?: string; on?: boolean; by?: string; saved?: { on?: boolean; by?: string } }> = [];
    const root = join(ctx.universeRoot, 'coordinator-original');
    mkdirSync(root, { recursive: true });
    const recorder = Object.assign(Object.create(ctx.recorder) as typeof ctx.recorder, { event(name: string, data?: Readonly<Record<string, unknown>>) {
      if (name === 'coordinator.boot') events.push(data as typeof events[number]);
      ctx.recorder.event(name, data);
    } });
    const outcome = await original[0]!.run({ ...ctx, universeRoot: root, recorder });
    const fresh = events.find(e => e.phase === 'fresh');
    const legacy = events.find(e => e.phase === 'legacy');
    const restart = events.find(e => e.phase === 'restart');
    const matches = (e: typeof fresh, on: boolean, by: string) => e?.on === on && e.by === by && e.saved?.on === on && e.saved?.by === by;
    if (!matches(fresh, false, 'default-off') || !matches(restart, true, 'slash')) failures.push(`E1 fresh expected off/default-off and explicit restart on/slash, observed ${JSON.stringify({ fresh, restart })}`);
    if (!outcome.ok || !matches(legacy, false, 'default-off')) failures.push(`U1 original coordinator scenario expected legacy off/default-off and success, observed ${JSON.stringify({ outcome, legacy })}`);
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
