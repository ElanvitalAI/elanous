// MISSION-AUTO-HARVEST C2 — `eln mission relaunch <id> --agent <other>`: an ended mission runs again on another agent with the same
// prompt, folder and output, through the one `mission run` door (the worker start is the only seam).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';
import { createMissionOutStore, registerMissionOutCommand } from './mission-out.js';

const prompt = `fix the cell\n${contractDocumentBlock({
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'The mission writes its output', security4: 'none', proof: { kind: 'synthetic', ref: 'bun test src/agent-mission/mission-relaunch.test.ts', status: 'exists' } }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Relaunch a running mission', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'A codex 401 mission relaunched on agy', proof: { kind: 'sim', ref: 'supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF', status: 'exists' } }],
})}`;
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); process.exitCode = 0; });

test('relaunch starts the ended mission again on the other agent — same prompt, folder and output · a running one is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-relaunch-')); roots.push(root);
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'mission-relaunch-wt-'))); roots.push(work);
  const store = createMissionOutStore(root);
  const old = store.create({ agent: 'codex', prompt, cwd: work, outputPath: join(work, 'out.md.tmp'), targetOutputPath: join(work, 'out.md') });
  const running = store.create({ agent: 'codex', prompt: 'a different running mission', cwd: work, outputPath: join(work, 'r.md.tmp'), targetOutputPath: join(work, 'r.md') });
  await store.finish(old.missionId, { status: 'failed', error: 'agent exited with code 1: 401 Unauthorized: Could not parse your authentication token' });
  const output: string[] = []; const errors: string[] = []; const started: string[] = [];
  const cli = new Command();
  cli.exitOverride();
  registerMissionOutCommand(cli, { stateRoot: () => root, write: l => output.push(l), error: l => errors.push(l), resolveNexusUrl: () => null,
    startWorker: (_root, id) => { started.push(id); return 4242; } });
  const here = process.cwd();
  await cli.parseAsync(['node', 'eln', 'mission', 'relaunch', old.missionId, '--agent', 'agy', '--json']);
  expect(process.cwd()).toBe(here);
  const out = JSON.parse(output.at(-1)!) as { missionId: string; status: string };
  expect(out.status).toBe('running');
  expect(started).toEqual([out.missionId]);
  const next = store.read(out.missionId)!;
  expect({ agent: next.agent, prompt: next.prompt === prompt, cwd: next.cwd, target: next.targetOutputPath, status: next.status })
    .toEqual({ agent: 'agy', prompt: true, cwd: work, target: join(work, 'out.md'), status: 'running' });
  expect(readFileSync(`${join(work, 'out.md')}.relaunch-${old.missionId}.prompt.md`, 'utf8')).toBe(prompt);
  await cli.parseAsync(['node', 'eln', 'mission', 'relaunch', running.missionId, '--agent', 'agy', '--json']);
  expect(errors.at(-1)).toBe(`미션이 아직 실행 중입니다: ${running.missionId}\n`);
  expect(process.exitCode).toBe(1);
  expect(started).toEqual([out.missionId]);
});
