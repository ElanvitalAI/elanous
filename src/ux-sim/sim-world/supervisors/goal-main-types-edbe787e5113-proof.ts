import { join, resolve } from 'node:path';
import ts from 'typescript';
import { projectStatus } from '../../../../apps/pwa/src/lib/desktop-home.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/desktop/desktop-experience-elanous.ts';

function typecheckTarget(): string[] {
  const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) return ['could not read tsconfig.json'];
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  if (parsed.errors.length > 0) return ['could not parse tsconfig.json'];
  const file = join(root, target);
  const program = ts.createProgram([file], { ...parsed.options, noEmit: true, incremental: false, composite: false });
  const source = program.getSourceFile(file);
  if (!source) return [`could not load ${target}`];
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map((diagnostic) =>
    `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`,
  );
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-EDBE787E5113-PROOF',
  title: 'Desktop project status type repair stays on the live turn path',
  async run(ctx) {
    const productSource = ctx.readProduct('apps/pwa/src/lib/desktop-home.ts');
    if (!productSource.includes('projectStatus(sessions: readonly { turn?:')) {
      return simWorldFailure('projectStatus does not expose the live turn-state type', 'projectStatus live turn-state type missing');
    }

    const idle = projectStatus([{ turn: null }]);
    const active = projectStatus([{ turn: 'running' }]);
    const waiting = projectStatus([{ turn: 'running' }, { turn: 'waiting-for-you' }]);
    ctx.recorder.step('desktop-project-status-live-turn');
    ctx.recorder.event('desktop-project.status', { idle, active, waiting });
    if (idle.word !== 'idle' || active.word !== 'working' || waiting.word !== 'Needs your answer') {
      return simWorldFailure('live project turn states did not produce the expected status words', 'project status live turn behavior incorrect');
    }

    const diagnostics = typecheckTarget();
    ctx.recorder.step('desktop-project-status-typecheck');
    ctx.recorder.event('desktop-project-status.typecheck', { target, diagnostics });
    if (diagnostics.length !== 0) {
      return simWorldFailure(`TypeScript diagnostics remain in ${target}: ${diagnostics[0]}`, 'desktop project status type error remains');
    }
    return { ok: true };
  },
}];
