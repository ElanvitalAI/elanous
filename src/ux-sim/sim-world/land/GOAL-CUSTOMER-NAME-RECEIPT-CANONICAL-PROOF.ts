import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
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
    const bin = join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'gh'), `#!/usr/bin/env python3
import fcntl, json, os, sys
from pathlib import Path
home = Path.home()
role = os.environ.get('RACE_ROLE')
if sys.argv[1:3] == ['pr', 'view']:
    if role == 'new' and sys.argv[-1] == 'state':
        # A blocked second check cannot finish until we release the first.
        # Without serialization let the second finish before releasing it.
        Path(os.environ['CHECK_LOCK']).parent.mkdir(exist_ok=True)
        with open(os.environ['CHECK_LOCK'], 'a') as probe:
            try: fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError: (home / 'contended').touch()
    print(json.dumps(dict(headRefOid=os.environ['HEAD_SHA'], state='OPEN', title=os.environ['TITLE'])))
elif sys.argv[1] == 'api':
    if role == 'old':
        (home / 'title-read').touch()
        input()
else:
    sys.exit(1)
`, { mode: 0o755 });
    const cmd = ['python3', '-B', resolve(import.meta.dir, '../../../../seat-state/RES/tools/pregate.py'),
      head, '--base', base, '--pr', '7', '--host', 'minim5', '--focused', 'test/fixture.test.ts'];
    const env = (title: string, role = '') => ({ ...process.env, HOME: home, ELANOUS_STATE_DIR: stateRoot,
      ELANOUS_STATE_DIR_SOURCE: 'explicit', RES_ADMITTED_HOSTS: 'minim5', PATH: bin + ':' + process.env.PATH,
      HEAD_SHA: head, TITLE: title, RACE_ROLE: role, CHECK_LOCK: join(evidence, 'customer-name-locks', '7-' + head) });
    const launch = (title: string) => {
      const r = Bun.spawnSync(cmd, { env: env(title) });
      if (!r.stdout.length) throw new Error('pregate exited ' + r.exitCode + ' without a summary: ' + r.stderr.toString());
      const summary = JSON.parse(r.stdout.toString());
      const raw = readFileSync(summary.receipt, 'utf8');
      if (createHash('sha256').update(raw).digest('hex') !== summary.receiptSha256) throw new Error('unbound receipt');
      if ((raw + r.stdout + r.stderr).includes('FictionalZorpli')) throw new Error('customer name leaked');
      return [r.exitCode, summary.status, JSON.parse(raw).failure ?? null];
    };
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
    const listMissing = launch('Fix title');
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
      await until('contended', newer);
    } finally {
      old.stdin.write('continue\n');
      old.stdin.end();
    }
    const race = [await old.exited, await newer.exited, existsSync(join(home, 'contended')), await observe()];
    const failed = { ...worker, status: 'RED', failure: 'focused-test-failed', steps: [{ name: 'focused', exit: 1 }] };
    writePregateReceipt(join(dirs.red, '7-aaaaaaaaaaaa-minim5'), failed, failed);
    const overRed = launch(pr.title);
    const stillFailed = launch('Fix title');
    const seen = { missing, before, refusal, intake, after, held, listMissing, withoutList, corrected, restored, race, overRed, stillFailed };
    ctx.recorder.event('customer-name-receipt', seen);
    const expected = {
      missing: [null, false, null, null, [], false],
      before: ['pass', true, 'green', 'GATES_PASS_REVIEW_REQUIRED', [], true],
      refusal: [1, 'RED', 'customer-name: title customer #1'],
      intake: { skips: ['customer-name'], queue: '' },
      after: ['customer-name', false, 'red', null, ['customer-name'], false],
      held: true,
      listMissing: [1, 'RED', 'customer-name: list-missing'],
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
