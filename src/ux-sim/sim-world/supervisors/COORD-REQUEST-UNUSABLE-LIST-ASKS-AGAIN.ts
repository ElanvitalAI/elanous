import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { defaultMsgStorePath, MsgStore } from '../../../msg/msg-store.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

const id = 'COORD-REQUEST-UNUSABLE-LIST-ASKS-AGAIN';
const shard = join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', 'supervisors', id + '.yaml');
export const fixture = parse(readFileSync(shard, 'utf8')).fixture as {
  seed: number; version: string; order: string; open: number; listed: number; merged: number; head: string; snapshotVersion: number;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'DSP turns a corrected coordinator order into ownerless repair cells once',
  async run({ universeRoot: root, recorder }) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const { version, open, listed, merged, head, snapshotVersion } = fixture;
    const store = new MsgStore(defaultMsgStorePath(root));
    try {
      setElanousConfigDir(root);
      setBoard({ to: version, by: 'OP', cause: 'SimKit' });
      const file = snapshotPath(root, { slug: null });
      mkdirSync(dirname(file), { recursive: true });
      const prs = [open, listed, merged].map(number => ({
        number, title: 'Repair fixture', state: number === merged ? 'MERGED' : 'OPEN', headRefOid: head, files: [],
      }));
      writeFileSync(file, JSON.stringify({ v: snapshotVersion, fetchedAt: Date.now(), slug: null, prs }));
      const path = join(root, fixture.order);
      const post = (body: string) => store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true, body }).id;
      let voice = false;
      const tick = () => liveOwnInboxPass('dsp', {
        stateRoot: root, now: new Date(), fallback: { address: 'DSP', l0: 'OP' },
        openStore: () => ({ store, close() {} }),
        voice: async () => { voice = true; return { reply: 'Received', refs: [], folded: false }; },
      });
      const observe = (mail: number) => ({
        cells: listChecklist(version).items.map(row => [row.id, row.owner ?? null]).sort(),
        replies: store.listReplies(mail).map(m => [m.from, m.body]), voice,
      });
      writeFileSync(path, 'pr\nunknown\n');
      const invalid = post(path);
      await tick();
      const rejected = observe(invalid);
      recorder.event('invalid-order', rejected);
      if (voice || rejected.cells.length || rejected.replies.length !== 1 ||
          rejected.replies[0]?.[1] !== 'No changes. Resend a TSV with at least one valid PR number in the pr column.') {
        return simWorldFailure('Unusable order must request correction without board changes');
      }
      writeFileSync(path, `pr\n#${open}\n${listed}\n`);
      const order = post(`Repair #${open} #${merged} and ${path}`);
      for (const phase of ['corrected-order', 'replay']) {
        await tick();
        const result = observe(order);
        recorder.event(phase, result);
        const expected = [[`LAND-REPAIR-${open}`, null], [`LAND-REPAIR-${listed}`, null]];
        if (JSON.stringify(result.cells) !== JSON.stringify(expected)) return simWorldFailure(phase + ': wrong repair cells or owners');
        if (voice || JSON.stringify(result.replies) !== JSON.stringify([['DSP', 'registered 2 · cleared 0 · existing 0 · skipped 1']])) {
          return simWorldFailure(phase + ': expected one deterministic DSP receipt');
        }
      }
      return { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
      store.close();
    }
  },
}];
