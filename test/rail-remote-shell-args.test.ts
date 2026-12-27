import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphFile } from '../src/graph-v2/graph-document.js';

for (const platform of ['launchctl', 'systemctl'] as const) {
  test(`rail remote ${platform} passes intact shell arguments`, () => {
    const root = mkdtempSync(join(tmpdir(), 'rail-remote-'));
    try {
      const bin = join(root, 'bin'); mkdirSync(bin);
      const stub = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      // Emulate ssh's remote shell, without contacting or restarting any host.
      stub('ssh', 'shift; shift; shift; shift; shift; shift; if [ "$PLATFORM" = systemctl ]; then exec /bin/bash -c \'command() { if [ "$1" = -v ] && [ "$2" = launchctl ]; then return 1; fi; builtin command "$@"; }; eval "$1"\' remote "$1"; else exec /bin/sh -c "$1"; fi');
      stub('bash', 'printf "bash:<%s>:<%s>\\n" "$1" "$2" >> "$CALLS"; [ "$1" = -lc ] && [ "$#" = 2 ] || exit 91; exec /bin/bash -c "$2"');
      stub('eln', 'printf "eln:<%s>\\n" "$*" >> "$CALLS"; if [ "$1" = --version ]; then echo "elanous version abc123"; fi');
      if (platform === 'launchctl') stub('launchctl', 'printf "launchctl:<%s>:<%s>:<%s>\\n" "$1" "$2" "$3" >> "$CALLS"; [ "$#" = 3 ] && [ "$3" = "gui/$(id -u)/dev.elanous.els" ]');
      else stub('systemctl', 'printf "systemctl:<%s>\\n" "$*" >> "$CALLS"; exit 0');
      const graph = readGraphFile(join(import.meta.dir, '../graphs/ops/rail.yaml'));
      const command = graph.nodes.find((node: { node_id: string }) => node.node_id === 'els-restart').input.run;
      const calls = join(root, 'calls');
      const result = Bun.spawnSync(['/bin/bash', '-c', command], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, OPS_STATE_ROOT: root, RAIL_HOSTS: 'remote-test', CALLS: calls, PLATFORM: platform }, stdout: 'pipe', stderr: 'pipe' });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      const log = readFileSync(calls, 'utf8');
      expect(log).toContain('bash:<-lc>:<eln --version>');
      expect(log).toContain('bash:<-lc>:<eln side refresh>');
      expect(log).toContain('eln:<side refresh>');
      if (platform === 'launchctl') expect(log).toContain(`launchctl:<kickstart>:<-k>:<gui/${process.getuid!()}/dev.elanous.els>`);
      else expect(log).toContain('systemctl:<--user restart dev.elanous.els.service>');
      expect(result.stdout.toString()).toContain('restarted=1');
      // Mutation: backslash-escaped quotes inside the single-quoted SSH command
      // must break the real remote shell invocation, not silently pass this test.
      const mutant = command.replace(/('if command -v launchctl[^\n]*fi')/, (remote: string) => remote.replaceAll('"', '\\"'));
      expect(mutant).not.toBe(command);
      const broken = Bun.spawnSync(['/bin/bash', '-c', mutant], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, OPS_STATE_ROOT: root, RAIL_HOSTS: 'remote-test', ELS_REFRESH_FORCE: '1', CALLS: calls, PLATFORM: platform }, stdout: 'pipe', stderr: 'pipe' });
      expect(broken.exitCode).not.toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
