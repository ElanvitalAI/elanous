// OP-ELAN-VIEW-1 — Organ member chips preserve missing members and tolerate unreadable ledgers
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { probeOpElanViewMembers } from '../elan-organ/op-elan-view-members-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-ELAN-VIEW-PROOF',
    title: 'Organ member chips preserve missing members and tolerate unreadable ledgers',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, `op-elan-view-s${ctx.seed}-${ctx.engine}-`));
      try {
        const result = await probeOpElanViewMembers(root, ctx.recorder);
        if (result.unionStates.length === 0 || result.corruptStates.length === 0 || result.mergedLines.length === 0) {
          return {
            ok: false,
            reason: 'op-elan-view-empty-probe',
            diff: JSON.stringify(result),
          };
        }
        ctx.recorder.event('simkit.metric', {
          name: 'op_elan_view_members_verified',
          value: 1,
        });
        return { ok: true };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { ok: false, reason: 'op-elan-view-probe-failed', diff: msg };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
