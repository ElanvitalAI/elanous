import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { createLedgerSshGrep, readFocused } from '../../../land-graph/receipt-evidence.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { contractReviewEvidence } from '../../../kit/requirement-judge/contract-review.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-COLLECT-KEEPS-WHAT-CANNOT-CHANGE',
  title: 'The judge keeps immutable history and asks an unreachable host once while saving slices',
  async run(ctx) {
    const root = join(ctx.universeRoot, `collect-${ctx.engine}`), repo = join(root, 'repo'), home = join(root, 'home'), bin = join(root, 'bin');
    for (const dir of [repo, home, bin]) mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '--allow-empty', '-qm', 'base');
    const base = git('rev-parse', 'HEAD'), path = 'repair.test.ts';
    writeFileSync(join(repo, path), "test('keeps work local', () => {});\n");
    git('add', path); git('commit', '-qm', 'fix dirty checkout');
    const head = git('rev-parse', 'HEAD'), pr = 1001;
    const raw = `${path}:\n(pass) keeps work local\n 1 pass\n 0 fail\n`;
    writeFileSync(join(root, 'focused.raw'), raw);
    const pin = { pr, head, base, dir: root, rawDir: root, host: 'local', focused: [path], focusedExit: 0, focusedSha: createHash('sha256').update(raw).digest('hex') };
    const io = liveReviewIo(home);
    if (!io) return { ok: false, diff: 'review ledger unavailable' };
    const model = resourceFacts().review.primary;
    const record = (text: string, fixed: boolean, at: string) => recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'warn', findings: [{ class: 'core', ...(fixed ? { fixed: true as const } : {}), text }] }, new Date(at)).ok;
    if (!record('dirty checkout', true, '2026-12-01T00:00:00Z')) return { ok: false, diff: 'review write failed' };
    // The wrapper observes real git starts; the failure flag is the synthetic event, not a substitute review implementation.
    const calls = join(root, 'git-calls'), failure = join(root, 'git-fails');
    const wrapper = join(bin, 'git');
    writeFileSync(wrapper, `#!/bin/sh\ncase " $* " in *' --literal-pathspecs log '*) echo log >> '${calls}'; [ ! -f '${failure}' ] || exit 1;; esac\nexec /usr/bin/git "$@"\n`);
    chmodSync(wrapper, 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    const count = () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0;
    const errors: string[] = [];
    const check = (condition: unknown, message: string) => { if (!condition) errors.push(message); };
    try {
      const judge = () => contractReviewEvidence(home, pr, head, pin, repo);
      writeFileSync(failure, 'offline');
      const failed = judge();
      check(!failed.reviewCoreClear && count() > 0 && !existsSync(join(home, 'judge-history')), `failed git history: ${JSON.stringify(failed)} calls=${count()} cache=${existsSync(join(home, 'judge-history'))}`);
      const failedCalls = count();
      unlinkSync(failure);
      check(judge().reviewCoreClear && count() === failedCalls + 1, 'git history was not retried successfully');
      const savedCalls = count(), before = judge();
      check(before.reviewCoreClear && count() === savedCalls, 'same history was not reused');

      const all = Array.from({ length: 120 }, (_, i) => pr + i);
      const file = join(home, 'facts.json'), lists = `${file}.scenes`, unused = join(lists, `${'f'.repeat(64)}.json`);
      const cache = signingCache(home, () => null, () => {}, { file, epoch: () => 'rules', scenes: () => new Map([['scene', 'judge']]), inactiveRefreshTicks: 1, ruling: () => '' });
      const receipt = { head, dir: 'PREGATE-GREEN/fixture', focusedFiles: 1, focused: null, focusedExit: 0 };
      cache.beginPass();
      for (const n of all) cache.begin(n)({ pr: n, merged: true, landedHead: head, ledgerHead: head, files: [path], securityFindings: [], receipt,
        binding: null, ...(n === pr ? before : { reviewCoreClear: true, securityClear: false }) } as PrFacts, true);
      mkdirSync(lists, { recursive: true }); writeFileSync(unused, '[]');
      let asks = 0, sliceChecks = 0;
      // A rented host's connection fails; no fake receipt verdict is supplied.
      let remembered = false;
      const remote = createLedgerSshGrep(() => { asks++; return { status: 255, stdout: '' }; }, () => null, {
        downUntil: () => { const result = remembered; remembered = false; return result ? '2026-12-27T00:00:00Z' : null; },
        markDown: () => { remembered = true; },
      });
      const sources: CollectorDeps = { merged: new Map(all.map(n => [n, head])), landedHead: () => head, prMeta: () => null, security: () => [],
        receipt: n => {
          if (n === all[50] || n === all[100]) {
            sliceChecks++;
            check(existsSync(`${file}.d/${all[n === all[50] ? 49 : 99]}.json`), 'slice rows not saved before next slice');
            check(existsSync(unused), 'unused list removed before final save');
            check(cache.walkStats().sceneCollectionScans === 0, 'row tails scanned before final save');
          }
          if (n < pr + 10) check(readFocused({ ...pin, dir: join(root, `missing-${n}`), rawDir: `/gone/${n}`, host: 'gone' }, remote) === 'unreadable', 'unreachable raw mistaken for missing');
          return receipt;
        },
        contractReview: n => n === pr ? judge() : { reviewCoreClear: true, securityClear: false } };
      const walk = () => fleetFacts({ cache, sources, store: fileDeskStore(join(root, 'desk')), kinds: { kinds: new Map() } as never,
        build: null, policyHash: null, main: null, version: 'sim', pending: () => {} })(all, true, 'cache-only');
      const first = walk(), firstStats = cache.walkStats();
      check(first.size === all.length && sliceChecks === 2, `first walk served ${first.size} rows and saw ${sliceChecks} slices`);
      check(asks === 1 && [...first.values()].slice(0, 10).every(f => f.receipt !== null), `gone host asked ${asks} times or receipt lost`);
      check(firstStats.sceneCollectionScans === 1 && firstStats.sceneCollectionRows === all.length, `scene collection scans: ${JSON.stringify(firstStats)}`);
      check(!existsSync(unused) && readdirSync(lists).length === 1, 'unused list was not collected or referenced list lost');
      const priorCalls = count();
      // Disable first-walk slice assertions; the second walk still rechecks all mutable evidence.
      sliceChecks = -100;
      const secondSources = { ...sources, receipt: (n: number) => { if (n < pr + 10) readFocused({ ...pin, dir: join(root, `missing-${n}`), rawDir: `/gone/${n}`, host: 'gone' }, remote); return receipt; } };
      const second = fleetFacts({ cache, sources: secondSources, store: fileDeskStore(join(root, 'desk')), kinds: { kinds: new Map() } as never,
        build: null, policyHash: null, main: null, version: 'sim', pending: () => {} })(all, true, 'cache-only');
      check(second.size === first.size && second.get(pr)?.reviewCoreClear === first.get(pr)?.reviewCoreClear && count() === priorCalls, 'second walk changed review or started history');
      check(record('a new unresolved finding', false, '2026-12-02T00:00:00Z'), 'new review write failed');
      check(!judge().reviewCoreClear && count() === priorCalls, 'new review did not override saved history');
      ctx.recorder.event('judge.collect.keeps', { first: first.size, second: second.size, firstStats, asks, gitCalls: count(), errors });
      return errors.length ? { ok: false, diff: errors.join('; ') } : { ok: true };
    } finally { if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath; }
  },
}];
