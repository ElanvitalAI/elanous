// Synthetic landing receipts exercise the real landing graph; they are not live pregate evidence.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { approvalTitle } from '../../../../apps/pwa/src/components/chat/approval-title.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as approvalScenes } from '../desktop/LAND-REPAIR-55944-SEEN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56765-PROOF',
  title: 'Approval repair keeps main safeguards and the land tick requires a green receipt for the current head',
  async run(ctx) {
    const original = approvalScenes.find(scene => scene.id === 'LAND-REPAIR-55944-SEEN');
    if (!original) return { ok: false, diff: 'Original approval scene missing' };
    const universeRoot = join(ctx.universeRoot, 'approval');
    mkdirSync(universeRoot, { recursive: true });
    const result = await original.run({ ...ctx, universeRoot });
    if (!result.ok) return result;

    const words = (value: string) => value;
    const raw = approvalTitle('functions.codex_approval_request', true, words);
    const known = approvalTitle('functions.PtyShellStart', true, words);
    const unnamed = approvalTitle(' \u200b', true, words);
    const server = approvalTitle('mcp__mailroom__send_letter', true, words);
    if (raw.label !== 'functions.codex_approval_request' || raw.unknown || raw.described ||
        known.label !== '터미널 시작' || !known.described || known.unknown ||
        !unnamed.unknown || unnamed.described ||
        server.server !== 'mailroom' || server.described || server.unknown) {
      return { ok: false, diff: JSON.stringify({ raw, known, unnamed, server }) };
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 56765, head: 'a'.repeat(40), receiptHead: 'b'.repeat(40),
        files: ['apps/pwa/src/components/chat/approval-title.ts', 'apps/pwa/src/components/tool-approval/use-tool-approval.test.ts'] });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'stale receipt accepted' };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(pr.number) !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: 'red receipt accepted' };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(pr.number) !== 'merge-conflict' || world.merges.size) return { ok: false, diff: 'conflict accepted' };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'old receipt accepted after repair' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(pr.number) !== 1 || world.violations.length) return { ok: false, diff: JSON.stringify(world.ledger()) };
      ctx.recorder.event('land.repair.56765', { merged: world.merges.get(pr.number), violations: world.violations });
      return { ok: true };
    } finally {
      world.dispose();
    }
  },
}];
