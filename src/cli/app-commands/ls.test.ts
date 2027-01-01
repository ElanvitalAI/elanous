import { afterEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { registerList } from './ls.js';

const root = mkdtempSync(join(tmpdir(), 'app-ls-'));
const originalUrl = process.env.ELANOUS_NEXUS_URL;
afterEach(() => { resetElanousConfigDir(); process.exitCode = 0; if (originalUrl === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = originalUrl; });
test('list shows observed health time and restart count without changing JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-ls-health-'));
  setElanousConfigDir(dir); writeFileSync(join(dir, 'acp-token'), 'fixture');
  const body = { apps: [
    { title: 'A', kind: 'service', state: 'failing', changedAt: '2026-01-01T12:00:00.000Z', liveVersion: 'v1', address: null, runtimeLocation: null },
    { title: 'B', kind: 'service', state: 'live', changedAt: '2026-01-01T12:01:00.000Z', restartsToday: 1, liveVersion: 'v1', address: null, runtimeLocation: null },
  ] };
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json(body) });
  const lines: string[] = []; const log = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  process.env.ELANOUS_NEXUS_URL = `http://127.0.0.1:${server.port}`;
  const run = async (args: string[]) => { const program = new Command(); registerList(program); await program.parseAsync(['ls', ...args], { from: 'user' }); };
  try {
    await run([]);
    expect(lines[1]).toContain('Problem detected');
    expect(lines[1]).toContain('2026-01-01T12:00:00.000Z');
    expect(lines[2]).toContain('Live · restarted 1 time');
    expect(lines[2]).toContain('2026-01-01T12:01:00.000Z');
    lines.length = 0; await run(['--json']); expect(lines).toEqual([JSON.stringify(body)]);
  } finally { console.log = log; server.stop(true); rmSync(dir, { recursive: true, force: true }); }
});

test('list prints JSON and fails closed for malformed or failed responses', async () => {
  setElanousConfigDir(root); writeFileSync(join(root, 'acp-token'), 'fixture');
  let reply = '{"apps":[]}'; let status = 200;
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(reply, { status }) });
  const lines: string[] = []; const errors: string[] = [];
  const log = console.log, error = console.error;
  console.log = (...args) => { lines.push(args.join(' ')); }; console.error = (...args) => { errors.push(args.join(' ')); };
  process.env.ELANOUS_NEXUS_URL = `http://127.0.0.1:${server.port}`;
  const run = async () => { const program = new Command(); registerList(program); await program.parseAsync(['ls', '--json'], { from: 'user' }); };
  try {
    await run(); expect(lines).toEqual(['{"apps":[]}']); expect(process.exitCode || 0).toBe(0);
    reply = '{broken'; await run(); expect(process.exitCode).toBe(1); expect(errors.at(-1)).toContain('invalid server answer');
    process.exitCode = 0; reply = '{}'; await run(); expect(process.exitCode).toBe(1);
    process.exitCode = 0; status = 503; await run(); expect(process.exitCode).toBe(1); expect(errors.at(-1)).toContain('503');
  } finally { console.log = log; console.error = error; server.stop(true); rmSync(root, { recursive: true, force: true }); }
});
