import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import { fileSmartStore, lessonKey } from '../../../loop-agent/v3/smart.js';
import { supervisorDef } from '../../../loop-agent/v3/supervisor.js';
import { remoteSeatMigrate } from '../../../loop-agent/v3/tab-health-kind.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface UpdateSeatEvent {
  readonly target: string;
  readonly screen: string | null;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const def = supervisorDef(loadCard('run-doctor'));
  const fail = (reason: string, observed: unknown): SimWorldScenarioOutcome =>
    ({ ok: false, reason, diff: JSON.stringify(observed) });
  if (!def.smart || !def.graph || def.refused) return fail('run-doctor-policy-unavailable', def.refused);

  const memory = fileAgentMemory(ctx.universeRoot, def.card.id, def.card.supervisor);
  const ports: AgentPorts = { memory, beat() {}, post: () => 1, llm: null };
  const store = fileSmartStore(memory.root);
  const affected = 'stall:HAND-01';
  const peer = 'stall:HAND-02';
  const kind = 'stall-stale-build';
  const key = lessonKey(kind, 'restart-hand', 'self');
  const host = `sim-node-${ctx.seed}`;
  const accepted = '{"status":"success","reason":"accepted"}';
  let events: readonly UpdateSeatEvent[] = [];
  const helpers: Array<{ target: string; elapsedMs: number; closed: boolean }> = [];
  const body: AgentBody = {
    observe: () => ({ kpi: null, facts: [], subjects: events.map(({ target }) => ({ id: target, kind, summary: target })) }),
    plan: () => events.map(({ target }) => ({ action: 'restart-hand', target, why: 'Stale build' })),
    actions: {
      'restart-hand': {
        describe: 'Restart through the remote update-seat helper',
        async run(target) {
          const seat = target.slice('stall:'.length);
          const event = events.find(e => e.target === target);
          if (!event) throw new Error(`Missing synthetic update event for ${target}`);
          const helper = { target, elapsedMs: 0, closed: false };
          helpers.push(helper);
          const address = `${host}:work/tab/helper`;
          return remoteSeatMigrate(seat, { host, address: `${host}:work/tab/${seat}`, cwd: `/sim/seats/${seat}` }, {
            open: () => ({ ok: true, line: 'Opened helper', address }),
            read: () => event.screen,
            close: closed => { helper.closed = closed === address; },
            async sleep(ms) { helper.elapsedMs += ms; },
          });
        },
      },
      'deadline-card': {
        describe: 'Record a synthetic deadline card',
        run: target => ({ ok: true, line: `Deadline card for ${target}` }),
      },
    },
  };

  let nowMs = Date.UTC(2026, 11, 6);
  const stride = (def.card.rights.cooldownMin + 1) * 60_000;
  const tick = (next: readonly UpdateSeatEvent[]) => {
    events = next;
    nowMs += stride;
    return tickAgent(def.card, body, ports, new Date(nowMs), {
      smart: def.smart,
      ...(def.policies ? { policies: def.policies } : {}),
      ...(ctx.engine === 'graph' && def.graph ? { graph: def.graph } : {}),
    });
  };

  for (let i = 0; i < def.smart.cfg.p.repeatMin; i++) {
    const report = await tick([{ target: affected, screen: null }]);
    if (!report.failed.includes(`restart-hand:${affected}`)) return fail('silent-helper-did-not-fail', report);
  }
  const lesson = store.lessons().find(row => row.key === key);
  if (lesson?.status !== 'active' || !lesson.promoted || !lesson.cause?.includes('HAND-01') ||
      !lesson.cause.includes('60') || helpers.some(h => !h.closed || h.elapsedMs < 60_000)) {
    return fail('timeout-cause-or-cleanup-missing', { lesson, helpers });
  }

  const recovery = await tick([{ target: affected, screen: null }, { target: peer, screen: accepted }]);
  if (!recovery.acted.includes(`deadline-card:${affected}`) || !recovery.acted.includes(`restart-hand:${peer}`) ||
      helpers.at(-1)?.target !== peer || !helpers.at(-1)?.closed) {
    return fail('lesson-suppressed-the-recovery-probe', { recovery, helpers });
  }
  if (store.lessons().find(row => row.key === key)?.status !== 'cleared') {
    return fail('successful-probe-did-not-clear-lesson', store.lessons());
  }

  const next = await tick([{ target: peer, screen: accepted }]);
  if (!next.acted.includes(`restart-hand:${peer}`)) return fail('cleared-lesson-still-rewrites-restarts', next);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GCP3-UPDATE-SEAT-HANG',
  title: 'Run Doctor learns from a silent update-seat helper and clears the lesson after a successful peer probe',
  run,
}];
