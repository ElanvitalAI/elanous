// FU-MAIN-3BBD52A47275F7867F6F: exercise the actual TA-to-CLI refusal door.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { defaultLand } from '../../../task-agent/live-moves.js';
import { createFakeBins } from '../../fake-bin.js';
import { LogStore } from '../../../mss/logging/log-store.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DRAFT_REFUSAL = '✗ expected-head: PR OPEN non-draft, matching local HEAD and clean worktree required';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-3BBD52A47275F7867F6F-PROOF',
  title: 'A draft landing refusal keeps its card on the recover edge without a merge SHA',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const state = join(ctx.universeRoot, `lre-${process.pid}-${ctx.seed}`);
    mkdirSync(repo, { recursive: true });
    mkdirSync(state, { recursive: true });
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`git fixture failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=mock@example.invalid', '-c', 'user.name=mock', 'commit', '-q', '--allow-empty', '-m', 'base');
    const head = git('rev-parse', 'HEAD');
    const fakes = createFakeBins({ gh: { stdout: `${JSON.stringify({ headRefOid: head, headRefName: 'main', baseRefName: 'main', state: 'OPEN', isDraft: true, url: 'https://github.com/example/repo/pull/30230' })}\n` } });
    const saved = { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV, ELANOUS_TRACK: process.env.ELANOUS_TRACK, ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_CAPSULE_PROD_DISPATCH: process.env.ELANOUS_CAPSULE_PROD_DISPATCH };
    try {
      delete process.env.ELANOUS_TRACK;
      delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
      process.env.PATH = fakes.path();
      Object.assign(process.env, { NODE_ENV: 'production' });
      process.env.ELANOUS_STATE_DIR = state;
      resetEffectiveInstanceRoot();
      setElanousConfigDir(state);
      const outcome = await defaultLand(30230, head, repo, { cardId: 'SIM-LAND-REFUSAL-CARD' });
      ctx.recorder.event('land.outcome', { outcome });
      if (outcome.status !== 1 || !(outcome.stderr ?? '').includes(DRAFT_REFUSAL))
        return simWorldFailure(`draft refusal not reached: ${JSON.stringify(outcome)}`, 'the draft landing refusal was not reached');
      const logs = LogStore.openReadOnly(join(state, 'logs', 'logs.db'));
      let rows: Record<string, unknown>[] = [];
      try {
        rows = logs.query({ instances: [`test:${state.split('/').pop()}`], events: ['graph-edge-taken'], sinceMs: Date.now() - 600_000 })
          .map(row => JSON.parse(row.data ?? 'null') as Record<string, unknown>)
          .filter(row => row?.on === 'recovery' && row.call === 'recover@1');
      } finally { logs.close(); }
      const row = rows[0];
      const evidence = row?.evidence as Record<string, unknown> | undefined;
      const mergeCalled = fakes.calls().some(call => call.argv.join(' ').startsWith('pr merge'));
      ctx.recorder.event('land.refusal', { status: outcome.status, stderr: outcome.stderr, mergeCalled, rows });
      if (mergeCalled)
        return simWorldFailure('gh pr merge was called for a draft refusal', 'no merge may run for a draft refusal');
      if (rows.length !== 1)
        return simWorldFailure(`recover@1 rows: ${rows.length}`, 'exactly one recover edge row must be recorded');
      if (row?.from !== 'merge' || row?.to !== 'recover' || row?.taken !== 'recover')
        return simWorldFailure(`edge mismatch: ${JSON.stringify(row)}`, 'the recover edge must run merge to recover');
      if (row?.mergeSha !== null || row?.execution !== 'none')
        return simWorldFailure(`row carries a merge SHA or execution: ${JSON.stringify(row)}`, 'the recover edge must carry no merge SHA and no execution');
      if (evidence?.cardId !== 'SIM-LAND-REFUSAL-CARD')
        return simWorldFailure(`card mismatch: ${JSON.stringify(evidence)}`, 'the recover edge must keep the original card');
      if (evidence?.pr !== 30230 || evidence?.head !== head)
        return simWorldFailure(`pin mismatch: ${JSON.stringify(evidence)}`, 'the recover edge must keep the pinned PR and head');
      if (evidence?.refusal !== DRAFT_REFUSAL)
        return simWorldFailure(`refusal text mismatch: ${JSON.stringify(evidence)}`, 'the recover edge must carry the raw refusal line');
      if (evidence?.refusalLabel !== 'draft')
        return simWorldFailure(`refusal label mismatch: ${JSON.stringify(evidence)}`, 'the refusal label must be draft');
      return { ok: true };
    } finally {
      resetElanousConfigDir();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      resetEffectiveInstanceRoot();
      fakes.cleanup();
    }
  },
}];
