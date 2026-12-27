import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { readWorkPullOpenPrs } from '../../../kit/work-pull/open-pr-pages.js';
import { workPullPrFactsNote } from '../../../kit/work-pull/pr-facts-note.js';
import { liveWorkNextDeps } from '../../../steward/space/work-next-cli.js';
import { workNext } from '../../../steward/space/work-next.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO',
  title: 'Stale open PR snapshots permit work only within the governor limit',
  async run(ctx) {
    const root = ctx.universeRoot;
    const prev = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    const priorConfig = getElanousConfigDirOverride();
    const priorSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const now = Date.now();
      const dir = join(root, 'gh-governor');
      mkdirSync(dir, { recursive: true });
      // A fake cooldown makes the governor read its actual snapshot file without a network refresh.
      writeFileSync(join(dir, 'cooldown.json'), JSON.stringify({ at: now, until: now + 600_000, durationSec: 600, reason: 'rate limit' }));
      const file = join(dir, 'open-prs-example_repo.json');
      const cell = { id: 'FREE', title: 'Free cell', status: 'yellow', updatedAt: '2026-12-19T00:00:00Z' };
      const pull = () => {
        const base = liveWorkNextContext(now, {
          readWorkPullPrs: () => readWorkPullOpenPrs({ args: ['--repo', 'example/repo'] }, 1000),
          receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => new Map(),
        });
        const walk = { ...base, cells: () => [cell], parkFacts: () => null };
        const live = liveWorkNextDeps('HAND-1', { version: '9.9.9', ctx: walk });
        const claimed: string[] = [];
        const result = workNext('HAND-1', { now: live.now, version: live.version, cells: live.cells, waitOf: live.waitOf,
          scopeOf: () => 'TC', isCoordinator: () => false, isJudge: () => false, lastActiveMs: () => undefined,
          swap: id => { claimed.push(id); return { outcome: 'swapped' as const }; } });
        const note = workPullPrFactsNote(walk, 'HAND-1', result.code, root);
        return { result, claimed, note, state: walk.prFacts?.() };
      };
      writeFileSync(file, JSON.stringify({ v: 1, slug: 'example/repo', fetchedAt: now - 90_000, prs: [] }));
      const stale = pull();
      if (stale.result.code !== 0 || stale.claimed.join() !== 'FREE' || stale.state?.mode !== 'stale-served')
        return simWorldFailure(`90s snapshot: code ${stale.result.code}, claimed ${stale.claimed}, state ${JSON.stringify(stale.state)}; expected 0, FREE, stale-served`);
      writeFileSync(file, JSON.stringify({ v: 1, slug: 'example/repo', fetchedAt: now - 901_000, prs: [] }));
      const old = pull();
      if (old.result.code !== 3 || old.claimed.length || !old.note?.startsWith('open-PR facts unreadable'))
        return simWorldFailure(`901s snapshot: code ${old.result.code}, claimed ${old.claimed}, note ${old.note}; expected fail-closed with reason`);
      writeFileSync(file, '{broken');
      const bad = pull();
      if (bad.result.code !== 3 || bad.claimed.length || !bad.note?.startsWith('open-PR facts unreadable'))
        return simWorldFailure(`unreadable snapshot: code ${bad.result.code}, claimed ${bad.claimed}, note ${bad.note}; expected fail-closed with reason`);
      const rows = readFileSync(join(dir, 'work-pull-pr-facts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { mode: string });
      if (rows.map(row => row.mode).join(',') !== 'stale-served,unreadable,unreadable') return simWorldFailure(`reason rows: ${JSON.stringify(rows)}`);
      return { ok: true };
    } finally {
      if (priorConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(priorConfig, priorSource);
      if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
    }
  },
}];
