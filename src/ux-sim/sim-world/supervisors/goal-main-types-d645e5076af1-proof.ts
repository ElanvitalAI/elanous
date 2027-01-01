// Type-check the actual affected test files, using the repository's real compiler settings.
import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { simWorldScenarios as fleetScenarios } from './GOAL-JUDGE-VIA-FLEET-BODY-PROOF.js';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/supervisors/GOAL-JUDGE-VIA-FLEET-BODY-PROOF.repair.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-JUDGE-VIA-FLEET-BODY-PROOF.sim.test.ts',
];
const check = `
import ts from 'typescript';
const files = ${JSON.stringify(files)};
const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
if (config.error) throw Error(ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
if (parsed.errors.length) throw Error(ts.formatDiagnostics(parsed.errors, {getCanonicalFileName: x => x, getCurrentDirectory: ts.sys.getCurrentDirectory, getNewLine: () => '\\n'}));
const program = ts.createProgram(files, parsed.options);
let count = 0;
for (const file of files) {
  const source = program.getSourceFile(file);
  if (!source) throw Error('Missing source: ' + file);
  for (const diagnostic of program.getSemanticDiagnostics(source).filter(d => d.code === 2740)) {
    count++;
    console.error(file + ': TS2740 ' + ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
  }
}
if (count) process.exit(1);
console.log('TS2740: 0 in both affected files');
`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-D645E5076AF1-PROOF',
  title: 'Affected recorder fixtures satisfy the real TypeScript contract',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['-e', check], { cwd: repo, encoding: 'utf8', timeout: 100000, env: { ...process.env, TMPDIR: ctx.universeRoot } });
    if (result.error || result.status !== 0 || result.stdout.trim() !== 'TS2740: 0 in both affected files') {
      return simWorldFailure(`TypeScript check failed: ${result.error?.message ?? (result.stderr.trim() || `exit ${result.status}`)}`);
    }
    ctx.recorder.event('recorder.typecheck', { files: 2, ts2740: 0 });

    // Exercise the original scene's real admission and desk path in this run's isolated universe.
    // Its room and launch boundaries are synthetic; the ledger and desk implementations are real.
    const fleet = fleetScenarios[0];
    if (!fleet) return simWorldFailure('Fleet scenario is missing');
    const root = join(ctx.universeRoot, 'fleet');
    mkdirSync(root, { recursive: true });
    const events: Readonly<Record<string, unknown>>[] = [];
    const outcome = await fleet.run({ ...ctx, scenarioId: fleet.id, universeRoot: root,
      recorder: { ...ctx.recorder, event(kind, data) {
        if (kind === 'judge.fleet.admission' && data) events.push(data);
        ctx.recorder.event(kind, data);
      } },
    });
    if (!outcome.ok) return simWorldFailure(`Fleet path failed: ${outcome.diff}`);
    if (events.length !== 1 || events[0]?.registered !== 'sim-judge-worker'
      || JSON.stringify(events[0]?.rejected) !== '["sim-unknown","sim-hq"]'
      || typeof events[0]?.cap !== 'number' || events[0].cap <= 0) {
      return simWorldFailure(`Unexpected fleet admission event: ${JSON.stringify(events)}`);
    }

    const blocked = join(ctx.universeRoot, 'not-a-directory');
    writeFileSync(blocked, 'occupied');
    const failure = await fleet.run({ ...ctx, scenarioId: fleet.id, universeRoot: blocked });
    if (failure.ok || !/ENOTDIR|EEXIST/.test(failure.diff)) {
      return simWorldFailure(`Inaccessible universe did not fail correctly: ${JSON.stringify(failure)}`);
    }
    return { ok: true };
  },
}];
