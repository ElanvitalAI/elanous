// The planned HQ move with one server off, one that never answers, one that customers use and one the ledger calls down.
// The real transfer, the real parallel sender and the real install script run; only the `ssh` program is a local stand-in.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { hostKeySendPolicy, readLeftHostKey, sendLeftHostKeys, sshToMany, workServersFor, type SendOutcome, type SendToMany, type ServerFact } from '../../../hq/hostkey-reach.js';
import { distributeStandbyHostKeyOverRunner, generateHostKeySigner } from '../../../hq/hostkey-trust.js';
import { hqLease } from '../../../hq/hq.js';
import { decideAcquire, fileLeaseStore, parseLease, serializeLease, type SshRunner } from '../../../hq/lease.js';
import { transferHq, type TransferResult } from '../../../hq/transfer.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINewHqHostKey00000000000000000000000000';
const STEP = '⑤a distribute standby host key';

interface Move { readonly result: TransferResult; readonly holder: string | undefined; readonly knows: (host: string) => boolean; readonly stateRoot: string; readonly ms: number; readonly send: SendToMany }

function move(dir: string, facts: readonly ServerFact[], newHqKey: string | null): Move {
  const home = (host: string): string => join(dir, 'hosts', host);
  for (const host of ['old-hq', 'new-hq', ...facts.map((f) => f.host)]) mkdirSync(join(home(host), '.ssh'), { recursive: true });
  if (newHqKey) writeFileSync(join(home('new-hq'), '.ssh', 'ssh_host_ed25519_key.pub'), `${newHqKey} root@new-hq\n`);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  // What ssh does here: `server-off` refuses, `server-late` never answers, any other server runs the command in its own home.
  writeFileSync(join(dir, 'bin', 'ssh'), `#!/bin/bash
while [ "$1" = "-o" ]; do shift 2; done
[ -f ${JSON.stringify(dir)}/back ] || case "$1" in
  server-off) echo "ssh: connect to host server-off port 22: No route to host" >&2; exit 255 ;;
  server-late) exec sleep 60 ;;
esac
export HOME=${JSON.stringify(join(dir, 'hosts'))}/"$1"; shift
exec bash -c "$*"
`);
  chmodSync(join(dir, 'bin', 'ssh'), 0o755);
  const now = 1_700_000_000;
  const store = fileLeaseStore(join(dir, 'lease.json'), () => now);
  store.cas(null, serializeLease({ holder: 'old-hq', generation: 7, acquiredAt: now, renewedAt: now, ttlSeconds: 1500 }));
  writeFileSync(join(home('old-hq'), 'host'), 'old-hq\n');
  const run: SshRunner = (host, script, input) => {
    const answer = (status: number, stdout: string, stderr = '') => ({ status, stdout, stderr });
    const current = store.read();
    const record = parseLease(current.raw);
    if (script.includes('python3 -')) return answer(0, `${host}\n`);
    if (script.includes('fence-audit --json')) return answer(0, '*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]\n');
    if (script.startsWith('elanous hq fence --role cron --')) return record && record.renewedAt !== 0 && record.holder === host ? answer(0, `HQ_FENCE_ALLOWED:${record.generation}\n`) : answer(0, '', 'hq fence: skip');
    if (script.includes('lease release')) {
      const released = hqLease('release', { config: { hostName: host }, store, hostPath: join(home(host), 'host'), localPath: join(home(host), 'local.json'), seenPath: join(home(host), 'seen'), log: () => {} },
        { expectedHolder: 'old-hq', expectedGeneration: 7 });
      return released.ok ? answer(0, JSON.stringify(released)) : answer(2, '', released.reason);
    }
    if (script.includes('lease acquire')) {
      const next = decideAcquire(record, host, now);
      return next.ok && store.cas(current.raw, serializeLease(next.next)) ? answer(0, JSON.stringify({ ok: true, record: next.next })) : answer(2, '', 'refused');
    }
    const r = spawnSync('bash', ['-c', script], { input: input ?? '', encoding: 'utf8', env: { ...process.env, HOME: home(host) } });
    return answer(r.status ?? 1, r.stdout ?? '', r.stderr ?? '');
  };
  const send: SendToMany = (servers, script, input, policy) => sshToMany(servers, script, input, { ...policy, serverSec: 2, totalSec: 8 });
  const from = Date.now();
  const result = transferHq('promote', true, {
    store, run, home: 'old-hq', standby: 'new-hq', servers: facts.map((f) => f.host), sortServers: (servers) => workServersFor(servers, facts), sendToMany: send,
    hostKeySigner: generateHostKeySigner(), journalDir: join(dir, 'journal'), confirm: () => true, reallocatePools: () => 0,
    mirrorCheck: () => ({ ok: true, measurement: 'mirror age=10s' }),
    promote: (host) => ({ ok: true, host, apply: true, lines: [] }),
  });
  const knows = (host: string): boolean => {
    const path = join(home(host), '.ssh', 'known_hosts');
    return existsSync(path) && readFileSync(path, 'utf8').includes(`new-hq ${KEY}`);
  };
  return { result, holder: parseLease(store.read().raw)?.holder, knows, stateRoot: join(home('new-hq'), '.elanous-hqstate'), ms: Date.now() - from, send };
}

export async function runHqMovePastOffServer(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(ctx.universeRoot, 'hq-move-off-'));
  const path = process.env.PATH;
  const bad = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });
  const work = (host: string, health = 'healthy'): ServerFact => ({ host, health, state: 'active', source: 'ledger', roles: ['hand'] });
  const facts: ServerFact[] = [work('server-1'), work('server-off'), work('server-late'), work('server-2', 'reserved'), work('server-down', 'unhealthy'),
    // A server customers use: up, in the ledger, and without a work role.
    { ...work('customer-1'), roles: [] }];
  try {
    process.env.PATH = `${join(dir, 'on', 'bin')}:${path ?? ''}`;
    const on = move(join(dir, 'on'), facts, KEY);
    const step = on.result.steps.find((s) => s.step === STEP);
    if (!on.result.ok || on.holder !== 'new-hq') return bad('one server that is off stopped the HQ move', { holder: on.holder, steps: on.result.steps });
    if (!on.knows('server-1') || !on.knows('server-2')) return bad('a live server did not get the key', step);
    if (['customer-1', 'server-down', 'server-off', 'server-late'].some(on.knows)) return bad('a server that must not be written to got the key', step);
    if (on.ms > 30_000) return bad('the late server held the move', { ms: on.ms });
    const named = ['server-off (ssh: connect', 'server-late (no answer in 2 s)', 'server-down (the ledger says unhealthy)', 'customer-1 (the ledger gives it no work role)'];
    const missing = named.filter((n) => !step?.measurement.includes(n));
    if (!on.result.journal || !named.every((n) => readFileSync(on.result.journal!, 'utf8').includes(n))) return bad('the journal does not name them', { journal: on.result.journal });
    if (missing.length) return bad('a server that missed the key is not named with its reason', { missing, step });

    // Back again: the health tick on the new HQ sends it, and still leaves the customers' server alone.
    writeFileSync(join(dir, 'on', 'back'), '');
    const back = facts.map((f) => f.health === 'unhealthy' ? { ...f, health: 'healthy' } : f);
    const tick = (at: string): string[] => sendLeftHostKeys({
      stateRoot: on.stateRoot, now: new Date(at), facts: () => back,
      send: (row, servers) => {
        const sent = distributeStandbyHostKeyOverRunner({ standbyHost: row.host, generation: row.generation, publicKey: row.publicKey, servers, run: () => { throw new Error('unused'); }, sendToMany: on.send, signer: generateHostKeySigner() });
        const answers = new Map<string, SendOutcome>(sent.installed.map((s) => [s, { ok: true }]));
        for (const l of sent.left) answers.set(l.server, { ok: false, detail: l.why });
        return answers;
      },
    });
    tick('2026-12-26T00:00:00Z');
    const left = readLeftHostKey(on.stateRoot)?.left.map((l) => l.server);
    if (!['server-off', 'server-late', 'server-down'].every(on.knows)) return bad('a server that came back did not get the key', { left });
    if (on.knows('customer-1') || left?.join() !== 'customer-1') return bad('the names left after the return are wrong', { left });

    // Many servers that never answer: the common limit ends it, not their sum.
    rmSync(join(dir, 'on', 'back'));
    const from = Date.now();
    const slow = sshToMany(['server-late', 'server-off', 'server-1'], 'exit 0', '', { ...hostKeySendPolicy(), parallel: 1, serverSec: 3, totalSec: 2 });
    if (Date.now() - from > 15_000 || slow.get('server-late')?.ok || !slow.get('server-1')?.detail?.includes('not tried')) return bad('the common time limit did not end the sending', { ms: Date.now() - from, slow: [...slow] });

    // Only the new HQ's own key stops the move, before the lease is touched.
    process.env.PATH = `${join(dir, 'off', 'bin')}:${path ?? ''}`;
    const off = move(join(dir, 'off'), facts, 'not a key');
    if (off.result.ok || off.holder !== 'old-hq' || off.result.steps.at(-1)?.step !== STEP) return bad('the move went on without the new HQ key', { holder: off.holder, steps: off.result.steps });
    // The same holds when nobody is written to at all (a ledger that cannot be read names nobody as ours).
    process.env.PATH = `${join(dir, 'none', 'bin')}:${path ?? ''}`;
    const none = move(join(dir, 'none'), facts.map((f) => ({ ...f, source: 'default' })), 'not a key');
    if (none.result.ok || none.holder !== 'old-hq') return bad('the move went on without the new HQ key when no server was written to', { holder: none.holder });
    return { ok: true };
  } finally {
    if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-MOVE-GOES-ON-PAST-A-SERVER-THAT-IS-OFF',
  title: 'The HQ move goes on past a server that is off, names it, and sends it the key when it is back',
  run: runHqMovePastOffServer,
}];
