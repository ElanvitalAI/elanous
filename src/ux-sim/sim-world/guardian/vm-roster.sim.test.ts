// CLOUD-VM-ROSTER sim scenes under bun test (seeds 1-5 x legacy/graph) + strict policy proofs.
// Expected values are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import { judgeRoster, loadVmRosterPolicy, rosterCollect, rosterJudge, rosterStop, type RosterDeps, parseVmRosterPolicy, vmRosterPolicyPath } from '../../../res-graphs/vm-roster.js';
import { closeIncident } from '../../../res-graphs/res-nodes.js';
import { loadIncidentPolicy, raise, type IncidentIo } from '../../../kit/incident/index.js';
import { seededRandom } from '../fed-org/model.js';
import type { SimWorldScenarioContext } from '../types.js';
import { vmRosterScenarios } from './vm-roster-scenes.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  resetGuardianDef();
});

describe('CLOUD-VM-ROSTER policy & sim scenes', () => {
  test('the scene list is literal', () => {
    expect(vmRosterScenarios.map((s) => s.id)).toEqual(['VM-ROSTER-GCP-MISSING', 'VM-ROSTER-OWNERLESS', 'VM-ROSTER-LEASE-EXPIRED', 'VM-ROSTER-IDLE', 'VM-ROSTER-OWNERLESS-BUSY']);
  });

  test('graphs/policies/vm-roster.yaml carries the 12-01 numbers and rejects malformed fields', () => {
    const raw = readFileSync(vmRosterPolicyPath(), 'utf8');
    const p = loadVmRosterPolicy();
    expect([p.ownerlessMin, p.idleMin, p.sampleMin, p.cpuBusyRatio, p.cost.warnAtRatio, p.cost.warnSeverity]).toEqual([15, 30, 10, 0.05, 0.8, 'P2']);
    expect(p.protect).toEqual(['dream', 'members', 'relay', 'elanous-dream', 'elanous-members', 'relay-edge-seoul-1']);
    expect(p.keepReasonPrefix).toBe('keep:');
    expect(p.incident).toEqual({ owner: 'GUARDIAN', coordinator: 'OP', severity: 'P1' });
    expect(() => parseVmRosterPolicy(raw.replace('idle_min: 30', 'idle_min: soon'))).toThrow('timing.idle_min');
    expect(() => parseVmRosterPolicy(raw.replace(/^protect: .*$/m, 'protect: []'))).toThrow('protect');
  });

  test('judgeRoster never returns a decision for a protected VM (flag or name)', () => {
    const p = loadVmRosterPolicy();
    const now = new Date('2026-12-01T00:00:00.000Z');
    const state = { dream: { unownedSince: '2026-11-24T00:00:00.000Z' } };
    const d = judgeRoster([
      { host: 'dream', provider: 'gcp', name: 'elanous-dream', status: 'running', type: 'n2-standard-4', inMap: true, protect: false, hourlyUsd: 0, busy: false },
      { host: 'x', provider: 'gcp', name: 'relay-edge-seoul-1', status: 'running', type: 'e2-small', inMap: false, protect: false, hourlyUsd: 0, busy: false },
    ], [], state, p, now);
    expect(d).toEqual([]);
  });

  test('VM-ROSTER-UNREAD-NOT-GONE: a cloud that does not answer keeps its hosts\' clocks · a VM really gone loses its own', () => {
    const root = mkdtempSync(join(tmpdir(), 'vm-roster-unread-')); roots.push(root);
    const T0 = Date.parse('2026-12-22T06:00:00.000Z'); const at = (min: number) => new Date(T0 + min * 60_000);
    const map = 'w-aws\taws\tn-aws\t-\t-\tlinux\nw-gcp\tgcp\tn-gcp\t-\t-\tlinux\n';
    const aws = 'aws\tn-aws\trunning\tt\n'; const gcp = 'gcp\tn-gcp\trunning\tt\n';
    const tick = (min: number, roster: string) => {
      const d = { now: at(min), live: false, root, seatState: root, leases: () => [], incident: null, policy: loadVmRosterPolicy(), shadow: (w: Record<string, unknown>) => ({ ...w, outcome: 'shadow' }),
        actuate: (step: string) => (step === 'map' ? { status: 0, stdout: map, stderr: '' } : step === 'roster' ? { status: 0, stdout: roster, stderr: '' } : { status: 0, stdout: '0 0 0\n4\n', stderr: '' }) } as unknown as RosterDeps;
      expect(rosterCollect(d).outcome).toBe('ok'); rosterJudge(d);
      const read = (f: string) => JSON.parse(readFileSync(join(root, 'vm-roster', f), 'utf8'));
      return { state: read('watch-state.json') as Record<string, { unownedSince?: string }>, acts: Object.fromEntries((read('decisions.json').decisions as { host: string; act: string }[]).map(x => [x.host, x.act])) };
    };
    tick(0, aws + gcp);
    const blind = tick(10, `${gcp}#probe-failed\taws\n`);
    expect(blind.state['w-aws']?.unownedSince).toBe(at(0).toISOString());
    expect(blind.acts['w-aws']).toBeUndefined();           // unknown = no verdict on it
    expect(tick(20, aws + gcp).acts['w-aws']).toBe('stop'); // the clock went on: 20 min with no lease and no work
    const gone = tick(30, gcp);                            // aws answered and the VM is not there
    expect(Object.keys(gone.state)).toEqual(['w-gcp']);
  });

  test('VM-ROSTER-UNKNOWN-NOT-IDLE: a silent host is never stopped · two notices · its silent time is not idle time', () => {
    const p = loadVmRosterPolicy(); const T0 = Date.parse('2026-12-22T06:00:00.000Z');
    const run = (busyAt: (min: number) => boolean | null, until: number) => {
      const state: Parameters<typeof judgeRoster>[2] = {}; const seen: string[] = [];
      for (let m = 0; m <= until; m += 5)
        for (const d of judgeRoster([{ host: 'w', provider: 'aws', name: 'w', status: 'running', type: 't', inMap: true, protect: false, hourlyUsd: 1, busy: busyAt(m) }], [], state, p, new Date(T0 + m * 60_000)))
          if (d.act === 'stop' || d.act === 'warn') {
            seen.push(`${m} ${d.act} ${d.kind}`);
            if (d.kind.startsWith('unknown')) state.w!.unknownTold = d.kind === 'unknown' ? 1 : 2; // the ledger took it (the stop node's part)
          }
      return seen;
    };
    // overloaded: 15 min silent, then its work shows again
    expect(run(m => (m >= 10 && m <= 25 ? null : true), 60)).toEqual(['25 warn unknown']);
    // silent for 3 h: told at 15 min and at 2 h, never stopped
    expect(run(() => null, 180)).toEqual(['15 warn unknown', '120 warn unknown-decide']);
    // really idle: stopped as before
    expect(run(() => false, 15)).toEqual(['15 stop ownerless']);
    // 10 idle minutes, 20 silent, idle again: the stop comes at 15 idle minutes, not on the first answer
    expect(run(m => (m >= 10 && m < 30 ? null : false), 35)).toEqual(['25 warn unknown', '35 stop ownerless']);
  });

  test('VM-ROSTER-UNKNOWN notices reach the incident door and close when the host answers', () => {
    const root = mkdtempSync(join(tmpdir(), 'vm-roster-unknown-')); roots.push(root);
    const raised: string[] = []; const closed: string[] = []; const stops: string[] = [];
    for (let m = 0; m <= 150; m += 10) {
      const quiet = m < 140;
      const d = { now: new Date(Date.parse('2026-12-22T06:00:00.000Z') + m * 60_000), live: true, root, seatState: root, leases: () => [], policy: loadVmRosterPolicy(), stepdownHold: () => null,
        incident: { raise: (i: { key: string }) => { raised.push(i.key); return 'opened'; }, resolve: (k: string) => { if (k.includes(':unknown')) closed.push(k); return 'ok'; } },
        actuate: (step: string, host: string) => { if (step === 'roster-stop') stops.push(host);
          return step === 'map' ? { status: 0, stdout: 'w\taws\tn\t-\t-\tlinux\n', stderr: '' } : step === 'roster' ? { status: 0, stdout: 'aws\tn\trunning\tt\n', stderr: '' }
            : quiet ? { status: 255, stdout: '', stderr: '' } : { status: 0, stdout: '0 9 9\n4\n', stderr: '' }; } } as unknown as RosterDeps;
      rosterCollect(d); rosterJudge(d); rosterStop(d);
      if (!quiet) break;
    }
    expect(raised.filter(k => k.includes(':unknown'))).toEqual(['vm-roster-warn:w:unknown', 'vm-roster-warn:w:unknown-decide']);
    expect(closed).toEqual(['vm-roster-warn:w:unknown', 'vm-roster-warn:w:unknown-decide']);
    expect(stops).toEqual([]);
  });

  test('VM-ROSTER-UNKNOWN: a notice the ledger did not take is given again until it is taken once · a long gap between runs skips none', () => {
    const p = loadVmRosterPolicy();
    const world = (minutes: readonly number[], door: (run: number) => 'none' | 'refused' | 'opened' | 'not-run') => {
      const root = mkdtempSync(join(tmpdir(), 'vm-roster-notice-')); roots.push(root); const taken: string[] = [];
      minutes.forEach((m, n) => {
        const mode = door(n);
        const d = { now: new Date(Date.parse('2026-12-22T06:00:00.000Z') + m * 60_000), live: true, root, seatState: root, leases: () => [], policy: p, stepdownHold: () => null,
          incident: mode === 'none' ? null : { raise: (i: { key: string }) => { if (mode === 'opened' && i.key.includes(':unknown')) taken.push(`${m} ${i.key.split(':')[2]}`); return mode; }, resolve: () => 'ok' },
          actuate: (step: string) => (step === 'map' ? { status: 0, stdout: 'w\taws\tn\t-\t-\tlinux\n', stderr: '' }
            : step === 'roster' ? { status: 0, stdout: 'aws\tn\trunning\tt\n', stderr: '' } : { status: 255, stdout: '', stderr: '' }) } as unknown as RosterDeps;
        rosterCollect(d); rosterJudge(d); if (mode !== 'not-run') rosterStop(d);
      });
      return taken;
    };
    // due at 20: no door, a busy ledger, a run that died before the stop node, then taken — and not again
    expect(world([0, 20, 25, 30, 35, 40], n => (['none', 'none', 'refused', 'not-run', 'opened', 'opened'] as const)[n]!)).toEqual(['35 unknown']);
    // the next run comes after both limits: both notices, one per run
    const late = p.unknownDecideMin + 60;
    expect(world([0, late, late + 5, late + 10], () => 'opened')).toEqual([`${late} unknown`, `${late + 5} unknown-decide`]);
  });

  test('VM-ROSTER-UNKNOWN: a notice the ledger did not close is closed on a later run · a VM that is gone too', () => {
    const p = loadVmRosterPolicy();
    for (const back of ['answers', 'gone'] as const) {
      const root = mkdtempSync(join(tmpdir(), 'vm-roster-close-')); roots.push(root);
      const open = new Set<string>(); const asked: string[] = [];
      const run = (m: number, door: 'ok' | 'refused' | 'none') => {
        const quiet = m <= p.unknownDecideMin + 10;
        const d = { now: new Date(Date.parse('2026-12-22T06:00:00.000Z') + m * 60_000), live: true, root, seatState: root, leases: () => [], policy: p, stepdownHold: () => null,
          incident: door === 'none' ? null : { raise: (i: { key: string }) => { if (i.key.includes(':unknown')) open.add(i.key); return 'opened'; },
            resolve: (k: string) => { if (!k.includes(':unknown')) return 'none'; asked.push(k); if (door === 'refused') return 'refused'; return open.delete(k) ? 'resolved' : 'none'; } },
          actuate: (step: string) => (step === 'map' ? { status: 0, stdout: 'w\taws\tn\t-\t-\tlinux\n', stderr: '' }
            : step === 'roster' ? { status: 0, stdout: !quiet && back === 'gone' ? '' : 'aws\tn\trunning\tt\n', stderr: '' } : quiet ? { status: 255, stdout: '', stderr: '' } : { status: 0, stdout: '0 9 9\n4\n', stderr: '' }) } as unknown as RosterDeps;
        rosterCollect(d); rosterJudge(d); rosterStop(d);
      };
      const late = p.unknownDecideMin + 10;
      for (const m of [0, late - 10, late]) run(m, 'ok');
      expect(open.size).toBe(2);
      run(late + 10, 'none'); run(late + 20, 'refused');
      expect(open.size).toBe(2);
      run(late + 30, 'ok');
      expect([...open]).toEqual([]);
      asked.length = 0; run(late + 40, 'ok');
      expect(asked).toEqual([]); // closed once, not asked again
    }
  });

  test('the incident door says «refused» while the ledger is busy, and «none» only when nothing is open', () => {
    const root = mkdtempSync(join(tmpdir(), 'vm-roster-door-')); roots.push(root);
    const io: IncidentIo = { stateRoot: root, policy: { ...loadIncidentPolicy().policy!, lockWaitMs: 50 } }; const now = new Date(); const by = { by: 'graph:vm-roster', why: 'back' };
    expect(closeIncident(io, 'k', by, now)).toBe('none');
    raise(io, { key: 'k', owner: 'GUARDIAN', detail: 'd', by: 'graph:vm-roster' }, now);
    const lock = join(root, 'incidents', 'incident.lock'); mkdirSync(join(root, 'incidents'), { recursive: true });
    writeFileSync(lock, '');
    expect(closeIncident(io, 'k', by, now)).toBe('refused');
    rmSync(lock);
    expect(closeIncident(io, 'k', by, now)).toBe('resolved');
    expect(closeIncident(io, 'k', by, now)).toBe('none');
  });

  test('VM-ROSTER-* · seeds 1-5 x legacy/graph green', async () => {
    const out: string[] = [];
    for (const scene of vmRosterScenarios) {
      for (const engine of ['legacy', 'graph'] as const) {
        for (const seed of [1, 2, 3, 4, 5]) {
          const universeRoot = mkdtempSync(join(tmpdir(), `vm-roster-${scene.id}-`));
          roots.push(universeRoot);
          const events: Array<{ kind: string; data: unknown }> = [];
          const ctx = {
            world: 'guardian', scenarioId: scene.id, seed, engine, universeRoot,
            recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
            random: seededRandom(seed * 2 + (engine === 'graph' ? 1 : 0)),
            device: () => { throw new Error('no external device'); },
          } as unknown as SimWorldScenarioContext;
          const r = await scene.run(ctx);
          out.push(`${scene.id} ${engine}/${seed} ${r.ok && events.length === 1 ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
        }
      }
    }
    expect(out).toEqual(
      ['VM-ROSTER-GCP-MISSING', 'VM-ROSTER-OWNERLESS', 'VM-ROSTER-LEASE-EXPIRED', 'VM-ROSTER-IDLE', 'VM-ROSTER-OWNERLESS-BUSY']
        .flatMap((id) => ['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${id} ${e}/${s} green`))),
    );
  }, 60_000);
});
