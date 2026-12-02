// SIM-WORLD supervisors · COS-CARD-CAP-STARVE (0.4.3 P0 · COS):
// Proves that when COS->OP hourly cap (6) is saturated, brief:OP and fold:OP do NOT starve in
// a "다음 틱에" loop: 1 bundle card per 30 min (bundle_guarantee_min) is delivered regardless of
// the hourly cap, while the same bundle is not re-emitted inside the 30-min guarantee window.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000; // not-policy: scenario clock unit
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];

async function sceneCapStarve(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const card = loadCard('steward-mail');
  if (card.policies?.bundle_guarantee_min !== 30) {
    return fail('policy-bundle-guarantee', `expected 30, got ${String(card.policies?.bundle_guarantee_min)}`);
  }
  for (const seed of seeds(ctx.seed)) {
    const root = join(ctx.universeRoot, `cap-starve-${seed}`);
    const stateRoot = join(root, 'state');
    const storePath = join(root, 'msg', 'messages.db');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(join(root, 'msg'), { recursive: true });
    const store = new MsgStore(storePath);
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'HAND-40', 'HAND-41'] }] });
    const live = liveMailQueueDeps(
      { stateRoot, card },
      {
        storePath,
        ladder,
        writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] },
      },
    );
    const deps: MailQueueDeps = {
      ...live,
      jev: async () => ({ word: 'decision', p: 0.9 }),
      stewardTick: async () => 'sorting tick (sim)',
      recommend: async () => null,
    };
    const body = createMailQueueBody({ stateRoot, card }, deps);
    const ports: AgentPorts = {
      memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor),
      post: () => 1,
      beat: () => {},
    };
    const T0 = Date.now() + 2_000; // 출처: 내부 문서 `CONDUCTOR` (clock offset past synchronous post timestamps)
    const post = (m: MessageEnvelope) => store.post(m, { dedupe: false }).id;
    const opQueue = () => store.list('OP', store.getCursor('OP'), 1000);
    const tick = async (min: number) => (await supervisorTick(card, body, ports, new Date(T0 + min * MIN))).report;
    try {
      // Saturate COS->OP hourly cap with 6 mails at T0
      for (let i = 0; i < 6; i++) {
        post({ from: 'COS', to: 'OP', kind: 'info', intent: 'info', refs: ['steward-mail:card'], body: `s${seed} prior ${i}` });
      }
      // Queue decisions & infos
      const decisions = Array.from({ length: 10 }, (_, i) =>
        post({ from: 'HAND-40', to: 'OP', kind: 'request', intent: 'request', refs: ['reason:BUDGET'], body: `s${seed} 결정 ${i}` }),
      );
      const infos = Array.from({ length: 6 }, (_, i) =>
        post({ from: 'HAND-41', to: 'OP', kind: 'status', intent: 'info', body: `s${seed} 보고 ${i}` }),
      );

      // Tick at T0: holds cleanly without "다음 틱에"
      const r0 = await tick(0);
      if (r0.failed.length) return fail('t0-no-failed', `seed ${seed}: ${JSON.stringify(r0.failed)}`);
      if (r0.acted.some(a => a.includes('다음 틱에'))) return fail('t0-no-next-tick-loop', `seed ${seed}: ${JSON.stringify(r0.acted)}`);

      // Tick at T0+30m (hourly cap still saturated): guaranteed brief + fold bundle cards arrive
      const r30 = await tick(30);
      if (r30.failed.length) return fail('t30-no-failed', `seed ${seed}: ${JSON.stringify(r30.failed)}`);
      if (r30.acted.some(a => a.includes('다음 틱에'))) return fail('t30-no-next-tick-loop', `seed ${seed}: ${JSON.stringify(r30.acted)}`);
      const q30 = opQueue();
      const briefs30 = q30.filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:brief'));
      const folds30 = q30.filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:card'));
      if (briefs30.length !== 1) return fail('t30-brief-guaranteed', `seed ${seed}: briefs=${briefs30.length}`);
      // COS-LOOP-V4 S13: the news card is hourly (fold_guarantee_min 60) — at T0+30m it still waits (never a «다음 틱에» loop)
      if (folds30.length !== 6) return fail('t30-fold-waits-hourly', `seed ${seed}: folds=${folds30.length}`);
      if (decisions.some(id => q30.some(m => m.id === id))) return fail('t30-decisions-closed', `seed ${seed}`);
      // the news rows wait (held) for the hourly news card — closed at T0+60m below

      // Saturate hourly cap again at T0+45m, queue wave 2 decisions, verify T0+60m guaranteed cadence
      for (let i = 0; i < 6; i++) {
        post({ from: 'COS', to: 'OP', kind: 'info', intent: 'info', refs: ['steward-mail:misc'], body: `s${seed} mid ${i}` });
      }
      const wave2 = Array.from({ length: 4 }, (_, i) =>
        post({ from: 'HAND-40', to: 'OP', kind: 'request', intent: 'request', refs: ['reason:SECURITY'], body: `s${seed} 2차 결정 ${i}` }),
      );
      const r45 = await tick(45);
      if (r45.acted.some(a => a.includes('다음 틱에'))) return fail('t45-no-next-tick-loop', `seed ${seed}`);
      const r60 = await tick(60);
      if (r60.failed.length) return fail('t60-no-failed', `seed ${seed}: ${JSON.stringify(r60.failed)}`);
      if (r60.acted.some(a => a.includes('다음 틱에'))) return fail('t60-no-next-tick-loop', `seed ${seed}`);
      const q60 = opQueue();
      const briefs60 = q60.filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:brief'));
      if (briefs60.length !== 2) return fail('t60-brief-cadence', `seed ${seed}: briefs=${briefs60.length}`);
      const folds60 = q60.filter(m => m.from === 'COS' && (m.refs ?? []).includes('steward-mail:card'));
      if (folds60.length !== 7) return fail('t60-fold-hourly', `seed ${seed}: folds=${folds60.length}`);
      if (infos.some(id => q60.some(m => m.id === id))) return fail('t60-infos-closed', `seed ${seed}`);
      if (wave2.some(id => q60.some(m => m.id === id))) return fail('t60-wave2-closed', `seed ${seed}`);
      ctx.recorder.event('sup:cos-card-cap-starve', { seed, briefs30: briefs30.length, briefs60: briefs60.length, folds30: folds30.length });
    } finally {
      store.close();
    }
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'COS-CARD-CAP-STARVE',
    title: 'COS-CARD-CAP-STARVE: 30-min guaranteed brief/fold bundle cards under saturated hourly cap with zero next-tick loops',
    run: sceneCapStarve,
  },
];
