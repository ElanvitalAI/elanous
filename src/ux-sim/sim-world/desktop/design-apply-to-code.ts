import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyToCode, handleApplyToCodeEvent, revertApply } from '../../../../apps/desktop/src/design/apply-to-code.js';
import type { SimWorldScenario } from '../types.js';

const original = '/* keep */\n.btn { background: red; color: white; }\n.btn-large { background: red; }\n';
const changed = '/* keep */\n.btn { background: blue; color: white; }\n.btn-large { background: red; }\n';
const ids = ['RULE', 'UNMATCHED', 'UNSAFE', 'EVENT'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = ids.map(kind => ({
  id: `DESIGN-APPLY-TO-CODE-${kind}`,
  title: `Design CSS apply ${kind.toLowerCase()}`,
  async run(ctx) {
    const project = join(ctx.universeRoot, `design-apply-${kind}-${ctx.seed}`);
    const file = join(project, 'app', 'globals.css');
    mkdirSync(join(project, 'app'), { recursive: true });
    writeFileSync(file, original);
    const patches = [{ selector: kind === 'UNMATCHED' ? '.missing' : '.btn', properties: { background: kind === 'UNSAFE' ? 'URL(evil)' : 'blue' } }];
    const result = kind === 'EVENT'
      ? handleApplyToCodeEvent({ type: 'design.apply.code.requested', project, file, patches })
      : applyToCode({ project, file }, patches);
    const after = readFileSync(file, 'utf8');
    let ok: boolean;
    if (kind === 'RULE') {
      const restored = result.status === 'applied' && after === changed && !!result.id && revertApply(project, result.id).status === 'reverted' && readFileSync(file, 'utf8') === original;
      const again = applyToCode({ project, file }, patches);
      const later = changed + '/* user edit */\n';
      writeFileSync(file, later);
      const conflict = again.id ? revertApply(project, again.id) : undefined;
      const backup = again.id ? join(project, '.elanous', 'design', 'apply-backup', `${again.id}.css`) : '';
      const preserved = restored && again.status === 'applied' && conflict?.status === 'rejected' && conflict.reason.includes('conflict') && readFileSync(file, 'utf8') === later && !!backup && readFileSync(backup, 'utf8') === original;
      writeFileSync(file, '.btn { color: red; }');
      const additions = applyToCode({ project, file }, [
        { selector: '.btn', properties: { background: 'blue' } },
        { selector: '.btn', properties: { border: '1px solid black' } },
      ]);
      ok = preserved && additions.status === 'applied' && readFileSync(file, 'utf8') === '.btn { color: red;  background: blue; border: 1px solid black;}';
    } else if (kind === 'EVENT') {
      ok = result.status === 'applied' && !!result.id && after === changed;
    } else {
      ok = result.status === (kind === 'UNSAFE' ? 'rejected' : 'unmatched') && after === original && !existsSync(join(project, '.elanous', 'design', 'apply-backup'));
    }
    ctx.recorder.event('design.apply.code.observed', { kind, status: result.status, reason: result.reason, id: result.id ?? null });
    return ok ? { ok: true } : { ok: false, diff: `${kind}: ${JSON.stringify(result)}; css=${after}` };
  },
}));
