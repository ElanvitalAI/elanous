import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { stopAppProcess } from './app-service-stop.js';

test('concurrent stops both wait for the process to finish its graceful shutdown', async () => {
  const child = spawn(process.execPath, ['-e', `
    process.on('SIGTERM', () => setTimeout(() => process.exit(0), 150));
    console.log('ready');
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout!.once('data', () => resolve());
      child.once('error', reject);
      child.once('exit', () => reject(new Error('child exited before ready')));
    });
    const first = stopAppProcess(child);
    const second = stopAppProcess(child);
    await second;
    expect(child.exitCode).toBe(0);
    await first;
    expect(child.exitCode).toBe(0);
    expect(child.signalCode).toBeNull();
    await stopAppProcess(child);
    expect(child.exitCode).toBe(0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

test('a process that ignores termination is killed before stop resolves', async () => {
  const child = spawn(process.execPath, ['-e', `
    process.on('SIGTERM', () => {});
    console.log('ready');
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout!.once('data', () => resolve());
      child.once('error', reject);
      child.once('exit', () => reject(new Error('child exited before ready')));
    });
    await stopAppProcess(child);
    expect(child.signalCode).toBe('SIGKILL');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});
