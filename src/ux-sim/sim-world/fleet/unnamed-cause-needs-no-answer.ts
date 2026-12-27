// A clock and hosts in a test universe; the conductor graph and doctor's supervisor tick are shipped entry points.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kindOf } from '../../../kit/fleet-conductor/index.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { queueGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import { walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { batchRow, goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNNAMED-CAUSE-NEEDS-NO-ANSWER', title: 'No wait for an answer that cannot come',
  async run(ctx) {
    const fail = (s: string, expected: unknown, observed: unknown) => simWorldFailure(`${s}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    // The server ledger, not a shared hostname prefix, establishes the two names.
    const previousRoot = getTestStateRoot();
    setTestStateRoot(ctx.universeRoot);
    try {
    mkdirSync(join(ctx.universeRoot, 'nexus'), { recursive: true });
    writeFileSync(join(ctx.universeRoot, 'nexus', 'host-registry.json'), JSON.stringify({ version: 1, hosts: {
      h1: { host: 'h1', aliases: ['h1.example'], channel: 'unknown', installedSha: '', lastHeartbeatMs: 0, state: 'unknown' },
    } }));
    for (const mode of ['landing', 'main', 'full', 'unread', 'unknown', 'named', 'duplicate', 'exhausted', 'unknown-one', 'mail', 'alias'] as const) {
      const id = ['landing', 'full', 'unread'].includes(mode) ? 'LAND-REPAIR-12345' : mode === 'main' ? 'MAIN-TYPES-EXAMPLE' : 'G';
      const first = { ...goal(id, 'placed', 'first'), files: undefined };
      // One isolated failure is not a mass incident: keep two earlier completed batches
      // in the same observation window, so the mass-case hold does not mask this path.
      const earlier = ['earlier-a', 'earlier-b'].map(name => ({ ...batchRow(name, [name]), state: 'harvested' }));
      const w = world(ctx.universeRoot, mode, { goals: [first], batches: [batchRow('first', [id]), ...earlier], hosts: mode === 'alias' ? ['h1', 'h1.example'] : mode === 'unknown-one' ? ['h1'] : ['h1', 'h2'] });
      const ledger = JSON.parse(readFileSync(join(w.dir, 'ledger.json'), 'utf8'));
      ledger.goals[id].kind = kindOf(id, w.d('kind').policy);
      writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify(ledger));
      w.seen.ended.push('first');
      let mailAttempts = 0, blocked = true;
      const base = w.d('ports').ports;
      const ports = { ...base,
        // 'full': the other server has no room yet · 'unread': the server list cannot be read yet
        ...(mode === 'full' ? { resourceRoom: (h: string, n: number) => ({ cap: 1, left: h === 'h2' && blocked ? 0 : Math.max(0, 1 - n), slots: 1 }) } : {}),
        ...(mode === 'unread' ? { hosts: (...a: Parameters<NonNullable<typeof base.hosts>>) => { if (blocked) throw new Error('host list unread'); return base.hosts(...a); } } : {}),
        prView: () => ({ state: 'OPEN', head: 'a'.repeat(40), branch: 'fleet/example', title: 'repair', labels: [], isDraft: false, isCrossRepository: false }),
        mail: (key: string) => { if (!key.startsWith('cause-unnamed:')) return true; mailAttempts++; return mode !== 'mail' || mailAttempts > 1; },
        readBatch: (_host: string, batch: string) => w.seen.ended.includes(batch) ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: batch === 'first' ? 'first stopped\nfirst last line' : 'second stopped\nsecond last line' }] }) : null,
      } as unknown as ConductorPorts;
      const round = (n: number) => walkConductorGraph({ ...w.d(`${mode}-${n}`, n), ports });
      const firstRound = await round(0);
      if (mode === 'landing' || mode === 'main') {
        if (w.seen.launched.join() !== `h2:${id}` || mailAttempts !== 0) return fail(`${mode} repair did not move in the same round without a question`, [`h2:${id}`, 0], [w.seen.launched, mailAttempts, w.goals()[id], firstRound]);
        continue;
      }
      if (mode === 'full' || mode === 'unread') {
        if (w.seen.launched.length || w.goals()[id]?.status !== 'autopsy') return fail(`${mode}: a repair did not stay while no other server could be used`, [[], 'autopsy'], [w.seen.launched, w.goals()[id]?.status]);
        blocked = false; await round(1); await round(2);
        if (w.seen.launched.join() !== `h2:${id}` || mailAttempts !== 0) return fail(`${mode}: the repair was not taken up again when the other server could be used`, [`h2:${id}`, 0], [w.seen.launched, mailAttempts, w.goals()[id]]);
        continue;
      }
      if (w.goals()[id]?.wait?.code !== 'cause-unnamed' || mailAttempts !== 1) return fail(`${mode} did not ask once and wait`, ['cause-unnamed', 1], [w.goals()[id]?.wait, mailAttempts]);
      if (mode === 'mail') {
        await round(1); await round(2);
        if (Number(mailAttempts) !== 2) return fail('a failed question was not resent exactly once', 2, mailAttempts);
        continue;
      }
      if (mode === 'alias') {
        await walkConductorGraph({ ...w.d('alias-due', 500), ports });
        const row = w.goals()[id];
        if (row?.status !== 'carded' || row.cls !== 'no-other-server' || row.why !== 'no other server: first last line' || w.seen.launched.length) return fail('host aliases were treated as different servers', ['carded', 'no-other-server', 'no other server: first last line', 0], [row?.status, row?.cls, row?.why, w.seen.launched]);
        continue;
      }
      const state = join(ctx.universeRoot, mode), card = loadCard('run-doctor'), live = liveDeps(state);
      if (mode === 'named') {
        const l = JSON.parse(readFileSync(join(w.dir, 'ledger.json'), 'utf8'));
        l.batches.first.outcomes[0].cause = 'disk-full'; l.batches.first.outcomes[0].action = 'free disk';
        writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify(l));
      }
      let sends = 0;
      const deps: RunDoctorDeps = { ...live, sendGoal: (f, now) => { sends++; live.sendGoal!(f, now); }, redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
        diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
        desk: () => ({ ...live.desk!(), workers: undefined }), handStall: undefined, elan: undefined, sweepInbox: undefined };
      const memory = fileAgentMemory(state, card.id, card.supervisor);
      const doctor = createBody({ stateRoot: state, card }, deps);
      const tick = await supervisorTick(card, doctor, { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null }, w.d('doctor', 1).now);
      const qdir = join(w.dir, 'goal-queue');
      let answers: Array<{ op: string; batch: string; cause: string; unknown?: boolean }> = [];
      try { answers = readdirSync(qdir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(qdir, f), 'utf8'))); } catch { /* no answer */ }
      const answerShape = answers.map(a => [a.op, a.batch, a.cause, a.unknown ?? false]);
      const expectedShape = mode === 'named' ? [['triage', 'first', 'disk-full', false]] : [['triage', 'first', '', true]];
      if (JSON.stringify(answerShape) !== JSON.stringify(expectedShape)) return fail(`${mode} doctor tick did not send the correct answer through its queue`, expectedShape, [answerShape, sends, tick.report]);
      await round(2);
      const row = w.goals()[id];
      if (mode === 'named') {
        if (row?.doctored?.[0]?.cause !== 'disk-full') return fail('the doctor name was not used', 'disk-full', row?.doctored);
        continue;
      }
      if (mode === 'unknown-one') {
        if (row?.status !== 'carded' || row.cls !== 'no-other-server' || row.why !== 'no other server: first last line' || w.seen.launched.length) return fail('unknown on the only server did not make the no-other-server card', ['carded', 'no-other-server', 'no other server: first last line', 0], [row?.status, row?.cls, row?.why, w.seen.launched]);
        queueGoalWrite(w.dir, { op: 'triage', id, at: w.d('late', 3).now.toISOString(), batch: 'first', way: 'done', cause: 'disk-full', note: 'late', by: 'RUN-DOCTOR' });
        await round(3);
        if (w.goals()[id]?.status !== 'carded' || w.seen.launched.length) return fail('a second answer reopened the card for the same batch', ['carded', 0], [w.goals()[id]?.status, w.seen.launched]);
        continue;
      }
      if (w.seen.launched.join() !== 'h2:G') return fail('the unknown answer did not start one retry before the time limit', 'h2:G', w.seen.launched);
      if (mode === 'duplicate') {
        const answer = { op: 'triage' as const, id, at: w.d('answer', 3).now.toISOString(), batch: 'first', way: 'again', cause: '', unknown: true as const, note: '', by: 'RUN-DOCTOR' };
        queueGoalWrite(w.dir, answer); queueGoalWrite(w.dir, answer); queueGoalWrite(w.dir, { ...answer, batch: 'older' });
        await round(3); await round(4);
        if (w.seen.launched.join() !== 'h2:G') return fail('a duplicate or old answer started another run', 'h2:G', w.seen.launched);
      }
      if (mode === 'exhausted') {
        w.seen.ended.push(row!.batch!); await round(3); await round(4);
        const end = w.goals()[id];
        if (end?.status !== 'carded' || end.cls !== 'cause-unnamed' || end.why !== 'second last line') return fail('both servers did not end in a card with the last line', ['carded', 'cause-unnamed', 'second last line'], [end?.status, end?.cls, end?.why]);
        queueGoalWrite(w.dir, { op: 'triage', id, at: w.d('late', 5).now.toISOString(), batch: 'first', way: 'again', cause: 'disk-full', note: 'late', by: 'RUN-DOCTOR' });
        await round(5);
        if (w.seen.launched.join() !== 'h2:G' || w.goals()[id]?.status !== 'carded') return fail('a late answer reopened the completed card', ['h2:G', 'carded'], [w.seen.launched, w.goals()[id]?.status]);
      }
    }
    return { ok: true };
    } finally { setTestStateRoot(previousRoot ?? null); }
  },
}];
