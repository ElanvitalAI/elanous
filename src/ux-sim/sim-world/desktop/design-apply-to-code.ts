import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { applyPatch } from 'diff';
import { createDesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { join } from 'node:path';
import { applyToCode, handleApplyToCodeEvent, revertApply } from '../../../../apps/desktop/src/design/apply-to-code.js';
import type { SimWorldScenario } from '../types.js';

const original = '/* keep */\n.btn { background: red; color: white; }\n.btn-large { background: red; }\n';
const changed = '/* keep */\n.btn { background: blue; color: white; }\n.btn-large { background: red; }\n';
const ids = ['RULE', 'UNMATCHED', 'UNSAFE', 'EVENT'] as const;

const cssScenarios: SimWorldScenario[] = ids.map(kind => ({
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

export const simWorldScenarios: readonly SimWorldScenario[] = [...cssScenarios, {
  id: 'DESIGN-APPLY-TO-CODE-UI',
  title: 'Review the diff, approve one goal or reject with none',
  async run(ctx) {
    const results: string[] = [];
    for (const decision of ['approve', 'reject'] as const) {
      const project = join(ctx.universeRoot, `design-approval-${ctx.seed}-${decision}`);
      mkdirSync(join(project, 'docs', 'goals'), { recursive: true });
      writeFileSync(join(project, 'mapped.css'), original);
      writeFileSync(join(project, 'unmapped.css'), original);
      createDesignStore({ projectRoot: project }).saveBoard(createDesignBoard({
        id: 'main', projectId: 'project', title: 'Design', updatedAt: new Date().toISOString(),
        frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'web', width: 900, height: 700, layers: [
          { id: 'button', name: 'Button', kind: 'button', dataEl: 'chat.send', tokenRefs: {}, source: { file: 'mapped.css', selector: '.btn' } },
        ] }],
      }));
      const path = '/v1/design/boards/main/apply-to-code';
      const post = (body: unknown) => handleDesignBoards(new Request(`http://nexus${path}`, {
        method: 'POST', body: JSON.stringify(body),
      }), path, { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' }) });
      const input = { action: 'preview', dataEl: 'chat.send', properties: { background: 'blue' } };
      const unsafe = await post({ ...input, file: 'unmapped.css' });
      const response = await post(input);
      if (!unsafe || unsafe.status !== 400 || !response || response.status !== 200) {
        return { ok: false, diff: `${decision}: unexpected preview status ${unsafe?.status}/${response?.status}` };
      }
      const card = await response.json() as { id: string; file: string; diff: string };
      const goals = () => readdirSync(project, { recursive: true, encoding: 'utf8' }).filter(file => /(?:^|\/)GOAL-.*\.md$/.test(file));
      if (card.file !== 'mapped.css' || applyPatch(original, card.diff) !== changed || goals().length !== 0) {
        return { ok: false, diff: `${decision}: invalid preview or premature goal` };
      }
      const result = await post({ action: decision, id: card.id });
      const files = goals();
      const expected = decision === 'approve' ? 1 : 0;
      const replay = await post({ action: 'approve', id: card.id });
      if (!result || result.status !== (decision === 'approve' ? 201 : 200) || files.length !== expected || replay?.status !== 409 || goals().length !== expected || readFileSync(join(project, 'mapped.css'), 'utf8') !== original || readFileSync(join(project, 'unmapped.css'), 'utf8') !== original) {
        return { ok: false, diff: `${decision}: status=${result?.status}, goals=${files.length}, replay=${replay?.status}` };
      }
      if (decision === 'approve' && !readFileSync(join(project, files[0]), 'utf8').includes(card.diff)) {
        return { ok: false, diff: 'approved goal does not contain reviewed diff' };
      }
      results.push(`${decision}:${files.length}`);
    }
    ctx.recorder.event('design.apply.approval.observed', { results });
    return { ok: true };
  },
}];
