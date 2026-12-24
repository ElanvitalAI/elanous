import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLedger, postLandSecurityStatus, readLedger, tickLand, type LandDeps, type TerraReview } from '../land-graph.js';
import { readSecurityFuQueue } from '../post-land-security-fu.js';
import { loadSecurityReviewPolicy } from '../security-review-policy.js';
import { runLandTrain, type TrainPorts } from './body.js';
import { livePorts, loadLandTrainPolicyFile } from './live.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

// SECURITY-REVIEW-POST-LAND-ALIGN: the window pass scores each land first — #102 (no security-4 file) closes below the threshold
// without a review (was: reviewed anyway); the window itself is proven in land/SECURITY-POST-LAND-WINDOW-FU.
test('three train lands feed one check-scored post-land review and one security FU', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-security-fu-'));
  try {
    // The only merge command runs this fixture. The scratch repo has no remote.
    writeFileSync(join(root, 'op-direct-land-v2.sh'), [
      'if [ "$1" = 102 ]; then',
      '  ledger="$(dirname "$0")/land-graph/ledger.jsonl"',
      '  mv "$ledger" "$ledger.before" && mkdir "$ledger" || exit 1',
      'fi',
      'exit 0',
    ].join('\n'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo });
      if (r.exitCode) throw new Error(r.stderr.toString());
      return r.stdout.toString().trim();
    };
    git('init', '-qb', 'main');
    writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const heads = ['one', 'two', 'three'].map(name => {
      writeFileSync(join(repo, `${name}.ts`), name); git('add', '.'); git('commit', '-qm', name);
      return git('rev-parse', 'HEAD');
    });
    const store = OpsValueStore.open(root)!;
    try {
      for (const [key, value] of [['system_share_pct', 100], ['system_lands.named', 'other'], ['system_lands.left', 9]] as const)
        store.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString());
    } finally { store.close(); }
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    let paceNow = Date.now();
    const pacing = { spacingMs: 30_000, now: () => paceNow, cooldownUntil: () => 0, wait: async (ms: number) => { paceNow += ms; } };
    const live = livePorts(policy, {
      stateRoot: root, seatState: root, tools: root, repo,
      ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'),
      predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'),
    }, () => {}, undefined, pacing);
    const main = 'a'.repeat(40);
    const commit = 'b'.repeat(40);
    const clock = Date.parse('2026-12-07T12:48:00Z');
    const ports: TrainPorts = {
      now: () => clock, postLand: live.postLand, securityRequired: live.securityRequired,
      land: live.land, ledger: live.ledger,
      main: async () => main,
      build: async (_main, cars) => ({ commit, merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'fixture' }),
      review: async () => { throw new Error('unexpected pre-land review'); },
    };
    const queue: Car[] = [
      { pr: 101, head: heads[0]!, files: ['src/auth/login.ts'], changedLines: 10, priorRefusals: 0, receipt: 'green' },
      { pr: 102, head: heads[1]!, files: null, reviewRequired: false, changedLines: 10, priorRefusals: 0, receipt: 'green' },
      { pr: 103, head: heads[2]!, files: ['src/example.ts'], changedLines: 10, priorRefusals: 0, receipt: 'green' },
    ];
    const out = await runLandTrain(queue, ports, policy, { root });
    expect(out.landed.map(row => row.pr).sort()).toEqual([101, 102, 103]);

    const ledger = join(root, 'land-graph', 'ledger.jsonl');
    rmSync(ledger, { recursive: true });
    renameSync(`${ledger}.before`, ledger);
    const sec = loadSecurityReviewPolicy();
    const lands = readLedger(root).filter(r => r.event === 'landed').sort((a, b) => a.pr - b.pr);
    expect(lands.map(r => [r.pr, r.head])).toEqual([[101, heads[0]!], [103, heads[2]!]]);
    expect(lands[0]!.why).toBe('security-review: skipped (temp-HQ policy) · land-train');
    expect(lands[1]!.why).toStartWith('land-train ');
    expect(lands.every(r => !!r.doneAt)).toBe(true);
    expect(readLedger(root)).toContainEqual(expect.objectContaining({
      event: 'post-land-review-intent', pr: 102, head: queue[1]!.head,
    }));

    const requested: number[] = [];
    const posts: string[] = [];
    const reviews = new Map<number, TerraReview>();
    const deps: LandDeps = {
      stateRoot: root, mode: 'live', slots: 1, now: () => new Date(clock),
      listPrs: async () => [],
      prNow: async pr => {
        const car = queue.find(c => c.pr === pr);
        return car ? { number: pr, head: car.head, base: 'main', draft: false, state: 'MERGED', title: 'fixture', author: 'author', files: car.files ?? [] } : null;
      },
      receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 0, fail: 0 }), security: () => [],
      terra: pr => reviews.get(pr) ?? null,
      postLandPolicy: { ...sec.postLand, receiptLine: sec.receiptLine },
      postLandReview: pr => { requested.push(pr); return `review-${pr}`; },
      postLandWindow: () => true,
      post: (_, body) => { posts.push(body); },
      land: async () => { throw new Error('post-land cannot merge'); },
      record: () => {},
    };
    appendLedger(root, {
      at: new Date(clock).toISOString(), pr: 102, head: queue[1]!.head, mode: 'live',
      event: 'landed', why: 'resumed: merged before crash',
    });
    await tickLand(deps);
    expect(requested.sort()).toEqual([101]);
    expect(readLedger(root)).toContainEqual(expect.objectContaining({
      event: 'post-land-review-recovered', pr: 102, head: queue[1]!.head, why: `${sec.receiptLine} · land-train`,
    }));
    expect(postLandSecurityStatus(root, sec.receiptLine)).toBe('사후 보안 리뷰 대기 1 · 보안 FU 대기 1 · 최고 점수 1 · main 보안 착지 미측정 (읽은 기록 없음)');
    reviews.set(101, { verdict: 'fail', securityFindings: ['auth: missing guard', 'auth: unchecked target'] });
    reviews.set(102, { verdict: 'fail', securityFindings: ['unclassified finding'] });
    await tickLand(deps);
    await tickLand(deps);
    expect(requested.sort()).toEqual([101]);
    expect(readLedger(root).filter(r => r.event === 'post-land-reviewed').map(r => [r.pr, r.why]).sort()).toEqual([
      [101, 'security-fu score 1'], [102, 'clear · check score 0 < 0.6 · no security review'],
    ]);
    expect(readSecurityFuQueue(root)).toEqual([expect.objectContaining({
      pr: 101, head: queue[0]!.head, score: 1, findingsRef: `101@${queue[0]!.head}`, owner: 'TC', author: 'author', cc: 'OP', state: 'open',
    })]);
    expect(posts.filter(body => /revert|post-land security/i.test(body))).toEqual([]);
    expect(readLedger(root).filter(r => r.pr === 102 && r.event === 'landed')).toHaveLength(1);
    expect(readLedger(root).filter(r => r.pr === 102 && r.event === 'post-land-review-recovered')).toHaveLength(1);
    expect(postLandSecurityStatus(root, sec.receiptLine)).toBe('사후 보안 리뷰 대기 0 · 보안 FU 대기 1 · 최고 점수 1 · main 보안 착지 미측정 (읽은 기록 없음)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
