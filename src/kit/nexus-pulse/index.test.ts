import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeNexusPulse } from './index.js';
import { scanDaemonPortSource } from '../../../scripts/ci-daemon-port-gate.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-c1.js';

test('supervisor scene preserves its ID without introducing a daemon port literal', () => {
  const source = readFileSync(join(import.meta.dir, '../../ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-c1.ts'), 'utf8');
  expect(simWorldScenarios[0]?.id).toBe('NEXUS-PORT-31415-PROBE-REST-C1');
  expect(scanDaemonPortSource(source)).toEqual([]);
});

test('each probe records the answering port and never invents one on failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-pulse-'));
  const server = Bun.spawn([process.execPath, '-e', `const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ok:true, bindPort:s.port}) }); console.log(s.port);`], { stdout: 'pipe', stderr: 'pipe' });
  try {
    const reader = server.stdout.getReader();
    const { value } = await reader.read();
    const port = Number(new TextDecoder().decode(value).trim());
    expect(Number.isInteger(port) && port > 0).toBe(true);
    mkdirSync(join(root, 'nexus'), { recursive: true });
    const runtime = join(root, 'nexus', 'runtime.json');
    writeFileSync(runtime, JSON.stringify({ pid: 1, startedAt: '2026-01-01', nexusVersion: '1', phase: 'test', httpPort: port }));
    probeNexusPulse(root); probeNexusPulse(root);
    writeFileSync(runtime, '{broken');
    probeNexusPulse(root);
    const rows = readFileSync(join(root, 'loop-agents/guardian/nexus-probes.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => [row.port, row.status])).toEqual([[port, 'ok'], [port, 'ok'], [null, 'unknown']]);
  } finally { server.kill(); await server.exited; rmSync(root, { recursive: true, force: true }); }
});
