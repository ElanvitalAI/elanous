import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker } from './mission-out.js';
import { readMissionWorkerEvents } from './mission-worker-events.js';
import { testMissionClaim } from './test-mission-claim.js';

test('mission status exposes the same-mission body swap receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-swap-status-'));
  try {
    const store = createMissionOutStore(root);
    const record = store.create({ agent: 'agy', prompt: 'same mission', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
    const calls: Array<{ agent: string; prompt: string; cwd: string; missionId: string }> = [];
    await runMissionOutWorker(root, record.missionId, async (attempt, prompt) => {
      calls.push({ agent: attempt.agent, prompt, cwd: attempt.cwd, missionId: attempt.missionId });
      if (attempt.agent === 'agy') return { code: 1, failureClass: 'timeout-at-handshake', stderr: 'ACP handshake timeout', turns: 0 };
      writeFileSync(attempt.outputPath, 'done');
      return { code: 0 };
    }, { ...testMissionClaim, bodyOrder: first => [first, 'codex', 'claude'] });
    const output: string[] = [];
    const cli = new Command();
    cli.exitOverride();
    registerMissionOutCommand(cli, { stateRoot: () => root, write: line => output.push(line) });
    await cli.parseAsync(['node', 'eln', 'mission', 'status', record.missionId, '--json']);
    expect(JSON.parse(output.at(-1)!)).toMatchObject({ status: 'done', tried: [
      { body: 'agy', class: 'timeout-at-handshake', why: 'ACP handshake timeout' },
      { body: 'codex', class: 'completed', why: 'completed' },
    ] });
    expect(calls.map(c => c.agent)).toEqual(['agy', 'codex']);
    expect(calls[0]!.prompt).toBe(calls[1]!.prompt);
    expect(calls.every(c => c.cwd === root && c.missionId === record.missionId)).toBe(true);
    expect(readMissionWorkerEvents(root, record.missionId).filter(row => row.event.kind === 'tool' && row.event.name === 'body.swapped')).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('exhausted startup candidates preserve the final reason and request human handoff', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-swap-exhausted-'));
  try {
    const store = createMissionOutStore(root);
    const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
    await runMissionOutWorker(root, record.missionId, async attempt => ({ code: 1, stderr: `${attempt.agent} unavailable`, turns: 0 }), { ...testMissionClaim, bodyOrder: first => [first, 'codex', 'claude'] });
    const result = store.read(record.missionId)!;
    expect(result.status).toBe('failed');
    expect(result.error).toContain(`${result.tried!.at(-1)!.body} unavailable`);
    expect(result.error).toContain('human');
    expect(new Set(result.tried!.map(row => row.body)).size).toBe(result.tried!.length);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const turns of [1, undefined]) {
  test(`authentication failure with ${turns === undefined ? 'unknown' : 'one'} turn does not swap`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'mission-swap-turns-'));
    try {
      const store = createMissionOutStore(root);
      const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
      const calls: string[] = [];
      await runMissionOutWorker(root, record.missionId, async attempt => {
        calls.push(attempt.agent);
        return { code: 1, stderr: 'authentication failed', turns };
      }, testMissionClaim);
      expect(calls).toEqual(['agy']);
      expect(store.read(record.missionId)?.status).toBe('failed');
      expect(readMissionWorkerEvents(root, record.missionId).filter(row => row.event.kind === 'tool' && row.event.name === 'body.swapped')).toHaveLength(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('a gatekeeper-held agy start is a start failure and swaps to the next body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-swap-gatekeeper-'));
  try {
    const store = createMissionOutStore(root);
    const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
    const calls: string[] = [];
    await runMissionOutWorker(root, record.missionId, async attempt => {
      calls.push(attempt.agent);
      if (attempt.agent === 'agy') return { code: 1, stderr: 'agy acp unavailable: gatekeeper-held: /opt/homebrew/bin/agy; launch did not respond within 8000ms', turns: 0 };
      writeFileSync(attempt.outputPath, 'done');
      return { code: 0 };
    }, { ...testMissionClaim, bodyOrder: first => [first, 'claude', 'codex'] });
    expect(calls).toEqual(['agy', 'claude']);
    const result = store.read(record.missionId)!;
    expect(result.status).toBe('completed');
    expect(result.tried!.map(row => [row.body, row.class])).toEqual([['agy', 'gatekeeper'], ['claude', 'completed']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
