import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deriveHostsFromWorldLedger } from '../../../els/hosts.js';
import { createFederation } from '../../../els/federation.js';
import { runRemoteUpdate } from '../../../els/remote-update.js';
import { runUpdateAllStep, type UpdateAllGraphPorts } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { loadUpdateAllPolicy, updateAllElsTabs, type UpdateAllDeps, type UpdatePane, type UpdateSeatRow } from '../../../els/update-all.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const desired = 'a'.repeat(40), old = 'b'.repeat(40);
const check = (ok: boolean, why: string) => { if (!ok) throw new Error(why); };
function graph(root: string, deps: UpdateAllDeps): UpdateAllGraphPorts {
  return { wave: fileWaveIo(root), runId: 'synthetic', now: () => new Date(deps.now()),
    input: { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: desired }, liveActor: () => null,
    rail: { open: () => ({ ok: true, id: 'rail' }), close: () => {} }, incidents: null, deps: () => deps };
}
async function tick(p: UpdateAllGraphPorts) {
  for (const step of ['actor', 'install', 'enumerate', 'remote', 'migrate', 'baton', 'report'] as const) await runUpdateAllStep(step, p);
  return p.wave.read()!;
}
const base = (): UpdateAllDeps => ({ sender: () => 'OP', target: () => ({ desired, installed: desired }),
  seats: () => [], list: async () => ({ hosts: [{ name: 'local', reach: 'local' }], panes: [] }),
  now: () => 0, sleep: async () => {}, migrate: async () => { throw new Error('unexpected local migration'); } });

export async function targetScene(root: string) {
  mkdirSync(root, { recursive: true });
  const ledgerPath = resourceLedgerPath(root);
  for (const host of ['worker', 'pad', 'seat-host']) writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'synthetic host', addTags: ['role:hand'] }, { ledgerPath });
  writeFileSync(join(root, 'federation.yaml'), 'version: 1\nhosts:\n  pad: { ssh: 127.0.0.1 }\n  seat-host: { ssh: 127.0.0.1 }\nspaces: {}\nseats:\n  HAND: { runtime: eln, host: seat-host, cwd: /seats/HAND, title: HAND, remote: { allowed: true } }\n');
  const facts = resourceFacts({ fresh: true, ledgerPath, policyFile: join(root, 'absent.json') });
  const registry = deriveHostsFromWorldLedger({ stateRoot: root, selfHost: 'local', facts: { ...facts,
    hosts: facts.hosts.map(h => h.host === 'worker' ? { ...h, preemptible: true, spotProfile: { tailnetIp: '100.64.0.9' } } : h) } });
  check(registry.hosts.map(h => h.name).join() === 'seat-host', 'only the registered-seat host is a migration target');
  const contacted: string[] = [];
  const fed = createFederation({ localHost: 'local', registry,
    askLocal: async () => ({ exitCode: 0, message: '{"panes":[]}' }),
    fetchJson: async h => { contacted.push(h.name); throw new Error('synthetic host loss'); } });
  const listing = JSON.parse((await fed.list()).message);
  const p: UpdateAllGraphPorts = { ...graph(root, { ...base(), list: async () => listing }),
    worldHosts: () => new Map([['seat-host', 'deferred']]),
    registry: () => ({ hosts: facts.hosts.map(h => ({ ...h, registryHealth: 'down' })), retiredHosts: [] }) };
  const wave = await tick(p);
  check(wave.rc === 1 && wave.rows.some(r => r.tab === 'seat-host:*' && r.result === 'failed'), 'unreachable registered seats remain a failure');
  check(contacted.join() === 'seat-host' && !wave.rows.some(r => /^(worker|pad):/.test(r.tab) && r.result === 'failed'), 'no-service workers must never be contacted or failed');
  const empty = graph(join(root, 'empty'), { ...base(), list: async () => ({ ...listing, hosts: [{ name: 'local', reach: 'local' }] }) });
  check((await tick(empty)).rc === 0, 'no-service-only wave must succeed');
  return { contacted, rc: wave.rc, emptyRc: empty.wave.read()!.rc };
}

export async function progressScene(root: string, fail: boolean) {
  mkdirSync(root, { recursive: true });
  const pin = join(root, 'known_hosts'); writeFileSync(pin, '', { mode: 0o600 });
  // 출처: ELS-UPDATE-ALL-HONEST-RC C2 requires 26 seats on one slow host.
  const panes: UpdatePane[] = Array.from({ length: 26 }, (_, i) => ({ address: `peer:w/t/${i}`, host: 'peer', reach: 'up',
    seat: `HAND-${i}`, cwd: `/seats/HAND-${i}`, pid: 100 + i, kind: 'eln', state: i === 1 ? 'busy' : 'idle' }));
  let clock = 0, busy = true, timedOut = false;
  const current = new Set<string>(), moved: string[] = [], calls: string[][] = [];
  const seats = (): UpdateSeatRow[] => panes.map(p => ({ id: `tui:${p.pid}`, kind: 'tui', alive: true, ownerPid: p.pid!,
    workdir: p.cwd, seat: p.seat!, sessionId: p.seat!, startedAt: current.has(p.seat!) ? 2 : 1,
    busy: busy && p.seat === 'HAND-1', build: { sha: current.has(p.seat!) ? desired : old, source: 'installed' } }));
  let ports: UpdateAllGraphPorts;
  const deps: UpdateAllDeps = { ...base(), now: () => clock,
    list: async () => ({ hosts: [{ name: 'local', reach: 'local' }, { name: 'peer', reach: 'up' }], panes }),
    remoteUpdate: async (_host, selected) => runRemoteUpdate({ name: 'peer', baseUrl: 'http://127.0.0.1',
      update: { sshTarget: 'u@127.0.0.1', knownHostsFile: pin, catchUpSeat: 'TC' } }, selected, desired, undefined, 'OP', {
      transport: async (_argv, script) => {
        const onlyTabs = JSON.parse(/--only-tabs '([^']+)'/.exec(script)?.[1] ?? 'null');
        check(Array.isArray(onlyTabs) && onlyTabs.length === 1, 'transport must select exactly one seat');
        calls.push(onlyTabs);
        if (calls.length > 1) check(ports.wave.read()!.phase === 'waiting' && ports.wave.read()!.remote.peer!.rows.some(r => r.seat === 'HAND-0' && r.result === 'updated'), 'finished seat must be durable before next step');
        clock += loadUpdateAllPolicy().remoteSeatTimeoutMs;
        const loseReceipt = selected[0]?.seat === 'HAND-2' && !timedOut;
        const local = await updateAllElsTabs({ ...base(), localOnly: true, onlyTabs, deferBusy: true, now: () => clock,
          sleep: async ms => { clock += ms; }, seats,
          list: async () => ({ hosts: [{ name: 'peer', reach: 'local' }], panes: panes.map(p => ({ ...p, reach: 'local', state: busy && p.seat === 'HAND-1' ? 'busy' : 'idle' })) }),
          migrate: async seat => {
            check(!(busy && seat === 'HAND-1'), 'running turn must not receive a migration');
            moved.push(seat);
            if (fail && seat === 'HAND-3') return { status: 'failed', reason: 'synthetic disk full' };
            current.add(seat); return { status: 'success', reason: 'accepted' };
          } });
        if (loseReceipt) { timedOut = true; throw new Error('peer: remote seat step timed out'); }
        return { code: local.ok ? 0 : 1, stderr: '', stdout: `ELS_UPDATE_ALL_BEFORE={"commit":"${desired}"}\nELS_UPDATE_ALL_RESULT=${JSON.stringify({ ...local, desired, installed: desired })}\n` };
      },
    }),
  };
  ports = graph(root, deps);
  const first = await tick(ports);
  check(first.rc === 0 && first.phase === 'waiting', 'timeout and unstarted seats must carry without failure');
  check(first.remote.peer!.rows.filter(r => r.result === 'updated').length === 1 && calls.length === 3, 'slow host must checkpoint one result and carry the remaining seats');
  check(!current.has('HAND-1') && !moved.includes('HAND-1'), 'busy turn stays intact');
  busy = false;
  // 출처: one tick can advance at least one of the 26 seats; bound the sim against accidental infinite retries.
  for (let i = 0; i < panes.length && ports.wave.read()!.phase === 'waiting'; i++) await tick(ports);
  const final = ports.wave.read()!;
  check(final.phase === (fail ? 'failed' : 'done') && final.rc === (fail ? 1 : 0), 'terminal return code must reflect only real failures');
  check(['HAND-0', 'HAND-2'].every(seat => moved.filter(s => s === seat).length === 1), 'completed seats, including a lost receipt, must not migrate twice');
  check(current.size === (fail ? 25 : 26), 'every carried seat must eventually finish');
  if (fail) check(final.rows.some(r => r.seat === 'HAND-3' && r.result === 'failed' && r.detail === 'synthetic disk full'), 'failure must name its seat and cause');
  return { firstRc: first.rc, finalRc: final.rc, finished: current.size, calls: calls.length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-ELS-UPDATE-ALL-HONEST-RC-PROOF', title: 'Contract proof: factual targets and resumable migration receipts', run: async ctx => {
    ctx.recorder.event('update-all.targets', await targetScene(join(ctx.universeRoot, 'targets')));
    ctx.recorder.event('update-all.progress', await progressScene(join(ctx.universeRoot, 'progress'), false));
    ctx.recorder.event('update-all.failure', await progressScene(join(ctx.universeRoot, 'failure'), true));
    return { ok: true };
  } },
  { id: 'ELS-UPDATE-ALL-HONEST-RC-TARGETS', title: 'L2 host loss: mission workers skipped, registered seats fail', run: async ctx => {
    const result = await targetScene(ctx.universeRoot); ctx.recorder.event('update-all.targets', result); return { ok: true }; } },
  ...[false, true].map(fail => ({ id: fail ? 'ELS-UPDATE-ALL-HONEST-RC-FAILED-SEAT' : 'ELS-UPDATE-ALL-HONEST-RC-PROGRESS',
    title: 'L2 slow host: per-seat timeout, durable progress, busy turn and resume', run: async (ctx: Parameters<SimWorldScenario['run']>[0]) => {
      const result = await progressScene(ctx.universeRoot, fail); ctx.recorder.event('update-all.progress', result); return { ok: true as const }; } })),
];
