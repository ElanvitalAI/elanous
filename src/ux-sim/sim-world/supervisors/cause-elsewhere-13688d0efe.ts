// CAUSE-ELSEWHERE-13688D0EFE: verify the shipped adapter scenes and the governor's quota hold.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { ghGovernorScenarios, GH_GOV_DEVICE } from '../smart-merge/gh-governor-scenes.js';
import { ghQuotaScenarios } from '../smart-merge/gh-quota-scenes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-13688D0EFE',
  title: 'Governor adapter callers and quota hold',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const file = join(root, 'src/ux-sim/sim-world/smart-merge/gh-governor-scenes.ts');
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('TypeScript configuration unreadable', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('TypeScript configuration invalid', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '));
    const program = ts.createProgram([file], { ...parsed.options, noEmit: true });
    const source = program.getSourceFile(file);
    if (!source) return simWorldFailure('governor scene unreadable', file);
    const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    if (diagnostics.length !== 0) return simWorldFailure('governor scene type errors', diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; '));
    for (const [id, scenes] of [
      ['SM-GH-SECONDARY-COOLDOWN', ghGovernorScenarios],
      ['SM-GH-HEAD-MOVED-MID-REFRESH', ghGovernorScenarios],
      ['SM-GH-REST-QUOTA-ZERO', ghQuotaScenarios],
    ] as const) {
      const scene = scenes.find(s => s.id === id);
      if (!scene) return simWorldFailure('shipped scene missing', id);
      let count = 0;
      const device = { tmp: () => { const path = join(ctx.universeRoot, `${id}-${count++}`); mkdirSync(path, { recursive: true }); return path; }, disposeAll: () => {} };
      const outcome = await scene.run({ ...ctx, device: ((name: string) => { if (name !== GH_GOV_DEVICE) throw new Error(`unexpected device ${name}`); return device; }) as typeof ctx.device });
      if (!outcome.ok) return simWorldFailure(`${id} failed`, outcome.diff ?? outcome.reason);
    }
    ctx.recorder.event('governor-adapter-scenes', { typeErrors: 0, scenes: 'cooldown, moved-head, REST quota hold' });
    return { ok: true };
  },
}];
