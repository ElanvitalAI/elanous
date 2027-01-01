import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostInstallCall, HostInstallOutcome } from './rail-desired.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Called under the rail lock, after all ordinary hosts have verified. */
export async function installReservedHosts(options: {
  railDir: string;
  hosts: readonly string[];
  now: Date;
  sha: string;
  env: HostInstallCall['env'];
  install: (call: HostInstallCall) => Promise<HostInstallOutcome>;
  report: (line: string) => void;
}): Promise<void> {
  const dir = join(options.railDir, 'reserved-installs');
  await Promise.all(options.hosts.map(async host => {
    const file = join(dir, encodeURIComponent(host) + '.json');
    try {
      const now = options.now.getTime();
      if (!Number.isFinite(now)) throw new Error('invalid clock');
      let last: number | undefined;
      try {
        const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('invalid attempt record');
        last = value;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (last !== undefined && now - last < DAY_MS) return;
      mkdirSync(dir, { recursive: true });
      // Record the attempt first: interruption must not repeat an in-flight install.
      writeFileSync(file, JSON.stringify(now), { mode: 0o600 });
      const result = await options.install({ host, sha: options.sha, env: options.env, preserveServices: true });
      if (!result.ok || result.installedSha !== options.sha) throw new Error(result.detail || 'install not verified');
      options.report(`reserved ${host}: installed ${options.sha}`);
    } catch (error) {
      options.report(`reserved ${host}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
}
