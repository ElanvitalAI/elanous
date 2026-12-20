import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { add } from '../../../release-loop/feature-store.js';
import { listChecklist, setWriterIf } from '../../../release-loop/checklist.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const version = '9.9.9';

async function scene(root: string, mode: 'core' | 'holds' | 'off') {
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root);
  setBoard({ to: version, by: 'OP', cause: 'SimKit' });
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    const now = new Date();
    const path = snapshotPath(root, { slug: null });
    mkdirSync(dirname(path), { recursive: true });
    const prs = [48201, 48202, 48203, 48204, 48205].map(number => ({
      number, title: 'Repair fixture', headRefOid: String(number).padEnd(40, 'a'), files: [],
      state: number === 48203 ? 'MERGED' : number === 48205 ? 'CLOSED' : 'OPEN',
    }));
    writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: now.getTime(), slug: null, prs }));
    const tsv = join(root, 'order.tsv');
    writeFileSync(tsv, 'rank\tpr\n1\t#48204\n');
    if (mode === 'holds') {
      for (const n of [48201, 48202, 48204]) {
        add(version, { id: 'LAND-REPAIR-' + n, title: 'Existing repair', status: 'yellow', priority: 'P1',
          owner: n === 48204 ? 'HAND' : 'OP', updatedAt: now.toISOString(), updatedBy: 'OP' });
        if (n === 48202) setWriterIf(version, 'LAND-REPAIR-48202', {
          expectedOwner: 'OP', expectedWriter: null, to: 'HAND', actor: 'OP', reason: 'Active repair',
        });
      }
    }
    const order = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true,
      body: mode === 'holds' ? 'Repair #48201 #48202 #48204 #48205 #48201' : `Repair #48201 #48202 #48203 and ${tsv}`,
    }, { dedupe: false }).id;
    let voice = 0;
    const tick = () => withTickBudget(budget('mail', { mail: 120 }), () => liveOwnInboxPass('dsp', {
      stateRoot: root, now: new Date(), fallback: { address: 'DSP', l0: 'OP' }, l0: 'OP',
      openStore: () => ({ store, close() {} }), ...(mode === 'off' ? { requestCells: false as const } : {}),
      voice: async () => { voice++; return { reply: 'Received', refs: [], folded: false, model: 'sim-voice' }; },
    }));
    const observe = () => {
      const rows = listChecklist(version).items;
      const replies = store.db.query("SELECT body FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?")
        .all(order) as { body: string }[];
      return { cells: rows.map(r => [r.id, r.owner ?? null]).sort(), replies: replies.map(r => r.body), voice };
    };
    await tick();
    const first = observe();
    await tick();
    return { first, replay: observe() };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF', title: 'Route coordinator PR requests to the current board once',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    try {
      for (const mode of ['core', 'holds', 'off'] as const) {
        const { first, replay } = await scene(join(ctx.universeRoot, mode), mode);
        ctx.recorder.event(mode, { first, replay });
        if (JSON.stringify(first) !== JSON.stringify(replay)) return simWorldFailure('Replay changed the board or replied again');
        if (mode === 'off') {
          if (first.cells.length || first.voice !== 1) return simWorldFailure('Mutation must register zero cells and call the voice');
          continue;
        }
        const expected = [['LAND-REPAIR-48201', null], ['LAND-REPAIR-48202', mode === 'holds' ? 'OP' : null],
          ['LAND-REPAIR-48204', mode === 'holds' ? 'HAND' : null]];
        if (JSON.stringify(first.cells) !== JSON.stringify(expected)) return simWorldFailure('Wrong repair cells or owners');
        const reply = mode === 'core' ? 'registered 3 · cleared 0 · existing 0 · skipped 1'
          : 'registered 0 · cleared 1 · existing 2 · skipped 1';
        if (first.voice || first.replies.length !== 1 || first.replies[0] !== reply) return simWorldFailure('Expected one deterministic reply');
      }
      return { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
