// MISSION-BODY-ROTATE-ON-NO-PROGRESS (0.4.21 P0).
// S: `eln mission run` rotated bodies only on a start failure (auth · unavailable · src/agent-mission/mission-out.ts startupClass) — a
//    body that ended its turn with no commit was «completed», so the mission ended with zero progress while other bodies were free.
// Q: through the real mission worker and a real git work tree, does a body whose turn left no commit, no edit and no answer count as
//    no-progress and hand the mission to the next body in the policy order (which commits) — while a body that answered a mission
//    declared a document or a folder outside git keeps the old behaviour (one try, completed)?
// REAL path: createMissionOutStore · runMissionOutWorker · the default git progress probe on a real repo in the universe.
// Fakes: the bodies' processes (codex ends its turn with nothing · claude commits one file). No LLM · no shadow mode.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8',
  env: { NODE_ENV: 'test' as const, PATH: process.env.PATH ?? '', GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-BODY-ROTATE-ON-NO-PROGRESS',
  title: '미션 몸 교대를 시작 실패 밖으로 — 1턴 끝·커밋 0·편집 0·답 0 이면 다음 몸(커밋 1) · 답을 쓴 몸·git 밖 폴더는 그대로',
  async run(ctx) {
    const mission = async (name: string, inGit: boolean, codexAnswers: boolean, deliverable?: string) => {
      const root = join(ctx.universeRoot, name);
      const work = join(root, 'work'); mkdirSync(work, { recursive: true });
      if (inGit) { git(work, 'init', '-q'); writeFileSync(join(work, 'README.md'), '# repo\n'); git(work, 'add', '.'); git(work, 'commit', '-qm', 'base'); }
      const store = createMissionOutStore(root);
      const record = store.create({ agent: 'codex', prompt: 'fix the bug and commit', ...(deliverable ? { deliverable } : {}), cwd: work, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
      const ran: string[] = [];
      const commitsAtStart: number[] = [];
      await runMissionOutWorker(root, record.missionId, async (attempt) => {
        ran.push(attempt.agent);
        if (inGit) commitsAtStart.push(Number(git(work, 'rev-list', '--count', 'HEAD').stdout.trim()) - 1);
        if (attempt.agent === 'codex') { if (codexAnswers) writeFileSync(attempt.outputPath, 'the answer'); return { code: 0, turns: 1 }; }
        writeFileSync(join(work, 'fix.ts'), 'export const fixed = true;\n'); git(work, 'add', '.'); git(work, 'commit', '-qm', 'fix');
        writeFileSync(attempt.outputPath, 'committed fix'); return { code: 0, turns: 3 };
      }, { bodyOrder: (first) => [first, 'claude'] });
      const r = store.read(record.missionId)!;
      const commits = inGit ? Number(git(work, 'rev-list', '--count', 'HEAD').stdout.trim()) - 1 : 0;
      return { commitsAtStart, status: r.status, tried: (r.tried ?? []).map((t) => `${t.body}:${t.class}`), ran, commits };
    };
    // ① the 0-progress body: codex ends its turn with no commit/edit/answer → claude tries and commits
    const a = await mission('no-progress', true, false);
    if (JSON.stringify(a.commitsAtStart) !== JSON.stringify([0, 0]) || JSON.stringify(a.tried) !== JSON.stringify(['codex:no-progress', 'claude:completed']) || a.commits !== 1 || a.status !== 'completed')
      return simWorldFailure(JSON.stringify(a), 'codex made no progress → claude retried and committed once');
    // ② a mission that says it makes a document: the answer is the progress → one try (MISSION-DELIVERABLE-KIND)
    const b = await mission('answered', true, true, 'document');
    if (JSON.stringify(b.tried) !== JSON.stringify(['codex:completed']) || b.ran.length !== 1)
      return simWorldFailure(JSON.stringify(b), 'an answered turn is progress — no rotation');
    // ③ a folder outside git: no progress signal → one try, as before
    const c = await mission('no-git', false, false);
    if (JSON.stringify(c.tried) !== JSON.stringify(['codex:completed']) || c.ran.length !== 1)
      return simWorldFailure(JSON.stringify(c), 'outside a git work tree nothing is judged — no rotation');
    ctx.recorder.event('mission-body-rotate', { commitsAtStart: a.commitsAtStart, rotated: a.tried, answered: b.tried, noGit: c.tried });
    return { ok: true };
  },
}];
