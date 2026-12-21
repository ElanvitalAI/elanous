#!/usr/bin/env bun
// DR-FAILOVER-DOOR test fixture — runs the real door entry in its OWN process against a fake control host (review r4: «separate
// processes»). Not a test file (no .test.ts suffix): src/hq/dr-failover-door.test.ts spawns it.
//   DOOR_HOME=<dir> [DOOR_HOLD_MS=<ms>] [DR_FAILOVER_CONFIRM=…] bun src/hq/dr-failover-door.test-fixture.ts <door argv…>
// The fake: tailscale/curl say the HQ is dead, the VM is TERMINATED, the card door answers ok. Every probe/start is appended to
// <home>/calls.jsonl (one line per call · shared by all processes). DOOR_HOLD_MS delays the telegram send, i.e. holds the door lock
// inside the action so racing processes really overlap. The last stdout line is «rc=<n>».
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drFailoverDoorMain, type DoorPorts } from './dr-failover-door.js';

const home = process.env.DOOR_HOME;
if (!home) { console.log('rc=2'); process.exit(2); }
const hold = Number(process.env.DOOR_HOLD_MS ?? 0);
const record = (argv: string[]) => appendFileSync(join(home, 'calls.jsonl'), `${JSON.stringify({ pid: process.pid, argv })}\n`);
const ports: DoorPorts = {
  now: () => Math.floor(Date.now() / 1000),
  home,
  env: process.env,
  readText: (path) => readFileSync(path, 'utf8'),
  send: async () => { if (hold > 0) await Bun.sleep(hold); return { sent: true }; },
  run: (cmd, args) => {
    record([cmd, ...args]);
    if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example' }), stderr: '' };
    if (cmd === 'tailscale' && args[0] === 'ping') return { status: 1, stdout: '', stderr: 'ping "x" timed out' };
    if (cmd === 'curl') return { status: 28, stdout: '000', stderr: '' };
    if (cmd === 'gcloud' && args[2] === 'describe') return { status: 0, stdout: 'TERMINATED\n', stderr: '' };
    if (cmd === 'gcloud' && args[2] === 'start') return { status: 0, stdout: '', stderr: '' };
    if (cmd === 'python3') return { status: 0, stdout: JSON.stringify({ ok: true, messageId: 1 }), stderr: '' };
    return { status: 1, stdout: '', stderr: 'unexpected' };
  },
};
const rc = await drFailoverDoorMain([...process.argv.slice(2), '--config-dir', join(home, 'cfg')], ports, console.log);
console.log(`rc=${rc}`);
process.exit(rc);
