import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { appendVerdictRow, readRecentLandedPrs } from '../../../loops/throughput-controller-live.js';
import { liveActive, livePhasePolicy, liveVerdicts, measuredOf } from '../../../kit/op-phase/live.js';
import { calibrate } from '../../../kit/op-phase/calibrate.js';
import { showReport } from '../../../kit/op-phase/index.js';

test('GOAL-LANDING-KPI-COUNT-ALL-LANDINGS-PROOF · fed, phase and COS count ten first parents across four lanes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-kpi-'));
  const now = new Date('2026-12-21T12:00:00Z');
  const at = '2026-12-21T11:30:00Z';
  const env = { ELANOUS_FED_GIT_DIR: join(root, '.git'), ELANOUS_STATE_DIR: root };
  const saved = new Map(Object.keys(env).map(k => [k, process.env[k]]));
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    Object.assign(process.env, env);
    const git = (args: string[], date = at) => {
      const result = runGitCommand(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
        { env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    git(['init', '-q', '-b', 'main']);
    const tree = git(['mktree'], at);
    const commit = (title: string, parents: string[], date = at) =>
      git(['commit-tree', tree, ...parents.flatMap(p => ['-p', p]), '-m', title], date);
    let tip = commit('before', [], '2026-12-21T10:59:59Z');
    const side = commit('side (#99)', [tip]);
    const rows: object[] = [];
    for (let pr = 1; pr <= 10; pr++) {
      tip = commit(pr === 1 ? 'Merge pull request #1' : pr > 8 ? 'Direct' : 'Squash (#2)', pr === 1 ? [tip, side] : [tip]);
      if (pr >= 5 && pr <= 7) rows.push({ at, pr, head: tip, event: 'train.post-review' });
      rows.push({ at, pr, head: tip, mergeSha: tip, event: pr === 8 || pr === 9 ? 'individual.landed' : 'train.landed',
        ...(pr === 10 ? { pregate: 'post-land' } : {}) });
    }
    git(['update-ref', 'refs/remotes/origin/main', commit('excluded end (#12)', [tip], now.toISOString())]);
    rows.push({ at, event: 'train.landed', pr: 99, mergeSha: side });
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph/train.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
    const expected = { train: 4, fast: 3, individual: 2, force: 1, unknown: 0 };
    await runFedKpiCli({ json: true }, { now: () => now, observeIdle: async () => null });
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({ landed: 10, landedPerHour: 10, landedByLane: expected });
    const probe = readRecentLandedPrs(root, root, now.getTime())!;
    expect(probe.prs).toEqual([2, 1]);
    expect(probe.landsLastHour).toBe(10);
    appendVerdictRow(root, { at, verdict: 'land-slots', lands: 2, greens: 1 });
    appendVerdictRow(root, { at: now.toISOString(), verdict: 'land-slots', lands: probe.landsLastHour, landedByLane: probe.landedByLane, greens: 1 });
    const policy = livePhasePolicy(), verdicts = liveVerdicts(root);
    const { active, rows: history } = liveActive(root, now.getTime());
    const report = showReport(history, [], {}, active, measuredOf(verdicts), policy, now.getTime());
    expect(report.measured).toMatchObject({ lands: 10, landedByLane: expected });
    const result = calibrate({ policy, active, rows: history, subs: [], bases: {}, verdicts, now,
      sources: { verdicts: 'controller', ledger: 'phase' }, sim: () => ({ lands: 1, greens: 1, util: {}, readyEmpty: 0 }) });
    expect(result.row.why).toContain('실측 착지 10/');
  } finally {
    log.mockRestore();
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(root, { recursive: true, force: true });
  }
});
