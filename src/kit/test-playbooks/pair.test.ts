import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPlaybookPair } from './pair.js';
import type { PlaybookRunner } from './runner.js';

describe('runPlaybookPair', () => {
  test('runs both free systems with one commit and writes one pair record', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'playbook-pair-'));
    const calls: Array<{ machine: string; commit?: string }> = [];
    const fake = {
      listMachines: () => [
        { id: 'mac-1', kind: 'mac', free: true },
        { id: 'win-1', kind: 'windows', free: true },
      ],
      run: async (_playbook: string, options: { machine: string; commit?: string }) => {
        calls.push({ machine: options.machine, commit: options.commit });
        return { id: `run-${options.machine}`, state: 'passed', commit: options.commit };
      },
      show: (id: string) => ({ steps: [{ step: 'open', state: id.endsWith('mac-1') ? 'passed' : 'passed' }] }),
    };
    try {
      const record = await runPlaybookPair(fake as unknown as PlaybookRunner, 'chat-first-answer', { commit: 'abc123', stateRoot });
      expect(calls).toEqual([
        { machine: 'mac-1', commit: 'abc123' },
        { machine: 'win-1', commit: 'abc123' },
      ]);
      expect(record.runs).toEqual({ mac: 'run-mac-1', windows: 'run-win-1' });
      expect(record.steps).toEqual([{ step: 'open', mac: 'passed', windows: 'passed' }]);
      expect(record.verdict).toBe('pass');
      expect(JSON.parse(readFileSync(record.path, 'utf8')).runs).toEqual(record.runs);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });

  test('does not start either system when one free system is missing', async () => {
    let starts = 0;
    const fake = {
      listMachines: () => [{ id: 'mac-1', kind: 'mac', free: true }],
      run: async () => { starts += 1; return { id: 'unexpected', state: 'passed', commit: 'abc123' }; },
      show: () => ({ steps: [] }),
    };
    await expect(runPlaybookPair(fake as unknown as PlaybookRunner, 'chat-first-answer', { commit: 'abc123' })).rejects.toThrow('no machine was reserved');
    expect(starts).toBe(0);
  });
});
