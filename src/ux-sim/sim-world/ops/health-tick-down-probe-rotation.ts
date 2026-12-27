import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostHealthTick, hostObservation, loadHostObservationPolicy, recordHostObservations, type HostHealthRow } from '../../../kit/host-liveness/observations.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEALTH-TICK-DOWN-PROBE-ROTATION',
  title: 'A returning host is followed up before the rotating down queue',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'health-tick-events.json');
    const p = loadHostObservationPolicy();
    const start = Date.parse('2026-12-14T06:26:00.000Z');
    const at = (min: number) => new Date(start + min * 60000);
    let health = 'down';
    const rows = (): HostHealthRow[] => [
      { host: 'msb1', health, reason: 'ssh unreachable', hq: false },
      ...['dead0', 'dead1', 'dead2', 'dead3', 'dead4'].map(host => ({ host, health: 'down', reason: 'ssh unreachable', hq: false })),
      ...['other0', 'other1', 'other2'].map(host => ({ host, health: 'down', reason: 'ssh unreachable', hq: false })),
    ];
    const initial = [hostObservation({ host: 'msb1', signal: 'ssh', ok: true, source: 'observe', at: at(0).toISOString() })];
    writeFileSync(path, '');
    if (!recordHostObservations(initial, path)) throw new Error('initial observations were not recorded');
    const events = () => readResourceLedger(path);
    const record = (entries: readonly { event: string }[]) => {
      if (!recordHostObservations(entries as readonly WorldHostObservationEvent[], path)) throw new Error('observations were not recorded');
    };
    const tick = (min: number) => hostHealthTick({ now: at(min), policy: p, rows, events, record,
      probe: host => ['ssh', 'tailnet'].map(signal => hostObservation({ host, signal: signal as 'ssh' | 'tailnet', ok: host === 'msb1', source: 'guardian:self-probe', at: at(min).toISOString() })),
      write: (host, to) => { if (host === 'msb1') health = to; return to; },
    });
    const first = tick(0);
    record(['other0', 'other1', 'other2'].map(host => hostObservation({ host, signal: 'ssh', ok: true, source: 'observe', at: at(0.5).toISOString() })));
    const second = tick(1);
    // Incident-shaped simulation: the boot-time SSH observation and down row are
    // supplied premises, not a recording of the unavailable catchup log. The
    // manual tick times are model inputs; only the production decisions are tested.
    const incidentPath = join(ctx.universeRoot, 'health-tick-msb1-incident.json');
    writeFileSync(incidentPath, '');
    let incidentHealth = 'down';
    const incidentRows = (): HostHealthRow[] => [
      { host: 'msb1', health: incidentHealth, reason: 'ssh unreachable', hq: false },
      ...['dead0', 'dead1', 'dead2', 'dead3', 'dead4', 'dead5'].map(host => ({ host, health: 'down', reason: 'ssh unreachable', hq: false })),
    ];
    const saveIncident = (entries: readonly { event: string }[]) => {
      if (!recordHostObservations(entries as readonly WorldHostObservationEvent[], incidentPath)) throw new Error('incident observations were not recorded');
    };
    saveIncident([hostObservation({ host: 'msb1', signal: 'ssh', ok: true, source: 'observe', at: '2026-12-14T05:26:00.000Z' })]);
    const incidentTick = (min: number) => hostHealthTick({ now: at(min), policy: p, rows: incidentRows, events: () => readResourceLedger(incidentPath), record: saveIncident,
      probe: host => ['ssh', 'tailnet'].map(signal => hostObservation({ host, signal: signal as 'ssh' | 'tailnet', ok: host === 'msb1', source: 'guardian:self-probe', at: at(min).toISOString() })),
      write: (host, to) => { if (host === 'msb1') incidentHealth = to; return to; },
    });
    const incidentFirst = incidentTick(-1);
    const beforeSecond = incidentHealth;
    saveIncident([hostObservation({ host: 'msb1', signal: 'ssh', ok: true, source: 'observe', at: '2026-12-14T06:26:00.000Z' })]);
    const incidentSecond = incidentTick(0);
    const beforeThird = incidentHealth;
    const incidentThird = incidentTick(1);
    // Three simultaneously returning hosts must all receive their second probe,
    // even when newly held reflex hosts compete for the same four slots.
    const concurrentPath = join(ctx.universeRoot, 'health-tick-concurrent.json');
    writeFileSync(concurrentPath, '');
    const status = new Map(['return0', 'return1', 'return2'].map(host => [host, 'down']));
    let addReflex = false;
    const concurrentRows = (): HostHealthRow[] => [
      ...[...status].map(([host, health]) => ({ host, health, reason: 'ssh unreachable', hq: false })),
      ...['dark0', 'dark1'].map(host => ({ host, health: 'down', reason: 'ssh unreachable', hq: false })),
      ...(addReflex ? ['reflex0', 'reflex1', 'reflex2', 'reflex3'].map(host => ({ host, health: 'down', reason: 'lease stopped — remove from all lanes', hq: false })) : []),
    ];
    const saveConcurrent = (entries: readonly { event: string }[]) => {
      if (!recordHostObservations(entries as readonly WorldHostObservationEvent[], concurrentPath)) throw new Error('concurrent observations were not recorded');
    };
    saveConcurrent(['return0', 'return1', 'return2'].map((host, i) => hostObservation({ host, signal: (['ssh', 'tailnet', 'probe'] as const)[i]!, ok: true, source: 'observe', at: at(0).toISOString() })));
    const concurrentTick = (min: number) => hostHealthTick({ now: at(min), policy: p, rows: concurrentRows, events: () => readResourceLedger(concurrentPath), record: saveConcurrent,
      probe: host => ['ssh', 'tailnet'].map(signal => hostObservation({ host, signal: signal as 'ssh' | 'tailnet', ok: host.startsWith('return'), source: 'guardian:self-probe', at: at(min).toISOString() })),
      write: (host, to) => { status.set(host, to); return to; },
    });
    const simultaneousFirst = concurrentTick(0);
    addReflex = true;
    const simultaneousSecond = concurrentTick(1);
    // Vary the signal and the returning host's position rather than relying on
    // the one named incident host. Each case runs through the real tick twice.
    const signalCases: boolean[] = [];
    for (const [index, signal] of (['ssh', 'tailnet', 'probe'] as const).entries()) {
      for (const position of [0, 3, 7]) {
        const casePath = join(ctx.universeRoot, `signal-${index}-${position}.json`);
        writeFileSync(casePath, '');
        const target = `return${position}`;
        let caseHealth = 'down';
        const hosts: HostHealthRow[] = Array.from({ length: 8 }, (_, n) => ({ host: `dead${n}`, health: 'down', reason: 'ssh unreachable', hq: false }));
        hosts.splice(position, 0, { host: target, health: 'down', reason: 'ssh unreachable', hq: false });
        const save = (entries: readonly { event: string }[]) => {
          if (!recordHostObservations(entries as readonly WorldHostObservationEvent[], casePath)) throw new Error('signal case observations were not recorded');
        };
        save([hostObservation({ host: target, signal, ok: true, source: 'observe', at: at(0).toISOString() })]);
        const caseTick = (min: number) => hostHealthTick({ now: at(min), policy: p, rows: () => hosts.map(r => r.host === target ? { ...r, health: caseHealth } : r), events: () => readResourceLedger(casePath), record: save,
          probe: host => (['ssh', 'tailnet'] as const).map(s => hostObservation({ host, signal: s, ok: host === target, source: 'guardian:self-probe', at: at(min).toISOString() })),
          write: (host, to) => { if (host === target) caseHealth = to; return to; },
        });
        const one = caseTick(0);
        const afterOne = caseHealth;
        const two = caseTick(1);
        signalCases.push(one.probed[0] === target && afterOne === 'down' && two.probed[0] === target && caseHealth === 'ready' && one.probed.length === 4 && two.probed.length === 4);
      }
    }
    const darkPath = join(ctx.universeRoot, 'health-tick-dark-rotation.json');
    writeFileSync(darkPath, '');
    const darkRows: HostHealthRow[] = Array.from({ length: 9 }, (_, n) => ({ host: `dark${n}`, health: 'down', reason: 'ssh unreachable', hq: false }));
    const darkTick = (min: number) => hostHealthTick({ now: at(min), policy: p, rows: () => darkRows, events: () => readResourceLedger(darkPath),
      record: entries => { if (!recordHostObservations(entries as readonly WorldHostObservationEvent[], darkPath)) throw new Error('dark observations were not recorded'); },
      probe: host => [hostObservation({ host, signal: 'ssh', ok: false, source: 'guardian:self-probe', at: at(min).toISOString() })],
      write: (_host, to) => to,
    });
    const darkFirst = darkTick(0);
    const darkSecond = darkTick(1);
    const darkThird = darkTick(2);
    const checks = {
      signalCases: signalCases.length === 9 && signalCases.every(Boolean),
      darkRotation: darkFirst.probed.join(',') === 'dark0,dark1,dark2,dark3'
        && darkSecond.probed.join(',') === 'dark4,dark5,dark6,dark7'
        && darkThird.probed.join(',') === 'dark8,dark0,dark1,dark2',
      incident: incidentFirst.at === '2026-12-14T06:25:00.000Z' && beforeSecond === 'down'
        && incidentSecond.at === '2026-12-14T06:26:00.000Z' && incidentSecond.probed[0] === 'msb1' && beforeThird === 'down'
        && incidentThird.at === '2026-12-14T06:27:00.000Z' && incidentThird.probed[0] === 'msb1' && incidentHealth === 'ready',
      concurrent: simultaneousFirst.probed.join(',') === 'return0,return1,return2,dark0'
        && simultaneousSecond.probed.join(',') === 'return0,return1,return2,reflex0'
        && ['return0', 'return1', 'return2'].every(host => status.get(host) === 'ready'),
      priority: first.probed[0] === 'msb1',
      followup: second.probed[0] === 'msb1' && health === 'ready',
      rotation: first.probed.join(',') === 'msb1,dead0,dead1,dead2' && first.probed.length === 4 && second.probed.length === 4,
    };
    ctx.recorder.event('health-tick.rotation', { checks, first: first.probed, second: second.probed, health });
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'health-tick rotation mismatch', diff: JSON.stringify({ checks, first: first.probed, second: second.probed, health, simultaneousFirst: simultaneousFirst.probed, simultaneousSecond: simultaneousSecond.probed, status: [...status] }) };
  },
}];
