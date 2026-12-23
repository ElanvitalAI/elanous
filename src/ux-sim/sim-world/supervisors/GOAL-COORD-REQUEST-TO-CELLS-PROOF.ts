import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { simWorldScenarios as landed } from '../ops/coord-request-to-cells.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COORD-REQUEST-TO-CELLS-PROOF',
  title: 'A coordinator request registers distinct unowned repair cells',
  async run(ctx) {
    const result = await landed[0]!.run(ctx);
    if (!result.ok) return result;
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = join(ctx.universeRoot, 'partial-request');
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      setElanousConfigDir(root);
      setBoard({ to: '0.4.23', by: 'OP', cause: 'SimKit' });
      const path = snapshotPath(root, { slug: null });
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: Date.now(), slug: null, prs: [
        { number: 49101, title: 'Open repair', state: 'OPEN', headRefOid: '49101'.padEnd(40, 'a'), files: [] },
      ] }));
      const { id } = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true,
        body: 'Repair #49101 #49199' }, { dedupe: false });
      let voices = 0;
      await withTickBudget(budget('mail', { mail: 120 }), () => liveOwnInboxPass('dsp', {
        stateRoot: root, now: new Date(), fallback: { address: 'DSP', l0: 'OP' }, l0: 'OP',
        openStore: () => ({ store, close() {} }),
        voice: async () => { voices++; return { reply: 'Received', refs: [], folded: false, model: 'sim' }; },
      }));
      const replies = store.db.query("SELECT body FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?").all(id) as { body: string }[];
      const cells = listChecklist('0.4.23').items.map(row => row.id).sort();
      ctx.recorder.event('partial-request', { cells, replies, voices });
      if (JSON.stringify(cells) !== JSON.stringify(['LAND-REPAIR-49101']) || replies.length !== 1 ||
          replies[0]!.body !== 'registered 1 · cleared 0 · existing 0 · skipped 1' || voices !== 0) {
        return { ok: false, reason: 'Expected a pinned partial registration receipt', diff: JSON.stringify({ cells, replies, voices }) };
      }
      return { ok: true };
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
