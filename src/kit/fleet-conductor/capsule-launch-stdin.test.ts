import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy } from './graph-nodes.js';
import { sshArgvFor } from './index.js';

const nodes = await Bun.file(new URL('./graph-nodes.ts', import.meta.url)).text();

test('SSH keeps -n without input and drops it when sending stdin', () => {
  const argv = ['ssh', '-n', '-o', 'BatchMode=yes'];
  expect(sshArgvFor(argv, false)).toEqual(['ssh', '-n', '-o', 'BatchMode=yes']);
  expect(sshArgvFor(argv, true)).toEqual(['ssh', '-o', 'BatchMode=yes']);
});

// FLEET-DIED-PRELAUNCH-NO-HOLD (review #43752): the REAL live port `liveDeps(…).ports.readBatch` runs — only the ssh hop is replaced
// (placement.ssh_argv → a local script that runs the remote command in bash under a fake remote HOME). Every case: what the port
// returns, and the remote shell's exit 0 (a non-zero status would read as «still running» and hold the host for 180 min).
const readIn = (setup: (work: string) => void) => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-read-'));
  try {
    const home = join(root, 'home');
    const id = 'fc-202612070615-6203';
    const work = join(home, 'fleet-work', id);
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'goals.json'), '[]');
    setup(work);
    const hop = join(root, 'fake-ssh');
    const rcFile = join(root, 'remote.rc');
    // argv = [host, command] — the command runs under the fake HOME; its exit status is recorded and passed through
    writeFileSync(hop, `#!/bin/bash\nHOME='${home}' bash -c "$2"; rc=$?; echo $rc > '${rcFile}'; exit $rc\n`);
    chmodSync(hop, 0o755);
    const policy = loadFleetConductorPolicy();
    const port = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never,
      { policy: { ...policy, placement: { ...policy.placement, sshArgv: [hop] } } }).ports;
    const value = port.readBatch('hand-a', id);
    return { value, rc: readFileSync(rcFile, 'utf8').trim() };
  } finally { rmSync(root, { recursive: true, force: true }); }
};

test('no pid · no output · no receipt · no process (the 12-07 dead launches) reads as a pre-launch death, exit 0', () => {
  expect(readIn(() => {})).toEqual({ value: { died: 'prelaunch' }, rc: '0' });
});

test('an empty batch.out without a pid is still a pre-launch death', () => {
  expect(readIn(work => writeFileSync(join(work, 'batch.out'), ''))).toEqual({ value: { died: 'prelaunch' }, rc: '0' });
});

test('a dead batch.pid without batch.err reads as a run that died (no prelaunch marker), exit 0', () => {
  expect(readIn(work => writeFileSync(join(work, 'batch.pid'), '999999\n'))).toEqual({ value: { died: 'batch process gone' }, rc: '0' });
});

test('a dead batch.pid keeps the tail of batch.err', () => {
  expect(readIn(work => { writeFileSync(join(work, 'batch.pid'), '999999\n'); writeFileSync(join(work, 'batch.err'), 'boom'); }))
    .toEqual({ value: { died: expect.stringMatching(/^boom\nlast word \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) }, rc: '0' });
});

test('a finished batch prints its exit line and output', () => {
  expect(readIn(work => { writeFileSync(join(work, 'batch.rc'), '0\n'); writeFileSync(join(work, 'batch.out'), '{"envelopes":[]}'); }))
    .toEqual({ value: '{"envelopes":[]}', rc: '0' });
});

test('capsule launch checks for a nonempty batch.pid after running stdin', () => {
  expect(nodes).toContain('remote(host, `bash -l -s && test -s ${remoteHomePath(`${work}/batch.pid`)}`, pl.launchTimeoutSec, put + script)');
});
