import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-chat-terminal-widget.js';

test('Approves a running terminal session in chat, records its artifacts, and focuses Workbench only on click', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'chat-terminal-'));
  const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (_name: string, data: { name: string; ok: boolean; observed: unknown }) => checks.push(data) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(checks.map(({ name, ok }) => [name, ok])).toEqual([
      ['Running', true], ['live tail and command', true], ['Waiting for approval', true],
      ['updated live tail', true], ['approval enabled', true], ['approval request', true],
      ['Done', true], ['completed command summary', true], ['recording and artifact', true],
      ['focus only on click', true],
    ]);
    const observed = Object.fromEntries(checks.map(check => [check.name, check.observed]));
    expect(observed.Running).toMatchObject({ state: 'running', session: 'pty-234', focus: 0 });
    expect(observed['Waiting for approval']).toMatchObject({ state: 'needs-approval', session: 'pty-234', focus: 0 });
    expect(observed.Done).toMatchObject({ state: 'done', session: 'pty-234', focus: 0 });
    expect(observed['live tail and command']).toContain('building project');
    expect(observed['live tail and command']).toContain('bun test widget.test.ts');
    expect(observed['updated live tail']).toContain('waiting for review');
    expect(observed['approval request']).toEqual([{ path: '/v1/decisions/decision-1/decide', body: '{"choice":"approve"}' }]);
    expect(observed['completed command summary']).toContain('Ran 1 command');
    expect(observed['recording and artifact']).toContain('Recording · run.cast');
    expect(observed['recording and artifact']).toContain('report.txt');
    expect(observed['focus only on click']).toEqual([{ sessionId: 'pty-234' }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
