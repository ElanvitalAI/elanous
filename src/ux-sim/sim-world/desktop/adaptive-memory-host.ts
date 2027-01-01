// Outside-device fakes for the real carrier shell and pressure watcher.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CarrierSh } from '../../../land-graph/win-scenario-prlctl-transport.js';

export function adaptiveMemoryHost(root: string) {
  const bin = join(root, 'bin');
  const lock = join(root, 'lock');
  mkdirSync(bin, { recursive: true });
  const script = (name: string, body: string) => {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };
  script('memory_pressure', 'printf "System-wide memory free percentage: "; cat "$SIM_ADAPTIVE_ROOT/free"; echo %');
  script('sysctl', 'printf "total = 64.00M  used = "; cat "$SIM_ADAPTIVE_ROOT/swap"; echo "M  free = 40.00M"');
  script('prlctl', 'printf "%s\\n" "$*" >> "$SIM_ADAPTIVE_ROOT/prlctl-calls"');
  writeFileSync(join(root, 'free'), '85');
  writeFileSync(join(root, 'swap'), '1.00');
  writeFileSync(join(root, 'prlctl-calls'), '');
  const sh: CarrierSh = cmd => {
    const proc = spawnSync('sh', ['-c', cmd.replaceAll('/tmp/elanous-prl-adaptive-memory.lock', lock)], {
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SIM_ADAPTIVE_ROOT: root },
    });
    return { status: proc.error ? null : proc.status, stdout: proc.stdout ?? '' };
  };
  return {
    sh,
    free: (value: string) => writeFileSync(join(root, 'free'), value),
    swap: (value: string) => writeFileSync(join(root, 'swap'), value),
    calls: () => existsSync(join(root, 'prlctl-calls')) ? readFileSync(join(root, 'prlctl-calls'), 'utf8') : '',
    lock,
  };
}
