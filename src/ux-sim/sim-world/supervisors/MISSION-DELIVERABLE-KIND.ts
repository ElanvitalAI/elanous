// MISSION-DELIVERABLE-KIND (12-22 · 0.4.24).
// S: #49619 fails a one-turn mission that made no commit. It judged every mission in a git folder, so a research or judge mission that
//    answered was a failure too (MISSION-BODY-ROTATE-ON-NO-PROGRESS was red on aws9 and aws11).
// Q: does only the kind the mission itself names decide — code needs a commit · a document needs an answer · no kind keeps the old rule
//    and says so in its events — when the four prompts are the same words?
// REAL path: the `mission run` command (its own flag check and record) · runMissionOutWorker · the default git probe · the fleet policy's kinds.
// Fakes: the body's process. The declared bodies report no turn count on exit 0, like the live codex/claude/grok/agy runners.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';

const contract = contractDocumentBlock({
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'Report on the parser', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/MISSION-DELIVERABLE-KIND', status: 'exists' } }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'A mission leaves no commit', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/MISSION-DELIVERABLE-KIND', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Launch a mission', proof: { kind: 'sim', ref: 'supervisors/MISSION-DELIVERABLE-KIND', status: 'exists' } }],
});
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { readMissionWorkerEvents } from '../../../agent-mission/mission-worker-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8',
  env: { NODE_ENV: 'test' as const, PATH: process.env.PATH ?? '', GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } });

type Leaves = { answer?: boolean; commit?: boolean; turns?: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-DELIVERABLE-KIND',
  title: '커밋은 코드 골에만 — 코드·커밋 없음=실패 · 조사·답 있음=성공 · 조사·답 없음=실패 · 종류 없음·커밋 없음=실패(옛 규칙)',
  async run(ctx) {
    const mission = async (name: string, kind: string | null, leaves: Leaves) => {
      const root = join(ctx.universeRoot, name), work = join(root, 'work');
      mkdirSync(work, { recursive: true });
      git(work, 'init', '-q'); writeFileSync(join(work, 'README.md'), '# repo\n'); git(work, 'add', '.'); git(work, 'commit', '-qm', 'base');
      const printed: string[] = [];
      const program = new Command().exitOverride();
      registerMissionOutCommand(program, { stateRoot: () => root, startWorker: () => process.pid, write: (text) => { printed.push(text); }, error: () => {} });
      const here = process.cwd(), code = process.exitCode;
      process.chdir(work);   // `mission run` records its folder from the cwd
      try {
        await program.parseAsync(['mission', 'run', '--agent', 'codex', '--prompt', `Look at the parser and report.\n\n${contract}`, '--out', join(root, 'out.md'),
          ...(kind ? ['--deliverable', kind] : []), '--json'], { from: 'user' });
      } finally { process.chdir(here); process.exitCode = code ?? 0; }
      const reply = JSON.parse(printed.join('')) as { missionId?: string; refused?: boolean; reason?: string };
      if (!reply.missionId) return { status: reply.refused ? 'refused' : 'unknown', tried: [] as string[], undeclared: false, reason: reply.reason ?? '' };
      await runMissionOutWorker(root, reply.missionId, async (attempt) => {
        if (leaves.commit) { writeFileSync(join(work, 'fix.ts'), 'export {};\n'); git(work, 'add', '.'); git(work, 'commit', '-qm', 'fix'); }
        if (leaves.answer) writeFileSync(attempt.outputPath, 'the answer');
        return { code: 0, ...(leaves.turns ? { turns: leaves.turns } : {}) };
      }, { bodyOrder: (first) => [first] });
      const r = createMissionOutStore(root).read(reply.missionId)!;
      return { status: r.status, tried: (r.tried ?? []).map((t) => t.class), reason: r.error ?? '',
        undeclared: readMissionWorkerEvents(root, reply.missionId).some(({ event }) => event.kind === 'output' && event.text.startsWith('deliverable-undeclared')) };
    };
    const cases: Array<[string, string | null, Leaves, string, string[], boolean]> = [
      ['code-no-commit', 'code', { answer: true }, 'failed', ['no-progress'], false],
      ['code-commit', 'code', { answer: true, commit: true }, 'completed', ['completed'], false],
      ['document-answer', 'document', { answer: true, turns: 1 }, 'completed', ['completed'], false],
      ['document-no-answer', 'document', {}, 'failed', ['no-progress'], false],
      ['no-kind-no-commit', null, { answer: true, turns: 1 }, 'failed', ['no-progress'], true],
      ['unknown-kind', 'essay', { answer: true }, 'refused', [], false],
    ];
    for (const [name, kind, leaves, status, tried, undeclared] of cases) {
      const seen = await mission(name, kind, leaves);
      ctx.recorder.event('mission-deliverable-kind', { name, kind, ...seen });
      if (seen.status !== status || JSON.stringify(seen.tried) !== JSON.stringify(tried) || seen.undeclared !== undeclared)
        return simWorldFailure(`${name}: ${JSON.stringify(seen)}`, `${name}: ${status} · ${tried.join(',')} · undeclared event ${undeclared}`);
    }
    return { ok: true };
  },
}];
