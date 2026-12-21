import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COORD-REQUEST-TO-CELLS',
  title: 'Coordinator registers one unowned repair cell per requested PR',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = ctx.universeRoot;
    const version = '0.4.23';
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      setElanousConfigDir(root);
      setBoard({ to: version, by: 'OP', cause: 'SimKit' });
      const path = snapshotPath(root, { slug: null });
      mkdirSync(dirname(path), { recursive: true });
      const prs = [49101, 49102, 49103, 49104].map(number => ({
        number, title: 'Open repair', state: 'OPEN', headRefOid: String(number).padEnd(40, 'a'), files: [],
      }));
      writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: Date.now(), slug: null, prs }));
      let voices = 0;
      const request = async (body: string) => {
        const { id } = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true, body },
          { dedupe: false });
        await withTickBudget(budget('mail', { mail: 120 }), () => liveOwnInboxPass('dsp', {
          stateRoot: root, now: new Date(), fallback: { address: 'DSP', l0: 'OP' }, l0: 'OP',
          openStore: () => ({ store, close() {} }),
          voice: async () => { voices++; return { reply: 'Received', refs: [], folded: false, model: 'sim' }; },
        }));
        const replies = store.db.query("SELECT body FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?")
          .all(id) as { body: string }[];
        const rows = listChecklist(version).items;
        const cells = rows.map(row => [row.id, row.owner ?? null, row.writer ?? null]).sort();
        ctx.recorder.event('request', { id, cells, replies, voices });
        return { id, rows, cells, replies: replies.map(r => r.body) };
      };
      const first = await request('Repair #49103 #49101 #49102');
      const expected = [['LAND-REPAIR-49101', null, null], ['LAND-REPAIR-49102', null, null], ['LAND-REPAIR-49103', null, null]];
      if (JSON.stringify(first.cells) !== JSON.stringify(expected)) return simWorldFailure('Expected exactly three unowned repairs');
      if (first.replies.length !== 1 || first.replies[0] !== 'registered 3 · cleared 0 · existing 0 · skipped 0')
        return simWorldFailure('Expected one registration receipt');
      const repeat = await request('Repair #49102 #49101 #49102 #49103');
      if (JSON.stringify(repeat.cells) !== JSON.stringify(expected) || repeat.rows.some(row => row.source !== `msg:${first.id}`))
        return simWorldFailure('Repeat request changed the repairs or their original source');
      if (voices || repeat.replies.length !== 1 || repeat.replies[0] !== 'registered 0 · cleared 0 · existing 3 · skipped 0')
        return simWorldFailure('Expected one deterministic receipt for three distinct existing repairs');
      return { ok: true };
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
