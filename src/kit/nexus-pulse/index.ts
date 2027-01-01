// One observation per Guardian pulse. The health response identifies the listener, not a configured port.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readNexusRuntimeAt } from '../../nexus/runtime.js';

export function probeNexusPulse(root: string, now = new Date()): void {
  const runtime = readNexusRuntimeAt(join(root, 'nexus', 'runtime.json'));
  const port = runtime?.httpPort;
  let actualPort: number | null = null;
  let status = 'unknown';
  if (Number.isInteger(port) && port! > 0 && port! <= 65535) {
    const host = !runtime?.httpHost || runtime.httpHost === '0.0.0.0' || runtime.httpHost === '::' ? '127.0.0.1' : runtime.httpHost;
    const address = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    const result = spawnSync('curl', ['--silent', '--show-error', '--fail', '--max-time', '2', `http://${address}:${port}/v1/health`], { encoding: 'utf8', timeout: 3000 });
    if (!result.error && result.status === 0) {
      try {
        const health = JSON.parse(result.stdout) as { ok?: unknown; bindPort?: unknown };
        if (health.ok === true && Number.isInteger(health.bindPort) && (health.bindPort as number) > 0 && (health.bindPort as number) <= 65535 && health.bindPort === port) {
          actualPort = health.bindPort as number;
          status = 'ok';
        }
      } catch { /* An invalid response is not a measurement. */ }
    }
  }
  const dir = join(root, 'loop-agents', 'guardian');
  mkdirSync(dir, { recursive: true });
  // Only reported hands can be measured; missing or malformed reports are unknown, not zero.
  let sshFallbacks: number | null = null;
  try {
    const reports = join(root, 'hq-binding', 'hand-reads');
    const files = readdirSync(reports).filter(name => name.endsWith('.json'));
    if (files.length) {
      const counts = files.map(name => JSON.parse(readFileSync(join(reports, name), 'utf8')).sshFallbacks);
      if (counts.every(n => Number.isSafeInteger(n) && n >= 0)) {
        const total = counts.reduce((a, b) => a + b, 0);
        if (Number.isSafeInteger(total)) sshFallbacks = total;
      }
    }
  } catch { /* No complete observation. */ }
  const sshFallbackKpi = sshFallbacks === null ? 'unknown' : sshFallbacks === 0 ? 'met' : 'missed';
  appendFileSync(join(dir, 'nexus-probes.jsonl'), JSON.stringify({ at: now.toISOString(), port: actualPort, status, sshFallbacks, sshFallbackKpi }) + '\n');
}
