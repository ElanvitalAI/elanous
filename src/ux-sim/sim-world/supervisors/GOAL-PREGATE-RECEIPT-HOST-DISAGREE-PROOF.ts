import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { landReceiptIdentity, pickLandPregateReceipt } from '../../../cli/land-graph-cli.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { decide } from '../../../land-graph/land-graph.js';
import { finishKindFor } from '../../../land-graph/finisher.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-RECEIPT-HOST-DISAGREE-PROOF',
  title: 'Reconcile same-head focused receipts before re-admission',
  async run(ctx) {
    const root = ctx.universeRoot;
    const pr = 47894;
    const run = gitAt(root);
    const git = (...args: string[]) => {
      const result = run(['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args]);
      assert.equal(result.status, 0, args.join(' '));
      return result.stdout.trim();
    };
    git('init', '-q');
    git('commit', '--allow-empty', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', base);
    writeFileSync(join(root, 'change.ts'), 'export const changed = true;');
    git('add', 'change.ts');
    git('commit', '-qm', 'change');
    const original = git('rev-parse', 'HEAD');
    if (ctx.seed % 2 === 0) git('commit', '--allow-empty', '-qm', 'same patch');
    const head = git('rev-parse', 'HEAD');
    const current = { head, state: 'OPEN' as const, draft: false, roundCap: false };
    const dir = join(root, 'PREGATE-GREEN');
    const at = Date.UTC(2026, 11, 19);
    const scope = ['one.test.ts', 'two.test.ts'];
    const publish = (lane: 'GREEN' | 'RED', worker: number, focused: string[], time: number, receiptHead = head) => {
      const host = ['fixture', ctx.seed, worker].join('-');
      const path = join(root, 'PREGATE-' + lane, [pr, receiptHead.slice(0, 12), host].join('-'));
      const raw = lane === 'GREEN' ? '2 pass\n0 fail\n' : '0 pass\n2 fail\n';
      const file = writePregateReceipt(path, { pr, head: receiptHead, base, host, focused,
        status: lane === 'GREEN' ? 'LIGHT_PASS_NOT_FULL_GATE' : 'RED',
        steps: [{ name: 'focused', exit: lane === 'GREEN' ? 0 : 2 }],
        rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') } });
      writeFileSync(join(path, 'focused.raw'), raw);
      utimesSync(file, time / 1000, time / 1000);
      return path;
    };
    const green = publish('GREEN', 1, scope, at, original);
    const reds: string[] = [];
    if (original !== head) assert.equal(pickLandPregateReceipt(pr, head, root, root, [green], reds)?.reusedFrom, original);
    const queue = fileQueueStore(join(root, 'queue'));
    const rows: Record<string, unknown>[] = [];
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const windowMs = policy.train.receiptMaxAgeMin * 60000;
    let now = at + 5000;
    const start = () => createGreenIntake({
      dir, queue, ledgerFile: join(root, 'train.jsonl'), ledger: row => { rows.push(row); },
      carries: (n, from, to) => landReceiptIdentity(root, root).carries(n, 'pregate-green', from, to),
      facts: async () => new Map([[pr, current]]), now: () => now,
      readCurrent: () => {
        if (!reds.length) reds.push(publish('RED', 2, scope, at + 1000));
        return current;
      },
    }, { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs, orphanLookbackMs: windowMs + (original === head ? 0 : 5000) });
    let intake = start();
    intake.departure(pr, head, at - 1000);
    await intake.sweep();
    await intake.sweep();
    assert.equal(queue.snapshot(), '', 'concurrent RED must block re-admission');
    assert.equal(rows.filter(r => r.why === 'focused-disagreement').length, 1);
    assert.ok(!rows.some(r => r.event === 'train.green-intake-intent' || r.why === 'repeat-cap'));

    const pick = (...greens: string[]) => pickLandPregateReceipt(pr, head, root, root, greens, reds);
    const receipt = pick(green);
    const decision = decide({ pr: { ...current, number: pr, base: 'main', title: 'Fixture', author: 'fixture', files: scope },
      receipt, olderReceiptHead: null, focused: null, hold: null, landedBefore: false, security: [] });
    assert.equal(decision.action, 'wait');
    assert.match(decision.why, /Focused receipts disagree/);
    assert.equal(finishKindFor(decision.cls, {}), 'pregate');
    // The witness ages out of lookback or becomes a seen, carried orphan before the tied rerun.
    now = at + windowMs + 500;
    await intake.sweep();
    if (original === head) {
      intake = start(); // A cold sweep must recover the witness from outside lookback.
      intake.departure(pr, head, at - 1000);
    }
    const rerun = publish('GREEN', 2, scope, at + 1000);
    assert.equal(pick(rerun, green)?.disagreeingGreenHost, receipt?.disagreeingGreenHost, 'tied run on RED host');
    await intake.sweep();
    assert.equal(queue.snapshot(), '');
    assert.equal(rows.filter(r => r.why === 'focused-disagreement').at(-1)?.greenHost, receipt?.disagreeingGreenHost);
    publish('GREEN', 2, scope.slice(0, 1), at + 2000);
    assert.ok(pick(green, rerun)?.red, 'narrower run cannot clear a failure');
    await intake.sweep();
    assert.equal(queue.snapshot(), '');
    assert.ok(!rows.some(r => r.event === 'train.green-intake-intent' || r.why === 'repeat-cap'));
    const other = publish('GREEN', 3, scope, at + 2500);
    assert.ok(pick(other, green, rerun)?.red, 'another host cannot clear the RED');
    await intake.sweep();
    assert.equal(queue.snapshot(), '');
    publish('GREEN', 2, scope, at + 3000);
    assert.equal(pick(green, rerun)?.dir, rerun);
    reds.push(publish('RED', 3, scope, at + 2800));
    assert.equal(pick(rerun, other, green)?.dir, reds[1], 'each failing host needs its own rerun');
    await intake.sweep();
    assert.equal(queue.snapshot(), '');
    publish('GREEN', 3, scope, at + 4000);
    assert.ok(!pick(green, rerun, other)?.red);
    await intake.sweep();
    assert.match(queue.snapshot(), /green-intake/);
    assert.deepEqual(rows.filter(r => r.event === 'train.green-intake').map(r => r.repeats), [1]);
    ctx.recorder.event('pregate.focused-disagreement', { pr, head, why: decision.why, recovered: true });
    return { ok: true };
  },
}];
