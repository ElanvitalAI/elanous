import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { collectChild } from './subagent-overflow-ssh.js';

for (const stream of ['stdin', 'stdout', 'stderr'] as const) {
  test(`SSH ${stream} failure rejects and stops the child`, async () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      signals: [] as string[],
      kill(signal: string) { this.signals.push(signal); return true; },
    });
    const result = collectChild(child as unknown as ChildProcess, 'envelope', {
      timeoutMs: 1000, capBytes: 1024, controlStdin: true,
    });
    child[stream].emit('error', new Error('injected failure'));
    child.emit('close', 0);
    await expect(result).rejects.toThrow(`child ${stream} error: injected failure`);
    expect(child.signals).toEqual(['SIGTERM']);
  });
}
