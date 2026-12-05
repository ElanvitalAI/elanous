import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { probeHost } from './hosts.js';

// Run the actual remote command through a local shell with deterministic system-command fixtures.
function probe(mem: string, disk: string) {
  const ssh = ((_cmd: string, args: string[]) => {
    const setup = `sysctl() { if [ "$2" = hw.ncpu ]; then echo 8; else echo '{ 1.25 2 3 }'; fi; }
cat() { return 1; }
awk() { case "$*" in *meminfo*) printf '%s' '${mem}';; *) command awk "$@";; esac; }
df() { printf 'Filesystem 1024-blocks Used Available Capacity Mounted\nfixture 50000000 1000 ${disk} 1%% /\n'; }
`;
    return spawnSync('sh', ['-c', setup + args[args.length - 1]], { encoding: 'utf8' });
  }) as typeof spawnSync;
  return probeHost('test-remote-not-local', { ssh, tailnetPresence: () => 'unknown' });
}

test('SSH probe keeps disk in its own field when RAM prints nothing', () => {
  expect(probe('', '1024')).toMatchObject({ reachable: true, ncpu: 8, load1: 1.25, memAvailGb: null, diskFreeMb: 1 });
  expect(probe('', 'bad')).toMatchObject({ reachable: true, memAvailGb: null, diskFreeMb: null });
  expect(probe('1048576', '2048')).toMatchObject({ reachable: true, memAvailGb: 1, diskFreeMb: 2 });
});
