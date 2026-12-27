import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { sixLinesReadiness } from '../../../release-loop/rehearsal-six-lines.js';
import { salvageDraftBody } from '../../../worker/capsule-salvage-push.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-C5D76EB3DE97-PROOF',
  title: 'Reported main type failures stay repaired',
  async run(ctx) {
    const files = ['src/release-loop/rehearsal-six-lines.test.ts', 'src/release-loop/rehearsal-six-lines.ts', 'src/worker/capsule-salvage-push.ts'].map(p => join(repo, p));
    const program = ts.createProgram(files, { noEmit: true, strict: true, skipLibCheck: true, noResolve: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [] });
    const errors = ts.getPreEmitDiagnostics(program).filter(d => d.code === 2339 && d.file && files.includes(d.file.fileName))
      .map(d => `${d.file?.fileName}:${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    const readiness = sixLinesReadiness(join(ctx.universeRoot, 'absent'), '0.4.26');
    const body = salvageDraftBody('sample', 'test', 'done', 'branch', { green: false, reason: 'no proof' });
    const noProof = salvageDraftBody('sample', 'test', 'done', 'branch');
    const checks = { typeErrors: errors.length, ready: readiness.ready, missing: readiness.table.missing.length,
      draftReason: body.includes('Draft reason: no proof'), noProof: noProof.includes('Draft reason: no pregate receipt yet') };
    ctx.recorder.event('main-types-check', { checks, errors });
    const ok = checks.typeErrors === 0 && checks.ready === false && checks.missing === 12 && checks.draftReason === true && checks.noProof === true;
    return ok ? { ok: true } : { ok: false, reason: 'reported type or runtime regression', diff: JSON.stringify({ checks, errors }) };
  },
}];
