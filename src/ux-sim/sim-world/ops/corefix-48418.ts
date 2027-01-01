import { mkdirSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48418',
  title: 'Request survives an outage longer than the inbox window',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = ctx.universeRoot, version = '0.4.23';
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    const errors: string[] = [];
    try {
      setElanousConfigDir(root);
      setBoard({ to: version, by: 'OP', cause: 'SimKit' });
      const start = new Date();
      const { id } = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true, body: 'Repair #49101' }, { dedupe: false });
      let voices = 0;
      const tick = (now: Date) => withTickBudget(budget('mail', { mail: 120 }), () => liveOwnInboxPass('dsp', {
        stateRoot: root, now, fallback: { address: 'DSP', l0: 'OP' }, l0: 'OP',
        openStore: () => ({ store, close() {} }),
        voice: async () => { voices++; return { reply: 'Received', refs: [], folded: false, model: 'sim' }; },
      }));
      await tick(start);
      const replies = () => store.db.query("SELECT body FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?").all(id) as { body: string }[];
      if (replies().length !== 0) errors.push(`initial pending expected 0 replies, observed ${replies().length}`);
      const later = new Date(start.getTime() + 7 * 3_600_000);
      const path = snapshotPath(root, { slug: null });
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: later.getTime(), slug: null, prs: [{ number: 49101, title: 'Open repair', state: 'OPEN', headRefOid: 'a'.repeat(40), files: [] }] }));
      await tick(later);
      const rows = listChecklist(version).items.filter(row => row.id === 'LAND-REPAIR-49101');
      const receipt = replies();
      if (rows.length !== 1 || rows[0]?.owner || rows[0]?.writer) errors.push(`outage recovery expected 1 unowned repair, observed ${JSON.stringify(rows.map(r => [r.id, r.owner, r.writer]))}`);
      if (receipt.length !== 1 || receipt[0]?.body !== 'registered 1 · cleared 0 · existing 0 · skipped 0') errors.push(`outage receipt expected one registration, observed ${JSON.stringify(receipt)}`);
      if (voices !== 0) errors.push(`outage voice expected 0 calls, observed ${voices}`);
      addItem(version, { id: 'LAND-REPAIR-49102', title: 'Prior repair' });
      setItem(version, 'LAND-REPAIR-49102', { status: 'done' }, 'OP');
      writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: Date.now(), slug: null, prs: [{ number: 49102, title: 'Open repair', state: 'OPEN', headRefOid: 'b'.repeat(40), files: [] }] }));
      const done = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true, body: 'Repair #49102' }, { dedupe: false });
      await tick(new Date());
      const doneReplies = store.db.query("SELECT body FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?").all(done.id) as { body: string }[];
      if (doneReplies.length !== 1 || !doneReplies[0]?.body.includes('conflict')) errors.push(`completed repair expected one actionable conflict, observed ${JSON.stringify(doneReplies)}`);
      if (listChecklist(version).items.find(row => row.id === 'LAND-REPAIR-49102')?.status !== 'yellow') errors.push('completed open repair was not reopened');
      addItem(version, { id: 'LAND-REPAIR-49103', title: 'Held repair', owner: 'OP' });
      writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: Date.now(), slug: null, prs: [49103, 49104].map(number => ({ number, title: 'Open repair', state: 'OPEN', headRefOid: 'c'.repeat(40), files: [] })) }));
      const board = new Database(join(root, 'release', 'features.sqlite'));
      board.exec("CREATE TRIGGER simulate_add_failure BEFORE INSERT ON features WHEN NEW.id = 'LAND-REPAIR-49104' BEGIN SELECT RAISE(ABORT, 'simulated board failure'); END");
      const mixed = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true, body: 'Repair #49103 #49104' }, { dedupe: false });
      await tick(new Date());
      board.exec('DROP TRIGGER simulate_add_failure');
      board.close();
      await tick(new Date());
      const mixedReplies = store.db.query("SELECT body FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?").all(mixed.id) as { body: string }[];
      if (mixedReplies.length !== 1 || mixedReplies[0]?.body !== 'registered 1 · cleared 1 · existing 0 · skipped 0') errors.push(`mixed retry expected registered 1 and cleared 1, observed ${JSON.stringify(mixedReplies)}`);
      setItem(version, 'LAND-REPAIR-49102', { status: 'done' }, 'OP');
      writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: Date.now(), slug: null, prs: [49102, 49105].map(number => ({ number, title: 'Open repair', state: 'OPEN', headRefOid: 'd'.repeat(40), files: [] })) }));
      const conflictMixed = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true, body: 'Repair #49102 #49105' }, { dedupe: false });
      await tick(new Date());
      await tick(new Date());
      const conflictReplies = store.db.query("SELECT body FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?").all(conflictMixed.id) as { body: string }[];
      const newRows = listChecklist(version).items.filter(row => row.id === 'LAND-REPAIR-49105');
      if (newRows.length !== 1) errors.push(`mixed conflict expected one new repair, observed ${newRows.length}`);
      if (conflictReplies.length !== 1 || conflictReplies[0]?.body !== 'registered 1 · cleared 0 · existing 0 · skipped 0 · conflict: completed repair LAND-REPAIR-49102 has an open PR; request a new repair cell from the coordinator.') errors.push(`mixed conflict expected separate conflict and registration, observed ${JSON.stringify(conflictReplies)}`);
      return errors.length ? simWorldFailure(errors.join('\u2028')) : { ok: true };
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
