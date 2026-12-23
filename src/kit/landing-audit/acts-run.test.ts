// AUDIT-ACTS-ONE-PROCESS — the acts of one audit run in one child process, each keeps its own answer, and a cut run still leaves its row.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import { NOT_REACHED, oneProcessRunner, runActs, type ActResult } from './acts-run.js';
import { actCause } from './doors.js';
import { loadAuditPolicy } from './index.js';
import { auditPath, runAudit } from './live.js';

const inRoot = async (f: (root: string) => Promise<void> | void): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'acts-run-')); const env = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE };
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  try { await f(root); } finally {
    for (const [k, v] of [['ELANOUS_STATE_DIR', env.dir], ['ELANOUS_STATE_DIR_SOURCE', env.source]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(root, { recursive: true, force: true });
  }
};

test('each act keeps its own code and words: a code left behind, an exit, a throw, a hang and an unknown command do not reach the next one', async () => {
  let registered = 0;
  const door = async (p: Command) => {
    registered++;
    p.command('door <what>').action(async (what: string) => {
      if (what === 'code') { console.log('in line'); process.exitCode = 3; }
      else if (what === 'exit') { process.stdout.write('gone\n'); process.exit(4); }
      else if (what === 'throw') throw new Error('refused');
      else if (what === 'hang') await new Promise(() => {});
      else console.log('done');
    });
  };
  const got: ActResult[] = [];
  const log = console.log, exit = process.exit;
  await runActs([['door', 'code'], ['door', 'ok'], ['door', 'exit'], ['door', 'throw'], ['door', 'hang'], ['nobody', 'x'], ['door', 'ok']], 50, (i, r) => { got[i] = r; }, { door });
  expect(got.map(r => [r.rc, r.out])).toEqual([[3, 'in line'], [0, 'done'], [4, 'gone'], [1, 'refused'], [null, 'timeout'], [1, 'no act command «nobody»'], [0, 'done']]);
  expect(registered).toBe(1);
  expect([console.log, process.exit]).toEqual([log, exit]);
});

test('the real commands: two mails of one audit go through one child process', () => inRoot(root => {
  const mail = (body: string) => ['msg', 'post', '--from', 'COS', '--to', 'TC', '--kind', 'request', '--body', body];
  const got = oneProcessRunner(60_000)([mail('first'), mail('second'), ['msg', 'no-such-verb']], 20_000);
  expect(got.map(r => r?.rc)).toEqual([0, 0, 2]); // the mail command's own code for a wrong verb
  // No reader lives in this root, so the mail door parks both for the digest: its own rule, reached in the audit's own root.
  expect(got.slice(0, 2).map(r => r?.out)).toEqual(['msg post: parked for the OP 30-min digest (item 1)', 'msg post: parked for the OP 30-min digest (item 2)']);
  expect(existsSync(join(root, 'msg', 'messages.db'))).toBe(true);
}), 90_000);

test('a run cut by its time keeps the answers it has, and one that never answered says why', () => inRoot(root => {
  const slow = join(root, 'slow.ts'); writeFileSync(slow, "import { writeSync } from 'node:fs';\nwriteSync(1, JSON.stringify({ i: 0, rc: 0, out: 'sent', ms: 5 }) + '\\n');\nsetInterval(() => {}, 1000);\n");
  expect(oneProcessRunner(1_500, slow)([['a'], ['b']], 100)).toEqual([{ rc: 0, out: 'sent', ms: 5 }, undefined]);
  const broken = join(root, 'broken.ts'); writeFileSync(broken, "console.error('no such module'); process.exit(7);\n");
  expect(oneProcessRunner(10_000, broken)([['a'], ['b']], 100)).toEqual([{ rc: 7, out: 'no such module' }, { rc: 7, out: 'no such module' }]);
}), 30_000);

test('an audit whose time was up writes its row: the acts it did not reach say so, and count as no answer of the door', () => inRoot(root => {
  const now = Date.parse('2026-12-23T05:30:00.000Z'), at = (min: number) => new Date(now - min * 60_000).toISOString();
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), [1, 2, 3].map(n => JSON.stringify({ at: at(10 + n), pr: n, head: String(n).repeat(40), event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: focused=1' })).join('\n') + '\n');
  let calls = 0;
  const a = runAudit({ stateRoot: root, nowMs: now, incidents: null, run: () => { throw new Error('one at a time'); }, runAll: budget => argvs => {
    calls++; expect(budget).toBe(loadAuditPolicy().acts_budget_ms);
    return argvs.map(argv => (argv.includes('repair') && argv.includes('3') ? { rc: 0, out: 'routed', ms: 9 } : undefined));
  } });
  if ('reason' in a) throw new Error(a.reason);
  expect(calls).toBe(1);
  expect(a.acts.map(x => [x.pr, x.rc, x.out])).toEqual([[3, 0, 'routed'], [2, undefined, NOT_REACHED], [1, undefined, NOT_REACHED]]);
  expect(a.acts.map(actCause)).toEqual([null, undefined, undefined]);
  expect(readFileSync(auditPath(root), 'utf8').trim().split('\n').length).toBe(1);
}));
