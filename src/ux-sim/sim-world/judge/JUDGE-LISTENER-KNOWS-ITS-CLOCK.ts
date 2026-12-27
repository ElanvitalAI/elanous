import type { Worker } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { startTriggerPulse } from '../../../loops/trigger-pulse.js';
import { whileHeadquarters } from '../../../kit/judge-queue/presence.js';
import { hqFenceDecision, type HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore, serializeLease } from '../../../hq/lease.js';

export const ID = 'JUDGE-LISTENER-KNOWS-ITS-CLOCK';

interface Row { enabled: number; command: string; raw: string }
const run: SimWorldScenario['run'] = async ctx => {
  const root = mkdtempSync(join(ctx.universeRoot, 'judge-listener-'));
  const failures: string[] = [];
  const same = (label: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}`); };

  // The shipped daemon beat, with a schedule and a judge of this universe. `beats` changes the schedule before each beat.
  const tick = `/opt/elanous loop trigger tick --state-root ${root} --json`;
  const row = (command: string, enabled = 1): Row => ({ enabled, command, raw: `*/2 * * * * ${command}` });
  const daemon = async (name: string, beats: Row[][], live = true) => {
    const said: string[] = [], ran: string[] = []; let rows: Row[] = [], started = 0, open = 0;
    const pulse = startTriggerPulse({ stateRoot: () => root, schedules: () => rows, spawn: async command => { ran.push(command); return { code: 0 }; },
      policy: { everySec: 3600, minGapSec: 60, crontabIfStaleSec: 7200 },
      judge: { enabled: () => live, say: (state, why) => said.push(`${state}: ${why}`), startWorker: () => {
        started++; open++; const worker = new EventEmitter() as EventEmitter & { terminate(): void }; let ended = false;
        worker.terminate = () => { if (!ended) { ended = true; open--; worker.emit('exit'); } };
        return worker as unknown as Worker; } } });
    for (rows of beats) await pulse.beat();
    const seen = { started, open, said: [...said], ran: ran.length };
    pulse.stop(); ctx.recorder.event('judge-listener', { name, ...seen });
    return seen;
  };

  const named = await daemon('another mark', [[row(`${tick} >/dev/null 2>&1 # HQ-RETURN-1205`)], [row(`${tick} # HQ-RETURN-1205`)]]);
  same('C1 a clock line with another mark starts the listener once', [named.started, named.open], [1, 1]);
  same('C1 the listener says that it is on', named.said.map(s => s.slice(0, 3)), ['on:']);
  same('E1 the daemon does not run a clock line without the mark by itself', named.ran, 0);
  const marked = await daemon('the known mark', [[row(`${tick} # elanous-loop=graph-trigger-tick`)]]);
  same('E1 a line with the known mark starts the listener and runs as before', [marked.open, marked.ran], [1, 1]);

  const OFF = 'off: no enabled schedule line ticks the triggers of this instance';
  for (const [name, rows] of [['no line', []], ['a line that is switched off', [row(tick, 0)]], ['the clock of another instance', [row(tick.replace(root, `${root}-other`))]],
    ['a line that wakes one trigger only', [row(`${tick} --only judge-butler`)]], ['a line that is only a remark', [row(`# ${tick}`)]],
    ['a line that runs something else and names the tick in its remark', [row(`/opt/elanous hq heartbeat # ${tick}`)]], ['the marked clock of another instance', [row(`${tick.replace(root, `${root}-other`)} # elanous-loop=graph-trigger-tick`)]]] as [string, Row[]][]) {
    const none = await daemon(name, [rows, rows]);
    same(`C2 with ${name} the listener stays off and says so once`, [none.started, none.said], [0, [OFF]]);
  }
  const taken = await daemon('the line is taken away', [[row(tick)], []]);
  same('C2 a clock line that is taken away stops the listener and says why', [taken.started, taken.open, taken.said.slice(1)], [1, 0, [OFF]]);
  const judgeOff = await daemon('the judge is not live', [[row(tick)]], false);
  same('C2 a judge that is not live keeps the listener off and says so', [judgeOff.started, judgeOff.said], [0, ['off: the judge is not live on this instance']]);

  // Two headquarters hosts ask the shipped lease for every write.
  const file = join(root, 'lease.json'); let now = 1_000;
  const lease = (holder: string, generation: number) => writeFileSync(file, serializeLease({ holder, generation, acquiredAt: now, renewedAt: now, ttlSeconds: 600 }));
  const host = (me: string) => {
    let open = 0, reads = true; const said: string[] = [];
    const deps: HqDeps = { config: { hostName: me, arbiter: 'local' }, hostPath: join(root, me, 'host'), localPath: join(root, me, 'hq', 'local.json'), seenPath: join(root, me, 'seen'), now: () => now, log: () => {},
      store: { ...fileLeaseStore(file, () => now), read: () => { if (!reads) throw new Error('no answer'); return fileLeaseStore(file, () => now).read(); } }, ssh: () => ({ status: 255, stdout: '', stderr: '' }) } as unknown as HqDeps;
    const here = whileHeadquarters({ gate: () => hqFenceDecision('ledger-cli', deps), start: () => { open++; return () => { open--; }; }, say: (state, why) => said.push(`${state}: ${why}`) });
    return { check: here.check, stop: here.stop, open: () => open, said, cut: () => { reads = false; } };
  };
  const one = host('hq-one'), two = host('hq-two');
  const both = async () => { await Promise.all([one.check(), two.check()]); await Promise.all([one.check(), two.check()]); return [one.open(), two.open()]; };
  lease('hq-one', 1);
  same('C3 only the host that holds the lease listens', await both(), [1, 0]);
  same('C3 the other host says why it does not', two.said.length === 1 && /not the headquarters .*hq-one/u.test(two.said[0]!), true);
  now += 60; lease('hq-two', 2);
  same('C3 a lease that moves takes the listener with it', await both(), [0, 1]);
  two.cut(); now += 1_200;
  same('C3 a host that cannot read the lease stops listening when its last lease runs out', await both(), [0, 0]);
  one.stop(); two.stop();
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'The listener that signs a cell on its record knows its clock line by the command, says when it is off, and runs on one headquarters only', run },
];
