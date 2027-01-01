import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { evaluatePregateReceipts, findPregateReceipt } from '../../../commitment/pregate-receipt-dir.js';
import { triageInputs } from '../../../cli/land-graph-cli.js';
import { cachedNameGuard } from '../../../kit/customer-name-guard/index.js';
import { pregateEvidence } from '../../../kit/loop-scale-out/elan-runner.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { vetoFor, type PrInfo } from '../../../land-graph/land-graph.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { createGreenIntake, greenReceiptIn } from '../../../land-graph/train/green-intake.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CUSTOMER-NAME-RECEIPT-CANONICAL-PROOF',
  title: 'A listed title overrides the previous GREEN until the title is corrected',
  async run(ctx) {
    const home = ctx.universeRoot;
    const seatRoot = join(home, 'elanous-hq/seat-state');
    const evidence = join(seatRoot, 'RES/evidence');
    const dirs = { green: join(evidence, 'PREGATE-GREEN'), red: join(evidence, 'PREGATE-RED') };
    const stateRoot = join(home, 'state');
    const listPath = join(stateRoot, 'land-graph/customer-names.txt');
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(listPath, 'FictionalZorpli\n');
    const head = 'a'.repeat(40), base = 'b'.repeat(40);
    const pr: PrInfo = { number: 7, head, base: 'main', draft: false, state: 'OPEN', title: 'Fix FictionalZorpli',
      author: 'OP', files: [], labels: [] };
    const green = join(dirs.green, '7-aaaaaaaaaaaa-minim5');
    const observe = async () => {
      const { inputs } = await triageInputs({ stateRoot, listPrs: async () => [pr] }, { seatRoot, cellOf: () => null });
      const watch = await evaluatePregateReceipts({ dir: dirs.green, pr: 7, head: 'aaaaaaaaaaaa' });
      return [watch.met ? 'pass' : watch.reason ?? null, !!findPregateReceipt(dirs.green, 7, head), pregateEvidence(dirs, 7, head, 0)?.verdict ?? null, inputs[0]?.green, inputs[0]?.redSteps, !!greenReceiptIn(green, 7)];
    };
    const missing = await observe();
    const worker = { pr: 7, head, base, host: 'minim5', status: 'GATES_PASS_REVIEW_REQUIRED',
      security: { status: 'REVIEW_REQUIRED', candidates: [] } };
    writePregateReceipt(green, worker, worker);
    const before = await observe();
    const goodGreen = readFileSync(join(green, 'receipt.json'));
    writeFileSync(join(green, 'receipt.json'), '{broken');
    const unreadable = await observe();
    writeFileSync(join(green, 'receipt.json'), goodGreen);
    const bin = join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'gh'), `#!/usr/bin/env python3
import fcntl, json, os, sys
from pathlib import Path
home = Path.home()
role = os.environ.get('RACE_ROLE')
if sys.argv[1:3] == ['pr', 'view']:
    if role == 'new':
        # A blocked second check cannot finish until we release the first.
        # Without serialization let the second finish before releasing it.
        Path(os.environ['CHECK_LOCK']).parent.mkdir(exist_ok=True)
        with open(os.environ['CHECK_LOCK'], 'a') as probe:
            try: fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError: (home / 'contended').touch()
    print(json.dumps(dict(headRefOid=os.environ['HEAD_SHA'], state='OPEN', title=os.environ['TITLE'])))
else:
    sys.exit(1)
`, { mode: 0o755 });
    // This fixture PR has no cell contract. Never invoke the real HQ CLI from a simulated universe.
    writeFileSync(join(bin, 'eln'), `#!/bin/sh
if [ "$4" = "hosts.pregate-placement" ]; then echo '["'"$RES_ADMITTED_HOSTS"'"]'; exit 0; fi
if [ "$1 $2 $3" = "work cell core-proof" ]; then exit 0; fi
exit 1
`, { mode: 0o755 });
    // The production launcher now verifies the head and reads the patch through git,
    // not gh api. Keep this scenario network-free and block the old check at the diff.
    writeFileSync(join(bin, 'git'), `#!/usr/bin/env python3
import os, sys
from pathlib import Path
args = sys.argv[1:]
if len(args) >= 3 and args[0] == '-C': args = args[2:]
if args and args[0] == 'ls-remote':
    print(os.environ['HEAD_SHA'] + '\\trefs/pull/7/head')
elif args and args[0] == 'cat-file':
    pass
elif args and args[0] == 'diff':
    if os.environ.get('RACE_ROLE') == 'old':
        (Path.home() / 'title-read').touch()
        sys.stdin.read()
else:
    sys.exit(1)
`, { mode: 0o755 });
    // Observe the real launcher's lock attempt, not merely a live process or an
    // unrelated probe. sitecustomize wraps flock without changing its behavior.
    writeFileSync(join(bin, 'sitecustomize.py'), `import fcntl, os, sys
from pathlib import Path
_original_flock = fcntl.flock
def observed_flock(fd, operation):
    if os.environ.get('RACE_ROLE') == 'new' and operation == fcntl.LOCK_EX:
        try:
            number = fd if isinstance(fd, int) else fd.fileno()
            target = (fcntl.fcntl(number, 50, bytes(1024)).split(b'\\0', 1)[0].decode() if sys.platform == 'darwin'
                      else os.readlink('/proc/self/fd/%s' % number))
            if os.path.realpath(target) == os.path.realpath(os.environ['CHECK_LOCK']):
                Path(os.environ['HOME'], 'lock-attempt').touch()
                result = _original_flock(fd, operation)
                Path(os.environ['HOME'], 'lock-acquired').touch()
                return result
        except OSError:
            pass
    return _original_flock(fd, operation)
fcntl.flock = observed_flock
`);
    const cmd = ['python3', '-B', resolve(import.meta.dir, '../../../../seat-state/RES/tools/pregate.py'),
      head, '--base', base, '--pr', '7', '--host', 'minim5', '--focused', 'test/fixture.test.ts'];
    const env = (title: string, role = '') => ({ ...process.env, HOME: home, ELANOUS_STATE_DIR: stateRoot,
      ELANOUS_STATE_DIR_SOURCE: 'explicit', RES_ADMITTED_HOSTS: 'minim5', PATH: bin + ':' + process.env.PATH,
      HEAD_SHA: head, TITLE: title, RACE_ROLE: role, PYTHONPATH: bin, CHECK_LOCK: join(evidence, 'customer-name-locks', '7-' + head) });
    const launch = (title: string) => {
      const r = Bun.spawnSync(cmd, { env: env(title) });
      if (!r.stdout.length) throw new Error('pregate exited ' + r.exitCode + ' without a summary: ' + r.stderr.toString());
      const summary = JSON.parse(r.stdout.toString());
      const raw = readFileSync(summary.receipt, 'utf8');
      if (createHash('sha256').update(raw).digest('hex') !== summary.receiptSha256) throw new Error('unbound receipt');
      if ((raw + r.stdout + r.stderr).includes('FictionalZorpli')) throw new Error('customer name leaked');
      return [r.exitCode, summary.status, JSON.parse(raw).failure ?? null];
    };
    // Write failure: the canonical RED lane cannot be written → the launcher says so (summary, not a traceback) and retires this
    // head's GREEN so no consumer keeps reading it as the current verdict; the GREEN is then re-proved for the rest of the run.
    mkdirSync(dirs.red, { recursive: true }); chmodSync(dirs.red, 0o555);
    let writeFailed: unknown;
    try {
      const r = Bun.spawnSync(cmd, { env: env(pr.title) });
      const out = r.stdout.toString();
      if ((out + r.stderr.toString()).includes('FictionalZorpli')) throw new Error('customer name leaked');
      const summary = out.trim() ? JSON.parse(out.trim().split('\n').pop()!) : {};
      writeFailed = [r.exitCode, summary.status ?? null, summary.redRecorded ?? null, (summary.greenRetired ?? []).length, await observe()];
    } finally { chmodSync(dirs.red, 0o755); }
    writePregateReceipt(green, worker, worker);
    // The title changes after intake scanned the GREEN but before its queue transaction.
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const queue = fileQueueStore(join(home, 'train.queue'));
    const current = { state: 'OPEN', head, draft: false, roundCap: false };
    const skips: unknown[] = [];
    let refusal: ReturnType<typeof launch> | undefined;
    await createGreenIntake({
      dir: dirs.green, queue, ledgerFile: join(home, 'train.jsonl'),
      ledger: row => { if (row.event === 'train.green-intake-skip') skips.push(row.why); },
      facts: async () => new Map([[7, current]]),
      readCurrent: () => { refusal = launch(pr.title); return current; },
    }, { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000,
      windowMs: policy.train.receiptMaxAgeMin * 60_000 }).sweep();
    const intake = { skips, queue: queue.snapshot() };
    const after = await observe();
    const nameGuard = cachedNameGuard({ listPath, cacheDir: join(home, 'cache'), read: () => ({ added: [] }) });
    const held = vetoFor({ judHold: () => null, nameGuard } as never, {}, pr)?.startsWith('customer-name: title customer #1');
    unlinkSync(listPath);
    const listMissing = launch(pr.title); // the last good copy answers
    const withoutList = await observe();
    writeFileSync(listPath, 'FictionalZorpli\n');
    const corrected = launch('Fix title');
    const restored = await observe();
    const old = Bun.spawn(cmd, { env: env('Fix title', 'old'), stdin: 'pipe', stderr: 'pipe' });
    const until = async (marker: string, proc: { exitCode: number | null }) => {
      const deadline = Date.now() + policy.intake.idleSec * 1000;
      while (!existsSync(join(home, marker)) && proc.exitCode === null) {
        if (Date.now() >= deadline) throw new Error('race stalled at ' + marker);
        await Bun.sleep(0);
      }
    };
    let newer: Bun.Subprocess;
    try {
      await until('title-read', old);
      if (!existsSync(join(home, 'title-read'))) throw new Error('old check exited before diff');
      newer = Bun.spawn(cmd, { env: env(pr.title, 'new'), stderr: 'pipe' });
      await until('lock-attempt', newer);
      if (!existsSync(join(home, 'lock-attempt'))) throw new Error('new check never attempted the customer-name lock');
      await Bun.sleep(250);
      if (newer.exitCode !== null || existsSync(join(home, 'lock-acquired'))) throw new Error('new check passed the lock before release');
      writeFileSync(join(home, 'contended'), '');
    } finally {
      old.stdin.end();
    }
    const race = [await old.exited, await newer.exited, existsSync(join(home, 'contended')), await observe()];
    const failed = { ...worker, status: 'RED', failure: 'focused-test-failed', steps: [{ name: 'focused', exit: 1 }] };
    writePregateReceipt(join(dirs.red, '7-aaaaaaaaaaaa-minim5'), failed, failed);
    const overRed = launch(pr.title);
    const stillFailed = launch('Fix title');
    const seen = { missing, before, unreadable, writeFailed, refusal, intake, after, held, listMissing, withoutList, corrected, restored, race, overRed, stillFailed };
    ctx.recorder.event('customer-name-receipt', seen);
    const expected = {
      missing: [null, false, null, null, [], false],
      before: ['pass', true, 'green', 'GATES_PASS_REVIEW_REQUIRED', [], true],
      unreadable: [null, false, null, null, [], false],
      writeFailed: [1, 'RED', false, 1, [null, false, null, null, [], false]],
      refusal: [1, 'RED', 'customer-name: title customer #1'],
      intake: { skips: ['customer-name'], queue: '' },
      after: ['customer-name', false, 'red', null, ['customer-name'], false],
      held: true,
      listMissing: [1, 'RED', 'customer-name: title customer #1'],
      withoutList: ['customer-name', false, 'red', null, ['customer-name'], false],
      corrected: [0, 'GATES_PASS_REVIEW_REQUIRED', null],
      restored: ['pass', true, 'green', 'GATES_PASS_REVIEW_REQUIRED', [], true],
      race: [0, 1, true, ['customer-name', false, 'red', null, ['customer-name'], false]],
      overRed: [1, 'RED', 'customer-name: title customer #1'],
      stillFailed: [1, 'RED', 'focused-test-failed'],
    };
    return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true }
      : { ok: false, reason: 'Unexpected pregate evidence', diff: JSON.stringify(seen) };
  },
}];
