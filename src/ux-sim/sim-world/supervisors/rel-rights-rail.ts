// SIM-WORLD supervisors · REL-RIGHTS-RAIL (0.4.3 P0 · OP):
// Proves RELEASE-ROCKET executes P0 on-demand rail (rail-now -> graphs/ops/rail.yaml), update-seat,
// turn-boundary els-restart, and rail-ledger via its coordinator profile + release-rocket-rights.yaml
// table with ledger rc=0 and 0 OP cards, while denying release-publish / merge / money into an OP card.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { agentRightsFor, type ProfileLedgerRow, type ProfilePorts } from '../../../kit/agent-rights/profile.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import { voiceAgent, type AgentBody, type AgentPorts, type VoiceLlm } from '../../../loop-agent/runtime.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-01T05:30:00.000Z');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];
const emptyBody: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };

async function runMail(
  dir: string,
  from: string,
  text: string,
  actions: unknown[],
  guardOver = false,
) {
  mkdirSync(join(dir, 'msg'), { recursive: true });
  const store = new MsgStore(join(dir, 'msg', 'messages.db'));
  const card = loadCard('release-rocket');
  const memory = fileAgentMemory(dir, card.id, card.supervisor);
  const execs: string[] = [];
  const rows: ProfileLedgerRow[] = [];
  const posts: Array<{ key: string; to: string; kind: string }> = [];
  const profilePorts: ProfilePorts = {
    exec: (argv) => {
      execs.push(argv.join(' '));
      return { rc: 0, out: 'ok' };
    },
    hosts: () => ['node-a', 'node-b'],
    backup: () => '/state/bk/x',
    writeFile: () => {},
    realPath: p => p,
    ledger: row => {
      rows.push(row);
    },
    guard: () => guardOver,
    now: () => NOW,
  };
  const llm: VoiceLlm = {
    async complete() {
      return { model: 'fake', text: JSON.stringify({ reply: '처리 완료', actions }) };
    },
  };
  const ports: AgentPorts = {
    memory,
    beat: () => {},
    llm,
    profile: profilePorts,
    post(key, to, _body, kind = 'request') {
      if (posts.some(p => p.key === key)) return null;
      posts.push({ key, to, kind });
      return 900 + posts.length;
    },
  };
  try {
    store.post({ from, to: card.address, kind: 'request', intent: 'request', body: text });
    const rep = await answerOwnInbox({
      address: card.address,
      store,
      l0: card.supervisor,
      now: NOW,
      voice: async (m) => {
        const r = await voiceAgent({ card, body: emptyBody, ports, now: NOW, situation: '', primer: '' }, m);
        return { reply: r.reply, refs: r.refs, folded: r.folded, escalated: r.escalated };
      },
    });
    return { rep, execs, rows, posts };
  } finally {
    store.close();
  }
}

async function sceneRelRightsRail(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const eff = agentRightsFor('release-rocket');
  if (!eff || !eff.tables.some(t => t.agent === 'RELEASE-ROCKET')) {
    return fail('rights-table-missing', 'release-rocket-rights.yaml#rights not attached to release-rocket');
  }
  for (const seed of seeds(ctx.seed)) {
    const base = join(ctx.universeRoot, `rel-rights-${seed}`);
    // 1. P0 on-demand rail request -> rail-now executes once, ledger rc=0, 0 OP cards
    const r1 = await runMail(base + '-rail', 'DSP', `[P0 s${seed}] 수시 레일 실행 요청`, [
      { cmd: 'rail-now', reason: `s${seed} P0 수시 레일` },
    ]);
    if (r1.rep.answered !== 1) return fail('rail-answered', `seed ${seed}: ${r1.rep.answered}`);
    if (JSON.stringify(r1.execs) !== JSON.stringify(['eln graph run graphs/ops/rail.yaml'])) {
      return fail('rail-exec-once', `seed ${seed}: ${JSON.stringify(r1.execs)}`);
    }
    if (r1.rows.length !== 1 || r1.rows[0]!.rc !== 0) {
      return fail('rail-ledger-rc0', `seed ${seed}: ${JSON.stringify(r1.rows)}`);
    }
    if (r1.posts.length !== 0) return fail('rail-zero-op-cards', `seed ${seed}: ${JSON.stringify(r1.posts)}`);

    // 2. update-seat + turn-boundary els-restart + rail-ledger -> all rc=0, 0 OP cards
    const r2 = await runMail(base + '-ops', 'TC', `s${seed} 자리 업데이트·els 재기동·레일 원장`, [
      { cmd: 'update-seat', seat: 'HAND-03', reason: `s${seed} update` },
      { cmd: 'els-restart', reason: `s${seed} restart` },
      { cmd: 'rail-ledger' },
    ]);
    if (r2.execs.length !== 3 || !r2.rows.every(r => r.rc === 0) || r2.posts.length !== 0) {
      return fail('ops-allowed-all', `seed ${seed}: execs=${r2.execs.length} posts=${r2.posts.length}`);
    }

    // 3. Denied: publish, merge, money -> 0 execs, 1 OP card
    const r3 = await runMail(
      base + '-deny',
      'HAND-03',
      `s${seed} 발행·머지·예산`,
      [{ cmd: 'release-publish' }, { cmd: 'merge' }, { cmd: 'money' }],
      true,
    );
    if (r3.execs.length !== 0 || r3.rows.length !== 0) {
      return fail('deny-zero-exec', `seed ${seed}: execs=${JSON.stringify(r3.execs)}`);
    }
    if (!r3.posts.some(p => p.to === 'OP' && p.kind === 'request')) {
      return fail('deny-op-card', `seed ${seed}: ${JSON.stringify(r3.posts)}`);
    }
    ctx.recorder.event('sup:rel-rights-rail', { seed, railExecs: r1.execs.length, opsExecs: r2.execs.length, denyPosts: r3.posts.length });
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'REL-RIGHTS-RAIL',
    title: 'REL-RIGHTS-RAIL: P0 rail-now / update-seat / els-restart / rail-ledger execute rc=0 with 0 OP cards; publish/merge/money denied to OP',
    run: sceneRelRightsRail,
  },
];
