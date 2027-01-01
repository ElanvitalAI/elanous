import { expect, test } from 'bun:test';
import { queueDropFile } from './queue-drop-path.js';

test('queue drop path keeps the existing filename contract', () => {
  expect(queueDropFile('/tmp/lane.queue')).toBe('/tmp/lane.queue.drops.jsonl');
  expect(queueDropFile('')).toBe('.drops.jsonl');
});

test('train handoff loads without initializing the queue drop implementation', () => {
  const handoff = new URL('./upgrade-handoff.ts', import.meta.url).href;
  const drop = new URL('./queue-drop.ts', import.meta.url).href;
  const script = `
    import { plugin } from 'bun';
    plugin({ name: 'deny-heavy-drop', setup(build) {
      build.onLoad({ filter: /queue-drop\\.ts$/ }, () => { throw new Error('heavy queue drop loaded'); });
    }});
    let denied = false;
    try { await import(${JSON.stringify(drop)}); } catch (error) { denied = String(error).includes('heavy queue drop loaded'); }
    if (!denied) throw new Error('import guard did not run');
    await import(${JSON.stringify(handoff)});
  `;
  const child = Bun.spawnSync([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
  expect(child.stderr.toString()).toBe('');
  expect(child.exitCode).toBe(0);
});
