import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { nodeFacts } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-06A63F7C28BA-PROOF',
  title: 'Optional desk job kind is checked before matching',
  async run(ctx) {
    const errors: string[] = [];
    // Check the shipped queue predicate with the actual optional kind, under strict null checks.
    // This focused compiler probe deliberately avoids a whole-repository type check.
    const file = resolve(import.meta.dir, '../../../res-graphs/spot-workers.ts');
    const source = readFileSync(file, 'utf8');
    const match = source.match(/if \(job\.status === 'queued'\) \{[^\n]+/);
    if (!match) return { ok: false, diff: 'queue predicate not found' };
    const probe = `declare const job: { status: string; kind?: string };\ndeclare const d: { policy: { demand: { deskCheckKinds: string[] } } };\nlet deskQueued = 0, deskChecksQueued = 0;\n${match[0]}\n`;
    const probeFile = join(ctx.universeRoot, 'predicate.ts');
    const options: ts.CompilerOptions = { strict: true, target: ts.ScriptTarget.ES2022, noEmit: true, skipLibCheck: true, types: [] };
    const host = ts.createCompilerHost(options);
    const originalGetSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => name === probeFile
      ? ts.createSourceFile(name, probe, languageVersion) : originalGetSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
    const program = ts.createProgram([probeFile], options, host);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    if (diagnostics.length !== 0) errors.push(`C1 predicate diagnostics: ${diagnostics.map(x => `TS${x.code} ${ts.flattenDiagnosticMessageText(x.messageText, ' ')}`).join('; ')}`);

    const w = spotWorld(ctx.universeRoot);
    try {
      const deps = w.deps();
      deps.policy.demand.deskCheckKinds = ['pregate-light'];
      deps.deskJobs = () => [
        { status: 'queued', updatedAt: '2026-12-15T01:00:00Z' },
        { status: 'queued', kind: 'pregate-light', updatedAt: '2026-12-15T01:00:00Z' },
        { status: 'queued', kind: 'other', updatedAt: '2026-12-15T01:00:00Z' },
      ];
      await nodeFacts(deps);
      const facts = JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8')) as { deskQueued?: number; deskChecksQueued?: number };
      if (facts.deskQueued !== 3) errors.push(`U1 all queued: expected 3, got ${facts.deskQueued}`);
      if (facts.deskChecksQueued !== 1) errors.push(`C1 queued checks: expected 1, got ${facts.deskChecksQueued}`);
    } finally { w.restoreEnv(); }
    return errors.length ? { ok: false, diff: errors.join(' | ') } : { ok: true };
  },
}];
