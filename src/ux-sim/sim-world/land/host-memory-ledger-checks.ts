// HOST-MEMORY-LEDGER-CHECKS — landing and pregate checks take their memory from the ledger that fleet bodies, missions and hands use.
// Real: check-box.sh, the desk's launch script, the ssh call of the land check, the ledger file and its lock. Synthetic: the Linux parts (check-memory-box), the server's memory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileSlotPorts, keepHostBodySeats, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { HAND_SEAT_FULL } from '../../../kit/hand-spawn/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { host } from './check-memory-box.js';

const REPO = resolve(import.meta.dir, '../../../..'), SIZES = { 'child-harness': 3, check: 14 };

/** A server of 40 GB with its own ledger: 10 stay for the system, 14 for a type check, 16 for bodies and checks. */
function server(root: string, eln: 'answers' | 'old') {
  const h = host(root, 40, false), dir = join(root, '.cache/elanous-tsc-slots'), bin = join(root, '.local/share/elanous/bin');
  mkdirSync(dir, { recursive: true }); mkdirSync(bin, { recursive: true });
  const slots = { ...loadTscRadiusPolicy().slots, dir }, ports = { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: 40, availableGb: 40 }) };
  // the installed eln of that server: this tree's answer on the scene's ledger and memory, with a short wait
  writeFileSync(join(root, 'seat.ts'), `import { checkSeatRefusal } from ${JSON.stringify(join(REPO, 'src/worker/body-seat.ts'))}; import { fileSlotPorts, loadTscRadiusPolicy } from ${JSON.stringify(join(REPO, 'src/kit/tsc-radius/live.ts'))};
const v = n => process.argv[process.argv.indexOf(n) + 1]; const slots = { ...loadTscRadiusPolicy().slots, dir: ${JSON.stringify(dir)} };
const why = await checkSeatRefusal({ owner: v('--owner'), kind: 'land', mb: Number(v('--mb')), pid: Number(v('--pid')), waitMs: Math.min(300, Number(v('--wait-sec')) * 1000), tickMs: 50 }, process.env, { slots, ports: { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: 40, availableGb: 40 }) } });
if (why) { console.log(why); process.exit(${HAND_SEAT_FULL}); }`);
  writeFileSync(join(bin, 'eln'), `#!/bin/sh\n${eln === 'answers' ? `exec ${process.execPath} ${join(root, 'seat.ts')} "$@"` : 'exit 1'}\n`); chmodSync(join(bin, 'eln'), 0o755);
  const full = () => ports.write([{ id: 'b', pid: process.pid, kind: 'body:child-harness', gb: 15, startedAt: Date.now(), owner: 'batch:1' }]);
  return { ...h, ports, full, on: (yes = true) => keepHostBodySeats(yes ? SIZES : null, dir), rows: `grep -o '"kind":"[a-z:-]*","gb":[0-9.]*' '${join(dir, 'ledger.json')}' 2>/dev/null` };
}
const OK = "printf '\\n__GATE_REMOTE_RC=0\\n' >&2";

const scene = (id: string, title: string, run: (root: (n: string) => string) => Promise<void>): SimWorldScenario => ({ id, title,
  async run({ universeRoot }) { try { await run(n => join(universeRoot, n)); return { ok: true }; } catch (e) { return simWorldFailure(String(e), 'a check did not follow the memory ledger'); } } });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('HOST-MEMORY-LEDGER-CHECKS', 'A landing check and a pregate check hold a seat while they run and none after; on a full server neither starts, and the caller asks another server', async root => {
    const h = server(root('a'), 'answers'); h.on();
    const during = h.land(h.rows);
    assert.deepEqual([during.status, during.stdout.trim()], [0, '"kind":"check:land","gb":4']);
    h.ports.write(h.ports.read().filter(r => h.ports.alive(r.pid)));
    assert.equal(h.ports.read().length, 0);
    assert.equal((await h.desk(`[ -n "$(${h.rows})" ] || exit 9; ${OK}`)).kind, 'ran');
    h.full();
    const full = h.land('echo started');
    assert.deepEqual([full.status, full.stdout, /^CHECK_BOX_MEMORY no seat on this server: .*ledger full/mu.test(full.stderr)], [125, '', true]);
    const desk = await h.desk(`echo started; ${OK}`);
    assert.deepEqual([desk.kind, desk.kind === 'infra' && desk.stage], ['infra', 'memory']);
  }),
  scene('HOST-MEMORY-LEDGER-CHECKS-AS-BEFORE', 'Where the seats are off, or the server has an older eln, a check starts as before', async root => {
    const off = server(root('off'), 'answers'); off.on(false); off.full();
    assert.deepEqual([off.land('echo started').stdout, off.land('exit 7').status], ['started\n', 7]);
    const old = server(root('old'), 'old'); old.on(); old.full();
    assert.equal(old.land('echo started').stdout, 'started\n');
    const direct = spawnSync('sh', [join(REPO, 'scripts/land/check-box.sh'), '24', '16', 'echo', 'ok'], {
      env: { ...process.env, HOME: root('old'), ELN_BOX_ROOT: root('old'), PATH: `${root('old')}/bin:${process.env.PATH}` }, encoding: 'utf8',
    });
    assert.deepEqual([direct.status, direct.stdout], [0, 'ok\n']);
  }),
];
