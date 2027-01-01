// GOAL-LAND-REPAIR-58720-PROOF — PR #58720 merges origin/main, runs python3 sqlite3 handback install/fail-closed checks, and lands on a same-head green receipt.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { returnInstallScript } from '../../../hq/transfer.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 58720;
const CHANGED_FILES = ['src/hq/transfer.ts', 'src/hq/transfer.test.ts'];

function runSql(db: string, query: string): string {
  const script = [
    'import sqlite3, sys',
    'path, query = sys.argv[1:]',
    'with sqlite3.connect(path) as connection:',
    "    if query.lstrip().lower().startswith('select'):",
    "        print(connection.execute(query).fetchone()[0] or '')",
    '    else:',
    '        connection.executescript(query)',
  ].join('\n');
  const res = spawnSync('python3', ['-c', script, db, query], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58720-PROOF',
  title: 'PR #58720 merges origin/main cleanly, passes python3 sqlite3 handback install, and lands on a same-head green receipt',
  async run(ctx) {
    // Use a main ancestor as the stale receipt: PR branch commits disappear on squash landing.
    const base = Bun.spawnSync(['git', 'merge-base', 'origin/main', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(base.exitCode, 0, base.stderr.toString());
    const old = Bun.spawnSync(['git', 'rev-parse', '--verify', `${base.stdout.toString().trim()}^`], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(old.exitCode, 0, old.stderr.toString());
    const OLD_HEAD = old.stdout.toString().trim();
    // C1: verify the stale head is an ancestor and the merge-tree is clean.
    const ancestor = Bun.spawnSync(['git', 'merge-base', '--is-ancestor', OLD_HEAD, 'HEAD'], { stderr: 'pipe' });
    assert.equal(ancestor.exitCode, 0, ancestor.stderr.toString());
    const gitHead = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(gitHead.exitCode, 0, gitHead.stderr.toString());
    const head = gitHead.stdout.toString().trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    const merge = Bun.spawnSync(['git', 'merge-tree', '--write-tree', 'HEAD', 'origin/main'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(merge.exitCode, 0, `${merge.stdout.toString()}\n${merge.stderr.toString()}`);

    // C1: verify python3 sqlite3 handback install, idempotent retry, and corrupt DB fail-closed
    const home = join(ctx.universeRoot, 'hq-home');
    const stage = join(home, '.elanous-hq-return', '20261203-060000');
    const state = join(home, '.elanous');
    mkdirSync(join(stage, 'msg'), { recursive: true });
    mkdirSync(join(state, 'msg'), { recursive: true });
    const ddl = 'CREATE TABLE msg_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, recipient TEXT NOT NULL, body TEXT NOT NULL, kind TEXT, reply_to INTEGER, created_at TEXT NOT NULL, provenance_json TEXT);';
    const row = (n: number, who: string) => `INSERT INTO msg_messages(sender,recipient,body,created_at) VALUES('${who}','X','m${n}','2026-12-03T00:00:0${n}Z');`;
    runSql(join(stage, 'msg', 'messages.db'), ddl + row(1, 'A') + row(2, 'A'));
    runSql(join(state, 'msg', 'messages.db'), ddl + row(1, 'A') + row(2, 'A') + row(3, 'B') + row(4, 'B'));

    const env = { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', HQ_RETURN_TS: '20261203-060000', HQ_RETURN_SOURCE: `${stage}/` };
    const first = spawnSync('bash', ['-c', returnInstallScript], { encoding: 'utf8', env });
    if (first.status !== 0 || !first.stdout.includes('mail-merged=2')) {
      return simWorldFailure(JSON.stringify({ status: first.status, stdout: first.stdout, stderr: first.stderr }), 'first handback install must merge 2 home messages');
    }
    const retry = spawnSync('bash', ['-c', returnInstallScript], { encoding: 'utf8', env });
    if (retry.status !== 0 || !retry.stdout.includes('mail-merged=0')) {
      return simWorldFailure(JSON.stringify({ status: retry.status, stdout: retry.stdout, stderr: retry.stderr }), 'repeated handback install must merge 0 messages');
    }
    writeFileSync(join(stage, 'msg', 'messages.db'), 'not a database');
    const corrupt = spawnSync('bash', ['-c', returnInstallScript], { encoding: 'utf8', env });
    const afterCorrupt = runSql(join(state, 'msg', 'messages.db'), 'SELECT group_concat(body) FROM (SELECT body FROM msg_messages ORDER BY id)');
    if (corrupt.status === 0 || !corrupt.stderr.includes('quick_check failed: msg/messages.db') || afterCorrupt !== 'm1,m2,m3,m4') {
      return simWorldFailure(JSON.stringify({ status: corrupt.status, stderr: corrupt.stderr, afterCorrupt }), 'corrupt DB must fail closed and preserve home DB');
    }
    ctx.recorder.event('hq.transfer.handback', { firstMerged: 2, retryMerged: 0, corruptExit: corrupt.status, afterCorrupt });

    // E1 & U1: verify land tick refuses conflict/rules-and-ratchets-red/stale-head and lands same-head green receipt
    const pr: PrInfo = {
      number: PR, head, base: 'main', draft: false, state: 'OPEN',
      title: 'fix(hq): use python3 sqlite3 module in transfer scripts',
      author: 'fixture', files: CHANGED_FILES,
    };
    const green: Receipt = {
      head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/hq/transfer.test.ts'],
    };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'rules-and-ratchets', receipt: { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: OLD_HEAD, action: 'refuse', cls: 'stale-head' },
      { name: 'green', receipt: green, older: null, action: 'land', cls: undefined },
    ];
    for (const rowCase of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T10:35:00Z'), stateRoot: join(ctx.universeRoot, 'land', rowCase.name),
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === PR && wanted === head ? rowCase.receipt : null; },
        olderReceiptHead: () => rowCase.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === PR);
      assert.equal(result.error, undefined);
      assert.ok(reads.some(([number, wanted]) => number === PR && wanted === head));
      assert.equal(decision?.action, rowCase.action, rowCase.name);
      assert.equal(decision?.cls, rowCase.cls, rowCase.name);
      ctx.recorder.event('land.repair.58720', { case: rowCase.name, action: decision?.action, cls: decision?.cls ?? null });
    }

    return { ok: true, summary: 'PR #58720 merges origin/main cleanly, passes python3 sqlite3 handback install, and lands on a same-head green receipt' };
  },
}];
