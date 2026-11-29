import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readStore, requirementStorePath, writeStore } from './requirement-loop.js';

test('committed re-ask survives process exit before state save and revision change', () => {
  const root = mkdtempSync(join(tmpdir(), 'req-crash-'));
  const state = join(root, 'state');
  const modules = {
    msg: resolve(import.meta.dir, '../msg/msg-store.ts'),
    turn: resolve(import.meta.dir, './turn-end.ts'),
  };
  const script = `
    const { MsgStore } = require(${JSON.stringify(modules.msg)});
    const { runRequirementTurnEnd } = require(${JSON.stringify(modules.turn)});
    const crash = process.argv[1] === 'crash';
    if (crash) {
      const post = MsgStore.prototype.postIdempotent;
      MsgStore.prototype.postIdempotent = function (...args) {
        post.apply(this, args);
        process.exit(73);
      };
    }
    const root = process.env.TEST_REQ_ROOT;
    const run = (minutes) => runRequirementTurnEnd({
      seat: 'OP', humanTurn: null, now: () => new Date(Date.parse('2026-11-25T10:00:00Z') + minutes * 60000),
      stateRoot: () => root, log: () => {}, isLive: () => true,
      startTurnIfIdle: () => ({ opened: true, turnId: 't' }),
      gather: async () => ({ seed: { delegated: [{ commitmentId: 'c-91', msgId: '91', text: 'finish the task', status: 'open', peer: 'ORCHESTRATOR' }] }, waitState: () => 'none' }),
      coordinatorOf: () => 'OP',
    });
    (async () => { if (crash) await run(0); await run(crash ? 1 : 2); })().catch(e => { console.error(e); process.exit(75); });
  `;
  const spawn = (mode: string) => Bun.spawnSync([process.execPath, '-e', script, mode], {
    env: { ...process.env, ELANOUS_STATE_DIR: state, TEST_REQ_ROOT: root }, stdout: 'pipe', stderr: 'pipe',
  });
  try {
    const child = spawn('crash');
    expect({ rc: child.exitCode, stderr: child.stderr.toString() }).toEqual({ rc: 73, stderr: '' });
    const path = requirementStorePath(root, 'OP');
    const snapshot = readStore(path);
    const req = snapshot.requirements[0]!;
    expect(req.blockRoute?.pendingReask?.requestId).toBeTruthy();
    expect(req.blockRoute?.reaskAt).toBeUndefined();
    req.revision += 1;
    writeStore(path, snapshot);
    const retry = spawn('retry');
    expect({ rc: retry.exitCode, stderr: retry.stderr.toString() }).toEqual({ rc: 0, stderr: '' });
    const db = new Database(join(state, 'msg', 'messages.db'), { readonly: true });
    const rows = db.query('SELECT count(*) AS n FROM msg_messages').get() as { n: number };
    db.close();
    expect(rows.n).toBe(1);
    const delivered = readStore(path).requirements[0]!;
    expect(delivered.blockRoute?.pendingReask).toBeUndefined();
    expect(delivered.blockRoute?.reaskMsgId).toBeTruthy();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
