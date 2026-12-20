// HQ-ACP-RELAY — the one launchctl runner of the relay agent (kept apart from the plist builder, which names the elanous entry).
import { spawnSync } from 'node:child_process';

export function runLaunchctl(args: string[], timeout = 15_000): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('launchctl', args, { encoding: 'utf8', timeout });
  // stdout whole (bounded at 256 KiB): `launchctl print` puts the job's environment block mid-output — a tail slice could cut it away
  return { status: r.status, stdout: (r.stdout ?? '').slice(0, 256 * 1024), stderr: (r.stderr ?? '').slice(-200) };
}
