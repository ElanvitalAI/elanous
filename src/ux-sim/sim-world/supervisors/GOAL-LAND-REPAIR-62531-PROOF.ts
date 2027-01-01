import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keepAttachments } from '../../../boot/attachment-keep.js';
import { defaultAttachmentBaseDir, resolveAttachmentPath, saveAttachmentBlob, tmpAttachmentDir } from '../../../boot/attachment-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-LAND-REPAIR-62531-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'New uploads survive in state and earlier uploads remain readable',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const before = process.env.ELANOUS_SESSION_ROOT;
    const sessions = join(ctx.universeRoot, 'state', 'sessions');
    process.env.ELANOUS_SESSION_ROOT = sessions;
    const legacyId = `att-old${Date.now().toString(36)}-1234`;
    const legacyDir = join(tmpAttachmentDir(), legacyId);
    try {
      const saved = await saveAttachmentBlob({ blob: new Blob(['new data']), filename: 'new.txt' });
      if (!saved.ok) return simWorldFailure('Upload failed', id);
      if (saved.entry.path !== join(ctx.universeRoot, 'state', 'attachments', saved.entry.id, 'new.txt')) return simWorldFailure('Upload did not go into state', id);
      if (readFileSync(saved.entry.path, 'utf8') !== 'new data') return simWorldFailure('New upload was not readable', id);
      mkdirSync(legacyDir, { recursive: true });
      const legacy = join(legacyDir, 'old.txt');
      writeFileSync(legacy, 'old data');
      if (resolveAttachmentPath(legacyId) !== legacy) return simWorldFailure('Legacy file was not found', id);
      keepAttachments(defaultAttachmentBaseDir(), 'chat:proof', `[attached] ${legacy}`);
      if (!existsSync(legacy)) return simWorldFailure('Legacy file was moved', id);
      rmSync(legacyDir, { recursive: true, force: true });
      const restored = resolveAttachmentPath(legacyId);
      if (!restored || readFileSync(restored, 'utf8') !== 'old data') return simWorldFailure('Kept legacy file was not readable', id);
      return { ok: true };
    } finally {
      rmSync(legacyDir, { recursive: true, force: true });
      if (before === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = before;
    }
  },
}];
