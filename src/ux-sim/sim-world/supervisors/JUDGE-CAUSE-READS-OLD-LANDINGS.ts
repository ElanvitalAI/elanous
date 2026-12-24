import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-23T12:41:00Z');
const at = new Date(now).toISOString();
const head = (n: number) => n.toString(16).padStart(12, '0') + 'a'.repeat(28);
const reviewWhy = (...prs: number[]) => `Complete review_core: ${prs.map(n => `#${n}@${head(n).slice(0, 12)}`).join(' · ')}`;
const sceneWhy = (id: string) => `Complete sim — 계약 장면 미등록 supervisors/${id} (착지 PR 이 장면을 쓰지 않음 → 장면 공급)`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-CAUSE-READS-OLD-LANDINGS', title: 'The stage table reads old reviews and main scenes',
  async run({ universeRoot: root, recorder }) {
    const write = (path: string, text: string) => { const p = join(root, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
    const repo = join(root, 'main-repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw Error(`git ${args[0]} expected 0, observed ${r.status}: ${r.stderr}`); };
    git('init', '-q'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'sim');
    mkdirSync(join(repo, 'src/ux-sim/worlds/packs/supervisors'), { recursive: true });
    writeFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/one.yaml'), 'scenarios:\n  - { id: ON-MAIN, module: example }\n');
    git('add', '.'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    for (const pr of [1, 2, 3]) write(`review-results/pr-${pr}-${head(pr).slice(0, 12)}.json`, JSON.stringify({ pr, headCommit: head(pr), reviewed: true, verdict: 'fail', at }));
    write(`review-results/pr-4-${head(4).slice(0, 12)}.json`, '{unreadable');
    const rows = [reviewWhy(1), reviewWhy(2, 5), reviewWhy(3, 4, 6), reviewWhy(4, 5), reviewWhy(5), reviewWhy(6), reviewWhy(7), sceneWhy('ON-MAIN'), sceneWhy('NOWHERE')];
    const path = 'loop-agents/judge-butler/refusal-cache.jsonl';
    const save = (xs: string[]) => write(path, xs.map((why, i) => JSON.stringify({ cell: `CELL-${i}`, key: 'key', parts: {}, at, why })).join('\n') + '\n');
    const old = process.env.ELANOUS_FED_GIT_DIR;
    process.env.ELANOUS_FED_GIT_DIR = repo;
    try {
      const tick = (xs: string[]) => {
        save(xs);
        const table = stageCapacityTick(root, now, 30, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 1, landsPerHour: 0, trainQueue: 0, output: { pulls: () => [], git: () => null } });
        return table.stages.find(s => s.id === 'judge')?.causes;
      };
      const expected = ['review-failed', 'review-failed', 'review-failed', 'review-unclear', 'review-pending', 'review-pending', 'review-pending', 'proof-not-accepted', 'no-proof'];
      for (let i = 0; i < rows.length; i++) {
        const observed = tick([rows[i]!]);
        if (observed?.of !== 1 || observed.top[0]?.id !== expected[i]) return simWorldFailure(`cell ${i + 1} expected ${expected[i]} once, observed ${observed?.top[0]?.id ?? 'none'} count ${observed?.of ?? 0}`);
      }
      const combined = tick(rows);
      const counts = Object.fromEntries(combined?.top.map(x => [x.id, x.n]) ?? []);
      const want = { 'review-failed': 3, 'review-unclear': 1, 'review-pending': 3, 'proof-not-accepted': 1, 'no-proof': 1 };
      if (combined?.of !== 9 || Object.keys(want).some(k => counts[k] !== want[k as keyof typeof want]) || Object.keys(counts).length !== 5)
        return simWorldFailure(`combined table expected ${JSON.stringify(want)} across 9 cells, observed ${JSON.stringify(counts)} across ${combined?.of ?? 0}`);
      const owner = combined.top.find(x => x.id === 'proof-not-accepted')?.owner;
      if (owner !== 'REVIEW-LOOP') return simWorldFailure(`scene owner expected REVIEW-LOOP, observed ${owner}`);
      const persisted = JSON.parse(readFileSync(join(root, 'stage-capacity/latest.json'), 'utf8'));
      const savedCount = persisted.stages.find((s: { id: string }) => s.id === 'judge')?.causes?.of;
      if (savedCount !== 9) return simWorldFailure(`persisted judge table expected 9 cells, observed ${savedCount}`);
      recorder.event('old-landing-causes', counts);
      return { ok: true };
    } finally { if (old === undefined) delete process.env.ELANOUS_FED_GIT_DIR; else process.env.ELANOUS_FED_GIT_DIR = old; }
  },
}];
