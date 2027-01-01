import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadShipToHqPolicy } from './capsule-ship-to-hq.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from './fleet-child-harness.js';
import { loadWorkerFleetPolicy } from './fleet.js';
import { childHarnessIncompleteSummary } from './fleet-child-harness.js';
import { causeElsewhere, NO_CHANGE_DIAGNOSIS, NO_REASON, repairAsk, saysWhy } from './repair-end.js';

const OUTSIDE = 'CHILD_RESULT LAND-REPAIR-62951 pr=62951 head=637a9e805e76 tests=23/4 reproduced main failure is outside permitted files; no commit';
const NAMED = 'CHILD_RESULT LAND-REPAIR-62951 pr=62951 head=637a9e805e76 tests=23/4 cause elsewhere: src/kit/lane.ts, it drops the second row';

test('a repair that changed nothing is asked for the file, and not again once it has named one', () => {
  expect(repairAsk(OUTSIDE)).toStartWith('there is no commit and no changed file to ship. ');
  expect(repairAsk(OUTSIDE)).toContain(NO_CHANGE_DIAGNOSIS);
  expect(repairAsk(OUTSIDE)).toContain('`cause elsewhere: <path of the file>, <what is wrong in it, and the path of the test or scene that shows it>`');
  expect(repairAsk(NAMED)).toBeNull();
  // The question itself, repeated by a body, names no file.
  expect(causeElsewhere(repairAsk(OUTSIDE)!)).toBeNull();
});

/** One repair in the real driver, on a real repository: `said` = the answers of its body · the result = what each one was told, and how it ended. */
async function repair(said: readonly string[], changed = false) {
  const root = mkdtempSync(join(tmpdir(), 'repair-end-')), repo = join(root, 'repo');
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'main']); git(repo, ['config', 'user.name', 'test']); git(repo, ['config', 'user.email', 'test@example.invalid']);
    writeFileSync(join(repo, 'own.txt'), 'own\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
    git(root, ['clone', '-q', '--bare', repo, 'origin.git']); git(repo, ['remote', 'add', 'origin', join(root, 'origin.git')]); git(repo, ['fetch', '-q', 'origin']);
    const head = git(repo, ['rev-parse', 'HEAD']).trim();
    // HQ sends the head of the pull request under this name.
    git(repo, ['branch', `capsule-base/${head}`]);
    const host: ChildHarnessHost = {
      git: (cwd, args) => git(cwd, args), start: () => { throw new Error('the body runs in this process'); },
      rssBytes: () => null, prExists: () => true, openDraftPr: () => { throw new Error('a repair opens no pull request'); },
      prHead: () => ({ base: head, branch: 'main', head, state: 'OPEN', crossRepository: false }),
    };
    const told: (string | null)[] = [], ship = loadShipToHqPolicy(resolve(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'));
    const driver = createChildHarnessFleetDriver(host, { afterDone: null, env: { [ship.env]: ship.value, ELANOUS_REPAIR_HEAD: head, ELANOUS_REPAIR_BASE: head }, runBody: async body => {
      if (changed) writeFileSync(join(body.cwd!, 'own.txt'), 'mended\n');
      for (const reply of said) told.push(await body.unfinished!(reply));
      return { state: 'done', turns: said.length, sessionId: 's', reply: said.at(-1)!, reason: 'subagent completed' };
    } });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const run = await driver.spawn({ goal: 'LAND-REPAIR-62951 — repair the PR named by this cell', owner: 'test', params: { repo, repairPr: 62951, goalId: 'LAND-REPAIR-62951' } }, policy, () => {});
    await driver.cleanup!(run.ref, policy);
    return { told, end: driver.end(run.ref)! };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('the driver asks a repair without a change which file it is, and ends it when it says so', async () => {
  const { told, end } = await repair([OUTSIDE, NAMED]);
  expect(told).toEqual([repairAsk(OUTSIDE), null]);
  expect(end.state).toBe('blocked');
  expect(end.reason).toContain('there is no commit and no changed file to ship');
  expect(causeElsewhere(end.reply)).toEqual({ file: 'src/kit/lane.ts', why: 'it drops the second row' });
});

// The lines our runtime writes below an answer, as three repairs of 12-31 ended with them.
const OURS = '변경 파일: src/a.ts\n최근 검증 결과: 181 pass\n검증 최신성 상태: 최근 수정 이후 재검증이 아직 필요합니다.\n루프 마감 상태: 최근 수정 이후 재검증이 아직 필요하므로 close-out보다 검증 재실행이 맞습니다.';

test('a repair that changed nothing and does not say why is asked for it, and ends under that name', async () => {
  for (const silent of ['', OURS, `CHILD_RESULT LAND-REPAIR-62951 pr=62951 head=637a9e805e76 tests=0/0\n${OURS}`, `CHILD_HARNESS_END blocked\n${OURS}`]) expect(saysWhy(silent)).toBe(false);
  for (const said of [OUTSIDE, NAMED, `not reproduced on this head\n${OURS}`, 'CHILD_HARNESS_END blocked the test needs a second server']) expect(saysWhy(said)).toBe(true);
  const { told, end } = await repair([OURS, OURS]);
  expect(told[0]).toStartWith(NO_REASON);
  expect(end.reason).toContain(NO_REASON);
  expect((await repair([OUTSIDE])).end.reason).not.toContain('does not say why');
});

test('the last words of a body are its own, not the lines our runtime writes below them', () => {
  const end = (reply: string) => childHarnessIncompleteSummary({ state: 'blocked', reason: 'done without artifact', turns: 2, sessionId: 's', reply });
  expect(end(`I read the log.\n${NAMED}\n\n${OURS}`)).toContain(`last reply: ${NAMED}`);
  expect(causeElsewhere(end(`${NAMED}\n\n${OURS}`))?.file).toBe('src/kit/lane.ts');
  expect(end(OURS)).not.toContain('last reply');
});

test('a repair with a change in its folder is asked nothing', async () => {
  expect((await repair(['mended'], true)).told).toEqual([null]);
});
