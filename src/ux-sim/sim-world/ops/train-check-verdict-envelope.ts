import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { livePorts, loadLandTrainPolicyFile, resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, '-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim();
}

function receipt(seat: string, pr: number, head: string, base: string): string {
  const host = 'sim-worker';
  const dir = join(pregateLaneDir('PREGATE-GREEN', seat), `${pr}-${head.slice(0, 12)}-${host}`);
  mkdirSync(dir, { recursive: true });
  const raw = ' 1 pass\n 0 fail\n';
  writeFileSync(join(dir, 'focused.raw'), raw);
  const identity = { pr, head, host, status: 'LIGHT_PASS_NOT_FULL_GATE', mode: 'light', grade: 'L2' };
  writePregateReceipt(dir, {
    ...identity, base, rawDir: dir, focused: ['test/boarding.test.ts'],
    steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
    rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') },
    security: { status: 'CLEAN', candidates: [] },
  }, identity);
  return dir;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-CHECK-VERDICT-ENVELOPE',
  title: 'Train intake and receipt verification share one boarding verdict',
  async run(ctx) {
    const root = ctx.universeRoot;
    const origin = join(root, 'origin');
    const repo = join(root, 'train');
    const seatState = join(root, 'seat');
    const stateRoot = join(root, 'train-state');
    mkdirSync(origin, { recursive: true });
    mkdirSync(stateRoot, { recursive: true });
    git(origin, 'init', '-q', '-b', 'main');
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'Main');
    const base = git(origin, 'rev-parse', 'HEAD');
    const trees = ['change.txt', 'src/auth/token.ts'].map(file => {
      mkdirSync(dirname(join(origin, file)), { recursive: true });
      writeFileSync(join(origin, file), 'One line from the PR\n');
      git(origin, 'add', file);
      const tree = git(origin, 'write-tree');
      git(origin, 'reset', '-q', 'HEAD', '--', file);
      return { file, tree };
    });
    git(root, 'clone', '-q', origin, repo);

    const fixture = Array.from({ length: 30 }, (_, index) => {
      const number = 501 + index;
      const reviewRequired = index % 2 === 1;
      const { tree, file } = trees[index % 2]!;
      const head = git(origin, 'commit-tree', tree, '-p', base, '-m', `Original head for PR ${number}`);
      // Same parent and tree, different commit SHA. Only the original head gets a receipt.
      const next = git(origin, 'commit-tree', tree, '-p', base, '-m', `Replacement head for PR ${number}`);
      git(origin, 'update-ref', `refs/pull/${number}/head`, head);
      const dir = receipt(seatState, number, head, base);
      const pr: PrInfo = { number, head, base: 'main', draft: false, state: 'OPEN', title: `PR ${number}`, author: 'sim', files: [file] };
      return { pr, next, dir, reviewRequired };
    });

    const previousConfig = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const previousSeat = process.env.ELANOUS_SEAT_STATE;
    setElanousConfigDir(stateRoot);
    process.env.ELANOUS_SEAT_STATE = seatState;
    try {
      writeFileSync(join(stateRoot, 'config.json'), JSON.stringify({ land: { graph: { repo, mode: 'live' } } }));
      const paths: LivePaths = { repo, seatState, stateRoot, tools: join(root, 'tools'), landLock: join(root, 'land.lock'),
        ledgerFile: join(stateRoot, 'train.jsonl'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md') };
      // Only the GitHub metadata device is faked. Ref fetches, receipts, identity and lane decisions run through live code.
      const prs = new Map(fixture.map(({ pr }) => [pr.number, pr]));
      const deps = () => defaultLandDeps({ prNow: async number => prs.get(number) ?? null });
      const intake = (numbers: number[]) => resolveCars(numbers, paths, deps(), () => {});
      const ports = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), paths, () => {}, deps());
      const numbers = fixture.map(({ pr }) => pr.number);
      const original = await intake(numbers);
      const oldCars = new Map(original.cars.map(car => [car.pr, car]));

      for (const { pr, next } of fixture) git(origin, 'update-ref', `refs/pull/${pr.number}/head`, next);
      const moved = await intake(numbers);
      const newCars = new Map(moved.cars.map(car => [car.pr, car]));

      let misses = 0;
      let disagreements = 0;
      let unexpectedLanes = 0;
      let envelopeHits = 0;
      for (const { pr, dir, next, reviewRequired } of fixture) {
        const before = oldCars.get(pr.number);
        const after = newCars.get(pr.number);
        const verified = before && await ports.verifyReceipt!(before);
        if (!before || before.receipt !== dir || before.head !== pr.head || !after || after.receipt !== dir ||
            !verified || 'why' in verified || verified.receipt !== dir || verified.head !== next || after.head !== next) misses++;
        if (!after || !verified || 'why' in verified || (after.reviewRequired ?? false) !== verified.reviewRequired ||
            after.boarding?.lane !== verified.boarding?.lane) disagreements++;
        if (!after || after.changedLines !== 1 || (after.reviewRequired ?? false) !== reviewRequired ||
            after.boarding?.lane !== (reviewRequired ? 'review' : 'board')) unexpectedLanes++;
        if (after?.boarding) {
          const hit = await ports.verifyReceipt!(after);
          if (!('why' in hit) && hit.boarding === after.boarding) envelopeHits++;
        }
      }

      // Corrupt the fingerprint and the cached result while keeping all live inputs unchanged.
      const first = moved.cars[0];
      const corrupt = first?.boarding && await ports.verifyReceipt!({
        ...first, boarding: { ...first.boarding, fingerprint: 'corrupt', receipt: '/incorrect-receipt' },
      });
      const fallbackOk = corrupt && !('why' in corrupt) && corrupt.receipt === fixture[0]!.dir &&
        corrupt.reviewRequired === false && corrupt.boarding?.ownDiff?.changedLines === 1;
      const rows = (await Bun.file(paths.ledgerFile).text()).trim().split('\n').map(line => JSON.parse(line));
      const headFollows = rows.filter(row => row.event === 'train.car-follow').length;
      const fallbacks = rows.filter(row => row.event === 'train.boarding-envelope-fallback' && row.reason === 'fingerprint mismatch').length;
      const result = { misses, disagreements, unexpectedLanes, envelopeHits, headFollows, fallbacks, fallbackOk: !!fallbackOk };
      for (const [name, value] of Object.entries(result)) ctx.recorder.event('simkit.metric', { name, value: Number(value) });
      return { ok: misses === 0 && disagreements === 0 && unexpectedLanes === 0 && envelopeHits === 30 && headFollows === 30 && fallbacks === 31 && !!fallbackOk,
        diff: JSON.stringify({ ...result, originalSkips: original.skipped, movedSkips: moved.skipped }) };
    } finally {
      if (previousConfig) setElanousConfigDir(previousConfig, previousSource);
      else resetElanousConfigDir();
      if (previousSeat === undefined) delete process.env.ELANOUS_SEAT_STATE;
      else process.env.ELANOUS_SEAT_STATE = previousSeat;
    }
  },
}];
