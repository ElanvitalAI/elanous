import { Database } from 'bun:sqlite';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { agentHome } from '../../../loop-agent/memory.js';
import * as board from '../../../release-loop/feature-store.js';
import { contractMail, contractPolicy } from '../../../kit/contract-intake/index.js';
import { admitBoardCells } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-ACT-DOORS', title: 'BRD verifies and reverses one contract per prescription',
  async run(ctx) {
    const root = ctx.universeRoot;
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const version = '9.9.9';
    const store = new MsgStore(join(root, 'msg.db'));
    setElanousConfigDir(root);
    try {
      const items = () => board.list(version).items;
      const admission = () => admitBoardCells(items(), new Set(), loadFleetConductorPolicy(), Date.now());
      const add = (id: string, title = 'Show pending count', paths?: string[]) => board.add(version, {
        id, title, ...(paths ? { dataPointer: { paths } } : {}), status: 'yellow', priority: 'P0', doneCriterion: 'Refresh shows the exact pending count', updatedAt: new Date().toISOString(), updatedBy: 'OP',
      });
      add('COUNT-A'); add('COUNT-B'); add('COUNT-C', 'Show status', ['src/auth/login.ts']);
      assert.equal(admission().contractless, 3);
      const request = { from: 'OP', to: 'BRD', kind: 'request', intent: 'request' as const };
      const refs = (id: string) => ['needs-contract', 'version:' + version, 'cell:' + id, 'edge:No count is known yet', 'event:A refresh reads the pending rows'];
      store.post({ ...request, refs: refs('COUNT-A'), body: 'Register contract' });
      let voice = 0;
      const now = new Date();
      const runInbox = () => liveOwnInboxPass('brd', { stateRoot: root, now, fallback: { address: 'BRD', l0: 'OP' }, answerOnly: true,
        openStore: () => ({ store, close() {} }), voice: async () => { voice++; throw Error('unexpected voice'); } });
      const tick = await runInbox();
      assert.deepEqual(admission().eligible.map(x => x.id), ['COUNT-A']);
      const p = contractPolicy('brd', 'BRD')!;
      const rows = () => readFileSync(join(agentHome(root, 'brd'), p.ledger), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.equal(tick?.answered, 1);
      assert.equal(voice, 0);
      assert.deepEqual(rows().map(r => r.kind), ['undo', 'act']);
      const first = rows()[0];
      assert.deepEqual(first.draft, items().find(x => x.id === 'COUNT-A')?.contract);
      ctx.recorder.event('contract', { answered: tick.answered, eligible: ['COUNT-A'], contractless: admission().contractless });
      // Only the board pointer names the protected path. A sender cannot clear it.
      store.post({ ...request, refs: [...refs('COUNT-C'), 'security4:none'], body: 'Register another contract' });
      assert.equal((await runInbox())?.answered, 1);
      assert.equal(rows().at(-1).why, 'security4');
      assert.equal(rows().at(-1).kind, 'needs-contract');
      assert.equal(rows().filter(r => r.kind === 'undo').length, 1);
      assert.equal(voice, 0);
      assert.deepEqual(admission().needsContract.sort(), ['COUNT-B', 'COUNT-C']);
      assert.equal(first.draft.core[0].security4, 'unknown');
      let msg = 10;
      const send = (tags: string[]) => contractMail('brd', 'BRD', root, now, { ...request, id: ++msg, refs: tags })!.reply;
      assert.match(send(refs('COUNT-A')), /not needs-contract/);
      assert.match(send(['needs-contract', 'cell:COUNT-B']), /missing board coordinate/);
      assert.match(send(refs('COUNT-C')), /security4/);
      assert.match(send([...refs('COUNT-B'), 'security4:data-loss']), /security4/);
      assert.equal(rows().at(-1).kind, 'needs-contract');
      assert.match(contractMail('brd', 'BRD', root, now, { ...request, id: ++msg, from: 'HAND-01', refs: refs('COUNT-B') })!.reply, /^refused/);
      assert.equal(rows().at(-1).kind, 'refused');

      // Corrupt the actual persisted projection before the machine probe. A rollback
      // must also discard the contract history event, leaving no transient admission.
      const db = new Database(join(root, 'release', 'features.sqlite'));
      try {
        db.exec("CREATE TRIGGER lose_contract AFTER UPDATE OF goal_contract ON assignments BEGIN UPDATE assignments SET goal_contract=NULL WHERE feature_id=NEW.feature_id AND version=NEW.version; END");
        assert.match(send(refs('COUNT-B')), /verify failed/);
        assert.equal(rows().at(-1).why, 'verify failed');
        assert.equal(board.list(version).history.some(e => e.id === 'COUNT-B' && e.field === 'contract'), false);
        assert.equal(admission().contractless, 2);
        db.exec('DROP TRIGGER lose_contract');
      } finally { db.close(); }
      board.set(version, 'COUNT-A', { evidence: 'later evidence', status: 'red' }, 'TC');
      const revert = ['contract-undo:' + first.receipt];
      assert.match(send([...revert, 'cell:COUNT-A', 'cell:COUNT-B']), /ambiguous undo/);
      assert.match(send(revert), /^reverted/);
      assert.equal(items().find(x => x.id === 'COUNT-A')?.status, 'red');
      assert.equal(items().find(x => x.id === 'COUNT-A')?.contract, undefined);
      board.set(version, 'COUNT-A', { status: 'yellow' }, 'TC');
      assert.equal(admission().contractless, 3);
      assert.equal(items().find(x => x.id === 'COUNT-A')?.evidence, 'later evidence');
      // Two independent Bun processes contend for the same SQLite writer lock.
      const race = async (id: number) => {
        const program = `
          import { setElanousConfigDir } from '${import.meta.resolve('../../../elanous-config-dir.js')}';
          import { contractMail } from '${import.meta.resolve('../../../kit/contract-intake/index.js')}';
          const [root, mail] = process.argv.slice(1);
          setElanousConfigDir(root);
          console.log(contractMail('brd', 'BRD', root, new Date(), JSON.parse(mail)).reply);
        `;
        const child = Bun.spawn([process.execPath, '-e', program, root, JSON.stringify({ ...request, id, refs: refs('COUNT-A') })],
          { stdout: 'pipe', stderr: 'pipe' });
        const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        assert.equal(code, 0, err);
        return out.trim();
      };
      const raceResults = await Promise.all([race(++msg), race(++msg)]);
      assert.equal(raceResults.filter(line => line.startsWith('act')).length, 1, raceResults.join(' | '));
      assert.equal(rows().filter(r => r.kind === 'act').length, 2);
      assert.equal(board.list(version).history.filter(e => e.field === 'contract' && e.to).length, 2);
      assert.match(send(revert), /stale undo/);
      const remaining = p.per_hour_max - rows().filter(r => r.kind === 'undo').length;
      for (let i = 0; i < remaining; i++) {
        const id = 'LIMIT-' + i;
        add(id);
        assert.match(send(refs(id)), /^act/);
      }
      assert.match(send(refs('COUNT-B')), /hourly cap/);
      assert.equal(rows().at(-1).why, 'hourly cap');
      assert.deepEqual(items().filter(x => !x.contract).map(x => x.id).sort(), ['COUNT-B', 'COUNT-C']);
      const later = new Date(Date.now() + 3_600_000);
      assert.match(contractMail('brd', 'BRD', root, later, { ...request, id: ++msg, refs: refs('COUNT-B') })!.reply, /^act/);
      ctx.recorder.event('supervision', { reasons: rows().filter(r => r.kind === 'needs-contract').map(r => r.why) });
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: 'BRD contract door', diff: String(e) };
    } finally {
      store.close();
      if (prev) setElanousConfigDir(prev, source); else resetElanousConfigDir();
    }
  },
}];
