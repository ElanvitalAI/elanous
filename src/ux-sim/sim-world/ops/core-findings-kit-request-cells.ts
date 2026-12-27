import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { pendingOwnMail } from '../../../loop-agent/own-inbox.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { listChecklist, setItem } from '../../../release-loop/checklist.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-KIT-REQUEST-CELLS',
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
      setItem(version, 'LAND-REPAIR-49101', { status: 'green' }, 'OP');
      setItem(version, 'LAND-REPAIR-49102', { status: 'done' }, 'OP');
      const replay = await request('Repair #49101 #49102');
      if (replay.rows.find(row => row.id === 'LAND-REPAIR-49101')?.status !== 'yellow' ||
          replay.rows.find(row => row.id === 'LAND-REPAIR-49102')?.status !== 'yellow')
        return simWorldFailure('Open PRs with green and done cells must reopen to yellow');
      // Retried requests must survive both expiry paths and a process/store restart.
      let clock = new Date();
      const retryTick = (mailStore: MsgStore) => withTickBudget(budget('mail', { mail: 120 }), () => liveOwnInboxPass('dsp', {
        stateRoot: root, now: clock, fallback: { address: 'DSP', l0: 'OP' }, l0: 'OP',
        openStore: () => ({ store: mailStore, close() {} }),
        voice: async () => { voices++; return { reply: 'Received', refs: [], folded: false, model: 'sim' }; },
      }));
      const dbPath = join(root, 'msg', 'messages.db');
      const expire = async (number: number, mode: 'snapshot' | 'board') => {
        if (mode === 'snapshot') rmSync(path);
        const board = mode === 'board' ? new Database(join(root, 'release', 'features.sqlite')) : null;
        board?.exec("CREATE TRIGGER sim_write_failure BEFORE INSERT ON features BEGIN SELECT RAISE(ABORT, 'simulated board write failure'); END");
        const { id } = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true, body: `Repair #${number}` }, { dedupe: false });
        await retryTick(store);
        const retries = store.db.query('SELECT COUNT(*) AS n FROM msg_inbox_durable_retries WHERE message_id = ?').get(id) as { n: number };
        if (retries.n !== 1) throw new Error(`${mode}: retry was not durably recorded`);
        clock = new Date(clock.getTime() + 7 * 3_600_000);
        // Saturate the bounded newest page so the old retry must be selected separately.
        if (mode === 'snapshot') store.db.transaction(() => {
          const insert = store.db.query("INSERT INTO msg_messages(sender, recipient, body, kind, created_at) VALUES ('DSP', 'DSP', 'sim filler', 'info', ?)");
          for (let i = 0; i < 513; i++) insert.run(new Date().toISOString());
        })();
        // Keep a fresh snapshot for the board failure: the board write, not a stale read, must fail again.
        if (mode === 'board') writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: clock.getTime(), slug: null, prs }));
        const reopened = new MsgStore(dbPath);
        try {
          await retryTick(reopened);
          const reply = () => reopened.db.query('SELECT body FROM msg_messages WHERE reply_to = ?').all(id) as { body: string }[];
          const held = pendingOwnMail(reopened, 'DSP', clock.getTime()).some(m => m.id === id);
          if (!held || reply().length !== 0 || voices !== 0) throw new Error(`${mode}: expired request was closed or voiced`);
          if (mode === 'snapshot') writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: clock.getTime(), slug: null, prs }));
          board?.exec('DROP TRIGGER sim_write_failure');
          await retryTick(reopened);
          await retryTick(reopened);
          const rows = listChecklist(version).items.filter(x => x.id === `LAND-REPAIR-${number}`);
          if (pendingOwnMail(reopened, 'DSP', clock.getTime()).some(m => m.id === id) || rows.length !== 1 || rows[0]?.source !== `msg:${id}` ||
              JSON.stringify(reply().map(r => r.body)) !== '["registered 1 · cleared 0 · existing 0 · skipped 0"]' || voices !== 0)
            throw new Error(`${mode}: original request did not recover exactly once`);
        } finally { reopened.close(); board?.close(); }
      };
      try {
        await expire(49104, 'snapshot');
        clock = new Date();
        prs.push({ number: 49105, title: 'Open repair', state: 'OPEN', headRefOid: String(49105).padEnd(40, 'a'), files: [] });
        writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: clock.getTime(), slug: null, prs }));
        await expire(49105, 'board');
      } catch (error) { return simWorldFailure(`Durable retry across expiry: ${String(error)}`); }
      // Fault only the policy file read in a child process; never mutate the shared checkout.
      const modules = resolve(import.meta.dir, '../../..');
      const policyRoot = join(root, 'policy-failure');
      const child = spawnSync(process.execPath, ['-e', `
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        const originalRead = fs.readFileSync;
        let broken = true, failures = 0;
        fs.readFileSync = function(path, ...args) {
          if (broken && String(path).endsWith('/graphs/policies/request-cells.yaml')) {
            failures++; throw Object.assign(new Error('policy unavailable'), { code: 'EACCES' });
          }
          return originalRead.call(fs, path, ...args);
        };
        syncBuiltinESMExports();
        const { setElanousConfigDir } = await import(${JSON.stringify(join(modules, 'elanous-config-dir.ts'))});
        const { MsgStore } = await import(${JSON.stringify(join(modules, 'msg/msg-store.ts'))});
        const { liveOwnInboxPass } = await import(${JSON.stringify(join(modules, 'loop-agent/own-inbox-pass.ts'))});
        const { pendingOwnMail } = await import(${JSON.stringify(join(modules, 'loop-agent/own-inbox.ts'))});
        const { setBoard } = await import(${JSON.stringify(join(modules, 'release-loop/current-board.ts'))});
        const { listChecklist } = await import(${JSON.stringify(join(modules, 'release-loop/checklist.ts'))});
        const { snapshotPath } = await import(${JSON.stringify(join(modules, 'kit/gh-governor/open-pr-snapshot.ts'))});
        const { budget, withTickBudget } = await import(${JSON.stringify(join(modules, 'kit/tick-clock/index.ts'))});
        const root = ${JSON.stringify(policyRoot)};
        setElanousConfigDir(root);
        setBoard({ to: '0.4.23', by: 'OP', cause: 'SimKit' });
        const path = snapshotPath(root, { slug: null });
        fs.mkdirSync(${JSON.stringify(policyRoot)} + '/msg', { recursive: true });
        fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        fs.writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: Date.now(), slug: null, prs: [
          { number: 49104, title: 'Open repair', state: 'OPEN', headRefOid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', files: [] }
        ] }));
        const store = new MsgStore(root + '/msg/messages.db');
        const { id } = store.post({ from: 'OP', to: 'DSP', kind: 'request', intent: 'request', needsAck: true, body: 'Repair #49104' }, { dedupe: false });
        let voices = 0;
        const tick = () => withTickBudget(budget('mail', { mail: 120 }), () => liveOwnInboxPass('dsp', {
          stateRoot: root, now: new Date(), fallback: { address: 'DSP', l0: 'OP' }, l0: 'OP',
          openStore: () => ({ store, close() {} }),
          voice: async () => { voices++; return { reply: 'Received', refs: [], folded: false, model: 'sim' }; },
        }));
        const replies = () => store.db.query("SELECT body FROM msg_messages WHERE sender = 'DSP' AND reply_to = ?").all(id);
        await tick(); await tick();
        const held = { failures, voices, replies: replies().length, pending: pendingOwnMail(store, 'DSP', Date.now()).some(m => m.id === id), cells: listChecklist('0.4.23').items.length };
        broken = false;
        await tick();
        const recovered = { voices, replies: replies().map(r => r.body), pending: pendingOwnMail(store, 'DSP', Date.now()).some(m => m.id === id), cells: listChecklist('0.4.23').items.map(r => r.id) };
        store.close();
        console.log(JSON.stringify({ held, recovered }));
      `], { encoding: 'utf8' });
      if (child.status !== 0) return simWorldFailure('Policy failure fixture failed', child.stderr || String(child.error));
      let observed: { held: { failures: number; voices: number; replies: number; pending: boolean; cells: number }; recovered: { voices: number; replies: string[]; pending: boolean; cells: string[] } };
      try { observed = JSON.parse(child.stdout.trim().split('\n').at(-1)!); }
      catch { return simWorldFailure('Policy failure fixture returned invalid output', child.stdout); }
      ctx.recorder.event('policy-failure', observed);
      if (observed.held.failures < 2 || observed.held.voices !== 0 || observed.held.replies !== 0 || !observed.held.pending || observed.held.cells !== 0)
        return simWorldFailure('Unreadable policy must hold the original PR request without reply, voice or work');
      if (observed.recovered.voices !== 0 || observed.recovered.pending || JSON.stringify(observed.recovered.cells) !== '["LAND-REPAIR-49104"]' ||
          JSON.stringify(observed.recovered.replies) !== '["registered 1 · cleared 0 · existing 0 · skipped 0"]')
        return simWorldFailure('Restored policy must process the original pending request exactly once');
      return { ok: true };
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
