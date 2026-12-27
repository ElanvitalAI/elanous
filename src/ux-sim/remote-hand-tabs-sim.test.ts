// REMOTE-HAND-TABS (대표 11-29 16:3x «증설분은 전부 원격 탭 · HND 공간에 원격 탭을 같이») — sim edges for the hand door:
// ① HQ under local_max → local tab · at local_max → the first remote host under remote_max · every host full → skipped
// ② a renamed hand whose tab still runs under its old name is live (no duplicate tab) — the 11-29 16:2x HAND-03~16 shape
// ③ a hand row bound to another host is never reopened here ④ the pool sees a remote pane by its cwd and an old-name pane
// under its new name ⑤ wake: a remote eln seat is typed into (its TUI watches its own host's inbox) ⑥ the remote kit's
// wrapper · command · registry target ⑦ the closer is `els pane close`. Expected values are literals (rule 11).
import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickBurstHands } from '../kit/seat-area/contract.js';
import { loadSeatRoles } from '../kit/seat-area/index.js';
import { burstActuatorPolicyPath, parseBurstActuatorPolicy } from '../loops/op-pulse-burst-actuate.js';
import { paneSeatOf, paneStatesOf } from '../seat/hand-pool-live.js';
import { openRemoteHand, remoteHandCommand, remoteHandWrapper, remoteTargetOf } from '../kit/remote-hand/index.js';
import { shellExecsAgent } from '../els/pane-seat-identity.js';
import { bindRemoteSeatRow, wakeRecipient } from '../loops/msg-wake.js';

const policy = loadSeatRoles();
const spaces = [{ name: 'HND', id: 'w-hnd' }];
const row = (address: string, extra: Record<string, unknown> = {}) => ({ address, host: 'local', wake: 'els', ...extra });
const place = { localMax: 2, remoteHosts: ['hostb', 'hostc'], remoteMax: 1 };

test('① placement: local under local_max, then hostb, then hostc, then skipped', () => {
  const bindings = [row('HAND-01')];
  const live = [{ seat: 'HAND-01', address: 'w-hnd/t1/p1', kind: 'eln' }];
  const r = pickBurstHands({ bindings, policy, live, taken: new Set(['HAND-01']), workspaces: spaces, count: 4, placement: place });
  expect(r.picks).toEqual([
    { seat: 'HAND-02', ws: 'w-hnd', mint: true },
    { seat: 'HAND-03', ws: 'w-hnd', mint: true, host: 'hostb' },
    { seat: 'HAND-04', ws: 'w-hnd', mint: true, host: 'hostc' },
  ]);
  expect(r.skipped).toEqual(['placement full (local_max · every remote host at remote_max)']);
  // no placement in the policy = the old local-only door
  expect(pickBurstHands({ bindings, policy, live, taken: new Set(['HAND-01']), workspaces: spaces, count: 1 }).picks).toEqual([{ seat: 'HAND-02', ws: 'w-hnd', mint: true }]);
});

test('② a renamed hand running under its old name is live — no second tab, counted against local_max', () => {
  const bindings = [row('HAND-03', { aliases: ['OLD-A'] }), row('HAND-04', { aliases: ['OLD-B'] })];
  const live = [{ seat: 'OLD-A', address: 'w-hnd/t3/p3', kind: 'eln' }, { seat: 'OLD-B', address: 'w-hnd/t4/p4', kind: 'eln' }];
  const r = pickBurstHands({ bindings, policy, live, taken: new Set(['HAND-03', 'HAND-04', 'OLD-A', 'OLD-B']), workspaces: spaces, count: 1, placement: place });
  expect(r.picks).toEqual([{ seat: 'HAND-01', ws: 'w-hnd', mint: true, host: 'hostb' }]);
});

test('③ a hand row bound to another host is that host\'s hand — never reopened here, counted for that host', () => {
  const bindings = [row('HAND-01'), row('HAND-02'), { address: 'HAND-03', host: 'hostb', wake: 'els', target: 'els:w9/t9/p9' }];
  const live = [{ seat: 'HAND-01', address: 'w-hnd/t1/p1' }, { seat: 'HAND-02', address: 'w-hnd/t2/p2' }];
  const r = pickBurstHands({ bindings, policy, live, taken: new Set(['HAND-01', 'HAND-02', 'HAND-03']), workspaces: spaces, count: 1, placement: place });
  expect(r.picks).toEqual([{ seat: 'HAND-04', ws: 'w-hnd', mint: true, host: 'hostc' }]);
});

test('④ the pool: a remote pane by its cwd · an old-name pane under its new name', () => {
  expect(paneSeatOf({ seat: null, cwd: '/Users/x/hq/seats/HAND-17' })).toBe('HAND-17');
  expect(paneSeatOf({ cwd: '/tmp/work' })).toBeUndefined();
  const panes = paneStatesOf([
    { seat: 'OLD-C', status: { state: 'IDLE', since: 10 } },
    { seat: null, cwd: '/Users/x/hq/seats/HAND-17', status: { state: 'WORKING', since: 20 } },
  ], new Map([['OLD-C', 'HAND-09']]));
  expect([...panes.entries()]).toEqual([['HAND-09', { state: 'IDLE', since: 10 }], ['HAND-17', { state: 'WORKING', since: 20 }]]);
});

test('⑤ wake: a remote eln seat is typed into; a local eln seat is left to its own mail watch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-hand-wake-'));
  try {
    const registryPath = join(dir, 'seat-registry.json');
    bindRemoteSeatRow('HAND-17', 'hostb', 'els:w6/t6/p6', { registryPath });
    const reg = JSON.parse(readFileSync(registryPath, 'utf8'));
    expect(reg.seats).toEqual([{ address: 'HAND-17', host: 'hostb', target: 'els:w6/t6/p6', wake: 'els', replyBody: 'agent', optIn: true, runtime: 'eln' }]);
    const requests: Array<{ host: string; op: string }> = [];
    const remote = await wakeRecipient('HAND-17', 7, { from: 'OP', kind: 'request' }, {
      registryPath, seatStateRoot: dir, live: true, localHostAliases: [],
      elsRequestForHost: async (host, r) => {
        requests.push({ host, op: r.op });
        if (r.op === 'ls') return { exitCode: 0, message: JSON.stringify({ panes: [{ address: 'w6/t6/p6', pane: 'p6' }] }) };
        if (r.op === 'status') return { exitCode: 0, message: JSON.stringify({ state: 'idle', inputEmpty: true }) };
        return { exitCode: 0, message: 'delivered · turn started' };
      },
    } as Parameters<typeof wakeRecipient>[3]);
    expect(remote.result).not.toBe('eln-mail-watch');
    expect(requests.map((r) => `${r.host} ${r.op}`)).toContain('hostb send-verified');
    bindRemoteSeatRow('HAND-18', 'local', 'els:w1/t1/p1', { registryPath });
    const local = await wakeRecipient('HAND-18', 8, { from: 'OP', kind: 'request' }, { registryPath, seatStateRoot: dir, live: true } as Parameters<typeof wakeRecipient>[3]);
    expect(local.result).toBe('eln-mail-watch');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('⑥ remote kit: wrapper routes the federation verbs to HQ · tab command · registry target · one open', () => {
  const timeoutSec = parseBurstActuatorPolicy(readFileSync(burstActuatorPolicyPath(), 'utf8')).lanes.hands.timeoutSec!;
  const w = remoteHandWrapper('hqhost', 'HAND-17', '/Users/x/hq/seats');
  expect(w.startsWith('#!/usr/bin/env bash\n')).toBe(true);
  expect(w).toContain('  msg|work|release|checklist|fed|steward) ;;');
  expect(w).toContain('SEAT=HAND-17\n');
  expect(w).toContain('mkdir -p /Users/x/hq/seats/$SEAT && cd /Users/x/hq/seats/$SEAT && ELANOUS_TRACK=$SEAT');
  expect(w).toContain(`else printf '%s' hqhost; fi`);
  expect(() => remoteHandWrapper('bad host', 'HAND-17', '/Users/x/hq/seats')).toThrow('remote hand: invalid hq ssh name bad host');
  expect(() => remoteHandWrapper('hqhost', 'hand 17', '/Users/x/hq/seats')).toThrow('remote hand: invalid seat hand 17');
  expect(remoteHandCommand('HAND-17', '/Users/x/hq/seats/HAND-17')).toEqual(['/bin/zsh', '-lc', 'export PATH=/Users/x/hq/seats/HAND-17/.hq-bin:$HOME/.local/share/elanous/bin:$PATH ELANOUS_TRACK=HAND-17 ELANOUS_HQ_ELN=/Users/x/hq/seats/HAND-17/.hq-bin/eln; exec eln']);
  // BRAIN-SUPPLIER-BYPASS: the supplied brain rides the eln argv (env exports alone never reached the LLM config).
  expect(remoteHandCommand('HAND-17', '/Users/x/hq/seats/HAND-17', { provider: 'grok', model: 'grok-4.7' })[2]).toEndWith('ELANOUS_PROVIDER=grok ELANOUS_MODEL=grok-4.7; exec eln --provider grok --model grok-4.7');
  expect(shellExecsAgent(remoteHandCommand('HAND-17', '/Users/x/hq/seats/HAND-17', { provider: 'glm', model: 'glm-5.3' }))).toBe(true);
  expect(remoteTargetOf('hostb:w6086efe8/t651c639d/p76aae861', 'hostb')).toBe('els:w6086efe8/t651c639d/p76aae861');
  expect(() => remoteTargetOf('hostb:oops', 'hostb')).toThrow('remote hand: unexpected pane address hostb:oops');
  const calls: string[][] = [];
  const out = openRemoteHand({ seat: 'HAND-17', host: 'hostb', ws: 'HND', seatsRoot: '/Users/x/hq/seats', hqSsh: 'hqhost', elsBin: '/bin/els', timeoutSec }, {
    run: (argv) => { calls.push([...argv]); return argv[0] === 'ssh' ? { status: 0, stdout: '', stderr: '' } : { status: 0, stdout: '{"address":"hostb:w6/t6/p6","pane":"p6","host":"hostb"}\n', stderr: '' }; },
  });
  expect(out).toEqual({ address: 'hostb:w6/t6/p6', pane: 'p6' });
  expect(calls[1]!.slice(0, 10)).toEqual(['/bin/els', 'new', '--host', 'hostb', '--ws', 'HND', '--cwd', '/Users/x/hq/seats/HAND-17', '--title', 'HAND-17']);
  // the host refuses the seat folder → the step is named, no tab opened
  const calls2: string[][] = [];
  expect(() => openRemoteHand({ seat: 'HAND-18', host: 'hostb', ws: 'HND', seatsRoot: '/Users/x/hq/seats', hqSsh: 'hqhost', elsBin: '/bin/els', timeoutSec }, {
    run: (argv) => { calls2.push([...argv]); return { status: 255, stdout: '', stderr: 'ssh: connect to host hostb port 22: Operation timed out' }; },
  })).toThrow('remote hand HAND-18@hostb: seat folder (ssh exit 255: ssh: connect to host hostb port 22: Operation timed out)');
  expect(calls2.length).toBe(1);
});

test('⑥b the wrapper keeps its seat after `cd` (a call from a worktree still goes to HQ as HAND-17)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-hand-cd-'));
  try {
    const bin = join(dir, 'bin'); const seat = join(dir, 'seats', 'HAND-17', '.hq-bin'); const work = join(dir, 'worktrees', 'fix-x');
    for (const d of [bin, seat, work]) mkdirSync(d, { recursive: true });
    writeFileSync(join(bin, 'ssh'), '#!/bin/sh\nfor a in "$@"; do last="$a"; done\nprintf "%s\\n" "$last"\n'); chmodSync(join(bin, 'ssh'), 0o755);
    writeFileSync(join(seat, 'eln'), remoteHandWrapper('hqhost', 'HAND-17', '/Users/x/hq/seats')); chmodSync(join(seat, 'eln'), 0o755);
    const r = spawnSync('/bin/sh', ['-c', `cd ${work} && ${join(seat, 'eln')} msg list --to HAND-17`], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir } });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('cd /Users/x/hq/seats/HAND-17 && ELANOUS_TRACK=HAND-17 ');
    expect(r.stdout).not.toContain('FIX-X');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('⑥c HQ-FOLLOWS-LEASE: the wrapper follows the lease holder across an HQ move (no holder · freeze → wait · arbiter down → last seen)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-hand-lease-'));
  try {
    const bin = join(dir, 'bin'); const real = join(dir, '.local', 'share', 'elanous', 'bin'); const seat = join(dir, 'seats', 'HAND-17', '.hq-bin');
    for (const d of [bin, real, seat]) mkdirSync(d, { recursive: true });
    const lease = join(dir, 'lease.json'); const hops = join(dir, 'hops.log'); const frozen = join(dir, 'frozen-hosts');
    // The arbiter (the real eln's `hq lease status --json`) reads a file the test flips; ssh logs the host it reached.
    writeFileSync(join(real, 'eln'), `#!/bin/sh\n[ "$1 $2 $3" = "hq lease status" ] && cat '${lease}'\n`); chmodSync(join(real, 'eln'), 0o755);
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nfor a in "$@"; do case "$a" in -o) skip=1;; *) if [ -n "$skip" ]; then skip=; elif [ -z "$h" ]; then h="$a"; fi;; esac; done\nif grep -qx "$h" '${frozen}' 2>/dev/null; then echo "$h freeze" >> '${hops}'; exit 75; fi\necho "$h" >> '${hops}'\n`);
    chmodSync(join(bin, 'ssh'), 0o755);
    writeFileSync(join(seat, 'eln'), remoteHandWrapper('hqhost', 'HAND-17', '/Users/x/hq/seats')); chmodSync(join(seat, 'eln'), 0o755);
    const holder = (h: string | null) => writeFileSync(lease, h === 'down' ? '{"ok": false, "error": "arbiter unreachable"}'
      : h ? `{"ok": true, "record": {"holder": "${h}", "generation": 5}, "expired": false}` : '{"ok": true, "record": null, "expired": true}');
    const call = (wait = '100') => spawnSync('/bin/sh', ['-c', `${join(seat, 'eln')} msg list --to HAND-17`], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ELANOUS_HQ_WAIT_SECONDS: wait, ELANOUS_HQ_HOLDER_TTL: '0' } });
    const hopLog = () => readFileSync(hops, 'utf8').trim().split('\n');
    // arbiter down and nothing seen yet → the HQ that made the hand
    holder('down'); expect(call().status).toBe(0); expect(hopLog()).toEqual(['hqhost']);
    // the arbiter names gcp1 → gcp1 (and it is remembered)
    holder('gcp1'); expect(call().status).toBe(0); expect(hopLog().at(-1)).toBe('gcp1');
    expect(readFileSync(join(dir, '.elanous-hq-holder'), 'utf8').trim()).toBe('gcp1');
    // arbiter down → the last holder seen, not the maker
    holder('down'); expect(call().status).toBe(0); expect(hopLog().at(-1)).toBe('gcp1');
    // no holder for longer than the budget → exit 255 «connect to host … nothing ran», no hop
    holder(null); const before = hopLog().length; const cut = call('0');
    expect(cut.status).toBe(255);
    expect(cut.stderr).toContain('HQ not reached (no lease holder (HQ moving) · connect to host skipped) — nothing ran');
    expect(hopLog().length).toBe(before);
    // HQ write freeze → exit 255 after the budget (the hop reached HQ, HQ refused before running anything)
    holder('gcp1'); writeFileSync(frozen, 'gcp1\n'); const fr = call('0');
    expect(fr.status).toBe(255);
    expect(fr.stderr).toContain('HQ gcp1 write freeze');
    expect(hopLog().at(-1)).toBe('gcp1 freeze');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('⑥d HQ-HOLDER-TTL-CACHE: a holder seen < TTL s ago skips the arbiter cold start · a failed hop re-asks the arbiter at once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-hand-ttl-'));
  try {
    const bin = join(dir, 'bin'); const real = join(dir, '.local', 'share', 'elanous', 'bin'); const seat = join(dir, 'seats', 'HAND-17', '.hq-bin');
    for (const d of [bin, real, seat]) mkdirSync(d, { recursive: true });
    const lease = join(dir, 'lease.json'); const asks = join(dir, 'asks.log'); const hops = join(dir, 'hops.log'); const frozen = join(dir, 'frozen-hosts');
    writeFileSync(join(real, 'eln'), `#!/bin/sh\n[ "$1 $2 $3" = "hq lease status" ] && { echo ask >> '${asks}'; cat '${lease}'; }\n`); chmodSync(join(real, 'eln'), 0o755);
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nfor a in "$@"; do case "$a" in -o) skip=1;; *) if [ -n "$skip" ]; then skip=; elif [ -z "$h" ]; then h="$a"; fi;; esac; done\nif grep -qx "$h" '${frozen}' 2>/dev/null; then echo "$h freeze" >> '${hops}'; exit 75; fi\necho "$h" >> '${hops}'\n`);
    chmodSync(join(bin, 'ssh'), 0o755);
    writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n'); chmodSync(join(bin, 'sleep'), 0o755);
    writeFileSync(join(seat, 'eln'), remoteHandWrapper('hqhost', 'HAND-17', '/Users/x/hq/seats')); chmodSync(join(seat, 'eln'), 0o755);
    const holder = (h: string) => writeFileSync(lease, `{"ok": true, "record": {"holder": "${h}", "generation": 5}, "expired": false}`);
    let calls = 0; const call = (ttl = '60') => spawnSync('/bin/sh', ['-c', `${join(seat, 'eln')} ${calls++ % 2 === 0 ? 'msg list --to HAND-17' : 'release status'}`], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ELANOUS_HQ_WAIT_SECONDS: '100', ELANOUS_HQ_HOLDER_TTL: ttl } });
    const n = (f: string) => existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : [];
    // first call asks the arbiter once · the next four reuse the cached holder (0 more cold starts)
    holder('gcp1');
    for (let i = 0; i < 5; i++) expect(call().status).toBe(0);
    expect(n(asks).length).toBe(1);
    expect(n(hops)).toEqual(['gcp1', 'gcp1', 'gcp1', 'gcp1', 'gcp1']);
    // HQ moved: the cached holder is frozen (75) → the very next try re-asks the arbiter and lands on the new HQ
    writeFileSync(frozen, 'gcp1\n'); holder('mshq2');
    expect(call().status).toBe(0);
    expect(n(hops).slice(-2)).toEqual(['gcp1 freeze', 'mshq2']);
    expect(n(asks).length).toBe(2);
    // TTL 0 = old behaviour (ask every call)
    expect(call('0').status).toBe(0);
    expect(n(asks).length).toBe(3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// No shadow mode — the wrapper below is the one the hand door writes; the scene runs it live against a hung arbiter.
test('⑥e HQ-LEASE-ASK-CAP: a hung arbiter ask is stopped at the cap and the call goes on to the last holder seen (lock rows: sim hands/GOAL-HQ-LEASE-ASK-CAP-PROOF)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-hand-cap-'));
  try {
    const bin = join(dir, 'bin'); const real = join(dir, '.local', 'share', 'elanous', 'bin'); const seat = join(dir, 'seats', 'HAND-17', '.hq-bin');
    for (const d of [bin, real, seat]) mkdirSync(d, { recursive: true });
    const asks = join(dir, 'asks.log'); const hops = join(dir, 'hops.log'); const hang = join(dir, 'hang');
    // the arbiter answers gcp1 · while `hang` exists it never returns (the 12-16 minih 17 min+ shape)
    writeFileSync(join(real, 'eln'), `#!/bin/sh\n[ "$1 $2 $3" = "hq lease status" ] || exit 0\necho ask >> '${asks}'\nif [ -e '${hang}' ]; then exec sleep 30; fi\necho '{"ok": true, "record": {"holder": "gcp1", "generation": 5}, "expired": false}'\n`);
    chmodSync(join(real, 'eln'), 0o755);
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nfor a in "$@"; do case "$a" in -o) skip=1;; *) if [ -n "$skip" ]; then skip=; elif [ -z "$h" ]; then h="$a"; fi;; esac; done\necho "$h" >> '${hops}'\n`);
    chmodSync(join(bin, 'ssh'), 0o755);
    writeFileSync(join(seat, 'eln'), remoteHandWrapper('hqhost', 'HAND-17', '/Users/x/hq/seats')); chmodSync(join(seat, 'eln'), 0o755);
    const env = (extra: Record<string, string> = {}) => ({ PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ELANOUS_HQ_WAIT_SECONDS: '100', ELANOUS_HQ_HOLDER_TTL: '0', ELANOUS_HQ_LEASE_ASK_CAP: '1', ...extra });
    const call = (extra: Record<string, string> = {}) => spawnSync('/bin/sh', ['-c', `${join(seat, 'eln')} msg list --to HAND-17`], { encoding: 'utf8', env: env(extra), timeout: 20_000 });
    const n = (f: string) => existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : [];
    // healthy arbiter → gcp1 remembered
    expect(call().status).toBe(0);
    expect(n(hops)).toEqual(['gcp1']);
    // hung arbiter → stopped at the 1 s cap (not 30 s), the call goes on to the last holder seen
    writeFileSync(hang, '');
    const t0 = Date.now(); const hung = call();
    expect(hung.status).toBe(0);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(hung.stderr).toContain('arbiter ask over 1 s — stopped (HQ-LEASE-ASK-CAP)');
    expect(n(hops).at(-1)).toBe('gcp1');
    rmSync(hang);
    expect(n(asks).length).toBe(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('②b a remote row holds its host place only while its pane lives and it is not quarantined', () => {
  const bindings = [row('HAND-01'), row('HAND-02'), { address: 'HAND-03', host: 'hostb', wake: 'els', target: 'els:w9/t9/p9' }];
  const live = [{ seat: 'HAND-01', address: 'w-hnd/t1/p1' }, { seat: 'HAND-02', address: 'w-hnd/t2/p2' }];
  const base = { bindings, policy, live, taken: new Set(['HAND-01', 'HAND-02', 'HAND-03']), workspaces: spaces, count: 1, placement: place };
  // pane gone on hostb → its place is free again, and so is its name (HAND-NAME-REUSE: the dead row reopens, no mint)
  expect(pickBurstHands({ ...base, remoteLive: new Set(['HAND-01', 'HAND-02']) }).picks).toEqual([{ seat: 'HAND-03', ws: 'w-hnd', mint: false, host: 'hostb' }]);
  // pane alive but quarantined → free
  expect(pickBurstHands({ ...base, remoteLive: new Set(['HAND-03']), quarantined: new Set(['HAND-03']) }).picks).toEqual([{ seat: 'HAND-04', ws: 'w-hnd', mint: true, host: 'hostb' }]);
  // pane alive → hostb full, next host
  expect(pickBurstHands({ ...base, remoteLive: new Set(['HAND-03']) }).picks).toEqual([{ seat: 'HAND-04', ws: 'w-hnd', mint: true, host: 'hostc' }]);
});

test('⑦ the policy carries the placement · the closer is `els pane close`', () => {
  const p = parseBurstActuatorPolicy(readFileSync(burstActuatorPolicyPath(), 'utf8'));
  expect(p.lanes.hands.placement).toEqual({ localMax: 0, remoteMax: 8 }); // 대표 12-06 19:0x «손은 로컬 0»
  expect(() => parseBurstActuatorPolicy(readFileSync(burstActuatorPolicyPath(), 'utf8').replace('remote_max: 8', 'remote_max: -1'))).toThrow('burst-actuators policy: invalid lanes.hands.remote_max');
  const src = readFileSync(join(import.meta.dir, '../loops/op-pulse-live.ts'), 'utf8');
  expect(src).toContain("['pane', 'close', l.id]");
});
