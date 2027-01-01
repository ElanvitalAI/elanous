import { approveReference, approvedReferences, referenceText, revokeReference } from '../../../design/approved-references.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRODUCT-PROMISE-3D2EBEAD-19465-1-REST-C1', title: 'Reference board identity is preserved',
  async run(ctx) {
    setTestStateRoot(ctx.universeRoot);
    try {
      const projectRoot = join(ctx.universeRoot, 'project');
      const store = createDesignStore({ projectRoot });
      const persistedScope = { spaceId: 'space-a', projectRoot };
      const approved = createDesignBoard({ id: 'persisted', projectId: 'project-a', title: 'Approved board', updatedAt: '2026-01-01', activeDevice: 'web' });
      store.saveBoard(approved);
      approveReference(persistedScope, 'persisted', 'poster', '2026-01-01');
      const persistedIds = approvedReferences(persistedScope, 'poster');
      const load = (id: string) => store.loadBoard(id);
      const present = referenceText(persistedIds, load);
      if (JSON.stringify(present.used) !== '[{"id":"persisted","title":"Approved board"}]' || present.missing.length !== 0 || !present.text.includes('Approved board')) return simWorldFailure('persisted approved board was not used');
      const wrong = createDesignBoard({ id: 'different', projectId: 'project-a', title: 'Wrong board', updatedAt: '2026-01-01', activeDevice: 'web' });
      writeFileSync(store.boardPath('persisted'), JSON.stringify(wrong));
      const corrupted = referenceText(persistedIds, load);
      if (corrupted.text !== '' || corrupted.used.length !== 0 || JSON.stringify(corrupted.missing) !== '["persisted"]') return simWorldFailure('mismatched persisted board passed as approved');
      const scope = { spaceId: 'space-a', projectRoot: '/project-a' };
      approveReference(scope, 'approved', 'poster', '2026-01-01');
      const ids = approvedReferences(scope, 'poster');
      const board = createDesignBoard({ id: 'different', projectId: 'project-a', title: 'Wrong board', updatedAt: '2026-01-01', activeDevice: 'web' });
      const result = referenceText(ids, () => board);
      if (result.text !== '' || JSON.stringify(result.missing) !== '["approved"]' || result.used.length !== 0) return simWorldFailure('mismatched board passed as approved');
      if (approvedReferences({ ...scope, spaceId: 'space-b' }, 'poster').length || approvedReferences(scope, 'other').length || approvedReferences({ ...scope, projectRoot: '/project-b' }, 'poster').length) return simWorldFailure('approval scope leaked');
      revokeReference(scope, 'approved', 'poster');
      if (approvedReferences(scope, 'poster').length) return simWorldFailure('revoked reference remained');
      ctx.recorder.event('reference-identity', { refused: true });
      return { ok: true };
    } finally { setTestStateRoot(null); }
  },
}];
