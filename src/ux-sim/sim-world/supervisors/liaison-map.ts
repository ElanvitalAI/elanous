// SIM-WORLD supervisors · LIAISON-MAP (대표 11-30 19:3x «상황 진단 및 전파가 조율자와 루프 에이전트 사이에 상호 소통이 잘 안 되는 구조» ·
// 19:4x «KPI 정렬 · 조직 문제 진단»). The REAL graphs/policies/liaison-map.yaml drives every scene (no fixture map except where a
// scene breaks it on purpose).
//   LIAISON-LAND-STALL-FANOUT — the land-stall incident (real kit/incident) → owner TRAIN-MANAGER mail 1 ⊕ ONE bus line to each of
//                               LAND-STEWARD · GUARDIAN · JUDGE-BUTLER · RELEASE-ROCKET (R&R 착지 R·C·I) ⊕ DSP · BRD · OP (also) (8 parties) · a second detection folds (0 new) · DSP's report
//                               budget spent → a BRD question about incident:land-stall still gets a turn (a plain one folds) ·
//                               resolve → the 5 closing lines with the same refs.
//   LIAISON-WAIT-REROUTE      — a wait on an answerable=false party (LAND-STEWARD records only · CLAUDE-OP coach) goes up the map
//                               (TC · OP) · a wait on an old address of an answering loop (HAND-STEWARD → DSP) stays.
//   LIAISON-SAME-SITUATION    — one situation.json → three coordinators' WORLD blocks and two loop agents' voice prompts carry the
//                               SAME two lines (situation ⊕ weakest stage).
//   LIAISON-HOST-ID           — <host>:3440 relayed here (ref origin:<host>:3440) opens the HQ copy · another host's 13904 → read from
//                               the remote ledger (seam) · an unknown host is refused with the host list (fixture hosts).
//   LIAISON-KPI-OWNER-LINT    — the real map lints 0 errors · BRD without ready_cells → kpi-owner-missing (공급) · a sign that pulls
//                               against the target → kpi-sign.
//   LIAISON-WEAKEST-SUPPLY    — lands 2/h · ready cells 0 → «가장 모자란 단계 = 공급 → 주인 BRD · ready_cells 0».
// Seeds vary numbers and order. Expectations are literals (rule 11).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { loadIncidentPolicy, raise, readIncidents, resolve, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { liaisonBusFanout } from '../../../kit/incident/live.js';
import { gapLine, LIAISON_MAP_PATH, lintLiaisonMap, parseLiaisonMap, readLoopAgentFacts, situationBlock, situationFrom, SITUATION_FILE } from '../../../kit/liaison/index.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import { readMailAddressBook } from '../../../kit/mail-door/addresses.js';
import { missingParty, readWaitingPolicy } from '../../../fed-state/waiting-missing.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { buildPrompt, voiceAgent, type AgentBody, type AgentPorts, type VoiceLlm } from '../../../loop-agent/runtime.js';
import { lintSupervisor } from '../../../loop-agent/v3/supervisor.js';
import { readSituation, renderWorldBlock } from '../../../op-world/op-world.js';
import { DEFAULT_ORG } from '../../../org/org-map.js';
import { openMsgStore, type Message } from '../../../msg/msg-store.js';
import { registerMsgListCommand } from '../../../cli/msg-list-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const T0 = Date.parse('2026-11-30T19:30:00Z');
const at = (min: number): Date => new Date(T0 + min * 60_000);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const seeds = (ctx: SimWorldScenarioContext): number[] => [0, 1, 2, 3, 4].map(i => ctx.seed + i);
const done = (ctx: SimWorldScenarioContext, tag: string): SimWorldScenarioOutcome => { ctx.recorder.event(`sup:liaison:${tag}`, { engine: ctx.engine, seeds: 5 }); return { ok: true }; };
const mapText = (): string => readFileSync(LIAISON_MAP_PATH, 'utf8');
const lintOf = (text: string) => {
  const { map, errors } = parseLiaisonMap(text);
  if (!map) throw new Error(`liaison map refused: ${errors.join(' · ')}`);
  const book = readMailAddressBook();
  return lintLiaisonMap({ map, targetKeys: ['lands_per_hour', 'greens_per_hour'], orgSeats: Object.keys(DEFAULT_ORG.seats),
    deadOrForwarded: new Map([...book.rows.values()].map(r => [r.address, r.forward ?? r.automation ?? ''])),
    loopAgents: readLoopAgentFacts(undefined, d => DEFAULT_ORG.duties[d] ?? null) });
};
const tp = (seed: number, o: { lands: number; ready: number }) => ({
  now: at(seed).toISOString(), targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: o.lands, greensLastHour: 1 + seed % 3,
  land: { readyToLand: 2 + seed, slots: 2 }, hands: { free: ['HAND-01', 'HAND-02'].slice(0, 1 + seed % 2), holdingIdle: [] },
  frozen: [{ to: 'TC' }, { to: 'TC' }, { to: 'BRD' }].slice(0, 1 + seed % 3), readyCells: o.ready, awaitingPregate: [1, 2],
});
const fakeLlm = (): VoiceLlm => ({ complete: async () => ({ model: 'sim', text: '{"reply":"확인 — 사건 보고 맞춘다","actions":[]}' }) });
const stubBody: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LIAISON-LAND-STALL-FANOUT',
    title: 'land-stall incident → owner mail 1 ⊕ one bus line each to the R&R 착지 R·C·I (LAND-STEWARD · GUARDIAN · JUDGE-BUTLER · RELEASE-ROCKET) ⊕ also (DSP · BRD · OP) · merge 0 new · subscriber budget does not fold the incident answer · resolve → 7 closing lines',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const root = join(ctx.universeRoot, `stall-${ctx.engine}-${seed}`); mkdirSync(root, { recursive: true });
        const mails: IncidentNotice[] = []; const lines: Array<{ to: string; key: string; refs: readonly string[]; body: string }> = [];
        const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: n => { mails.push(n); },
          fanout: e => { liaisonBusFanout(root, e, { post: (to, l) => { if (!lines.some(x => x.key === l.key)) lines.push({ to, ...l }); } }); } };
        const detail = `착지 정지 — ${3 + seed} PRs ready · land graph landed 0 in 60 min · last tick ${40 + seed} min ago`;
        const r1 = raise(io, { key: 'land-stall', owner: 'TRAIN-MANAGER', by: 'THROUGHPUT', severity: 'P0', detail }, at(seed));
        if (r1.outcome !== 'opened') return fail('not-opened', `seed ${seed}: ${r1.outcome} ${r1.error ?? ''}`);
        const parties = [...mails.map(m => m.to), ...lines.map(l => l.to)];
        if (!same(parties, ['TRAIN-MANAGER', 'LAND-STEWARD', 'GUARDIAN', 'JUDGE-BUTLER', 'RELEASE-ROCKET', 'DSP', 'BRD', 'OP'])) return fail('fanout-parties', `seed ${seed}: ${JSON.stringify(parties)}`);
        if (!lines.every(l => l.refs[0] === 'incident:land-stall' && l.refs.includes('liaison:land-stall') && l.body.includes('주인 TRAIN-MANAGER'))) return fail('fanout-shape', `seed ${seed}: ${JSON.stringify(lines[0])}`);
        const r2 = raise(io, { key: 'land-stall', owner: 'TRAIN-MANAGER', by: 'GUARDIAN', detail: `seed ${seed} same stall seen by the guardian` }, at(seed + 5));
        if (r2.outcome !== 'merged' || lines.length !== 7 || mails.length !== 1) return fail('merge-not-folded', `seed ${seed}: ${r2.outcome} lines ${lines.length} mails ${mails.length}`);
        // DSP (a subscriber) with its report budget spent by OP: the incident answer gets a turn, a plain question folds
        const mem = fileAgentMemory(root, 'hand-steward', 'OP');
        const p: AgentPorts = { memory: mem, post: () => null, beat: () => undefined, llm: fakeLlm(), holdOn: () => null, incidents: io };
        const c = lintSupervisor('hand-steward').compiled;
        const deps = (t: Date) => ({ card: loadCard('hand-steward'), body: stubBody, ports: p, now: t, situation: '', ...(c ? { policies: c.policies } : {}) });
        const v = (id: number, from: string, body: string) => ({ id, from, body, at: at(seed + 6).toISOString(), channel: 'mail', thread: `mail:${from}:${id}` });
        const spent: boolean[] = [];
        for (let i = 0; i < 7; i++) spent.push((await voiceAgent(deps(at(seed + 6)), v(100 + i, 'OP', `#${100 + i} 상태?`))).folded);
        if (!same(spent, [false, false, false, false, false, false, true])) return fail('budget-not-spent', `seed ${seed}: ${JSON.stringify(spent)}`);
        const ans = await voiceAgent(deps(at(seed + 7)), v(200, 'BRD', `[사건 land-stall] 손 ${2 + seed} 명 놀고 있음 — 배정 멈췄나? incident:land-stall`));
        const plain = await voiceAgent(deps(at(seed + 7)), v(201, 'BRD', '오늘 배정 몇 건?'));
        if (ans.folded || !plain.folded) return fail('budget-folds-incident', `seed ${seed}: incident answer folded=${ans.folded} · plain folded=${plain.folded}`);
        const closed = resolve(io, 'land-stall', { by: 'THROUGHPUT', why: '착지 다시 흐름' }, at(seed + 20));
        const closing = lines.slice(7);
        if (!closed || closing.length !== 7 || !closing.every(l => l.refs[0] === 'incident:land-stall' && l.body.includes('닫힘'))) return fail('close-lines', `seed ${seed}: ${JSON.stringify(closing.map(l => l.to))}`);
        if (readIncidents(io).filter(i => i.state !== 'resolved').length !== 0) return fail('still-open', `seed ${seed}`);
      }
      return done(ctx, 'land-stall');
    },
  },
  {
    id: 'LIAISON-WAIT-REROUTE',
    title: 'wait on answerable=false (LAND-STEWARD · CLAUDE-OP) → up the map (TC · OP) · wait on HAND-STEWARD (→ DSP · answers) stays',
    async run(ctx) {
      const policy = readWaitingPolicy(); const book = readMailAddressBook();
      for (const seed of seeds(ctx)) {
        const parties = ['LAND-STEWARD', 'CLAUDE-OP', 'HAND-STEWARD', 'land-steward'];
        const order = parties.map((_, i) => parties[(i + seed) % parties.length]!);
        const got = order.map(pt => [pt, missingParty(pt, book, new Map(), at(seed), policy)?.askInstead ?? null]);
        const want = order.map(pt => [pt, pt.toUpperCase() === 'LAND-STEWARD' ? 'TC' : pt === 'CLAUDE-OP' ? 'OP' : null]);
        if (!same(got, want)) return fail('reroute', `seed ${seed}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`);
      }
      return done(ctx, 'wait-reroute');
    },
  },
  {
    id: 'LIAISON-SAME-SITUATION',
    title: 'one situation.json → 3 coordinators (WORLD) ⊕ 2 loop agents (voice prompt) carry the same two lines',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const root = join(ctx.universeRoot, `sit-${ctx.engine}-${seed}`); const dir = join(root, 'snapshots'); mkdirSync(dir, { recursive: true });
        if (!writeSituation(root, tp(seed, { lands: 4 + seed, ready: 30 }), dir)) return fail('write', `seed ${seed}`);
        const block = situationBlock(dir);
        if (!block.startsWith(`상황 ${at(seed).toISOString().slice(11, 16)}Z · 착지 ${4 + seed}/20h`)) return fail('block', `seed ${seed}: ${block}`);
        const seen: string[] = [];
        for (const seat of ['BRD', 'TC', 'JUD']) {
          const w = renderWorldBlock({ release: null, board: null, graph: null, org: null, rate: null, handsOpen: null, coach: null, situation: readSituation(dir) }, at(seed), 0);
          seen.push(`${seat}:${w.split('\n').filter(l => l.startsWith('- 📊 ')).map(l => l.slice(5)).join('\n')}`);
        }
        for (const id of ['hand-steward', 'steward-mail']) {
          const card = loadCard(id); const mem = fileAgentMemory(join(root, id), id, 'OP');
          const pr = buildPrompt(card, stubBody, { id: 1, from: 'OP', body: '지금 상황?', at: at(seed).toISOString(), channel: 'mail' }, null, mem.readState(), 'live', { text: '', knowhow: [], lessons: [], cases: [] } as never, [], '', { situation: situationBlock(dir) });
          const sec = /## 연방 상황[^\n]*\n([\s\S]*?)(?:\n\n|$)/u.exec(pr.user)?.[1] ?? '';
          seen.push(`${card.address}:${sec}`);
        }
        const bodies = seen.map(s => s.slice(s.indexOf(':') + 1));
        if (new Set(bodies).size !== 1 || bodies[0] !== block) return fail('not-same', `seed ${seed}: ${JSON.stringify(seen)}`);
      }
      return done(ctx, 'same-situation');
    },
  },
  {
    id: 'LIAISON-REVIEW-QUEUE',
    title: 'five review-required PRs and two review slots appear identically for coordinators, loops and OP',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const root = join(ctx.universeRoot, `review-queue-${ctx.engine}-${seed}`); const dir = join(root, 'snapshots');
        mkdirSync(join(root, 'land-graph'), { recursive: true });
        const rows = [1, 2, 3, 4, 5].map(pr => ({ at: at(seed).toISOString(), event: 'decision', pr, head: `head${pr}`, cls: 'review-required' }));
        writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
        const input = { ...tp(seed, { lands: 20, ready: 30 }), greensLastHour: 10, hands: { free: [], holdingIdle: [] }, frozen: [], awaitingPregate: [] };
        const situation = writeSituation(root, input, dir, { reviewCap: () => 2 });
        const block = situationBlock(dir);
        const expected = '가장 모자란 단계 = 리뷰 → 리뷰 루프 · 대기 5';
        if (situation?.reviewWaiting !== 5 || situation.reviewSlots !== 2 || block.split('\n')[1] !== expected) return fail('review-queue', `seed ${seed}: ${JSON.stringify(situation)} ${block}`);
        for (const seat of ['BRD', 'TC', 'JUD', 'OP']) {
          const world = renderWorldBlock({ release: null, board: null, graph: null, org: null, rate: null, handsOpen: null, coach: null, situation: readSituation(dir) }, at(seed), 0);
          if (!world.includes(`- 📊 ${expected}`)) return fail('world-context', `${seat}: ${world}`);
        }
        for (const id of ['hand-steward', 'steward-mail']) {
          const card = loadCard(id); const mem = fileAgentMemory(join(root, id), id, 'OP');
          const pr = buildPrompt(card, stubBody, { id: 1, from: 'OP', body: '지금 상황?', at: at(seed).toISOString(), channel: 'mail' }, null, mem.readState(), 'live', { text: '', knowhow: [], lessons: [], cases: [] } as never, [], '', { situation: situationBlock(dir) });
          if (!pr.user.includes(block)) return fail('loop-context', `${id}: ${pr.user}`);
        }
        ctx.recorder.event('sup:liaison:review-queue-observed', { seed, engine: ctx.engine, reviewWaiting: situation.reviewWaiting, reviewSlots: situation.reviewSlots, block });
      }
      return done(ctx, 'review-queue');
    },
  },
  {
    id: 'LIAISON-HOST-ID',
    title: 'hostb:3440 relayed → HQ copy · hostc:13904 not relayed → remote ledger read · zzz:1 refused',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const root = join(ctx.universeRoot, `hid-${ctx.engine}-${seed}`); mkdirSync(root, { recursive: true });
        const store = openMsgStore(join(root, 'messages.db'));
        const filler = seed % 3;
        for (let i = 0; i < filler; i++) store.post({ from: 'TC', to: 'OP', kind: 'info', body: `noise ${i}` });
        const relayed = store.post({ from: 'HAND-07', to: 'BRD', kind: 'request', body: '[@hostb] HAND-STEWARD 회신 대기', refs: ['origin:hostb:3440'] });
        store.close();
        const run = async (arg: string) => {
          const out: string[] = []; const errs: string[] = []; let code = 0;
          const prog = new Command(); prog.exitOverride(); const msg = prog.command('msg');
          registerMsgListCommand(msg, { openStore: () => openMsgStore(join(root, 'messages.db')), cacheReads: false, out: { log: (s: string) => out.push(s), error: (s: string) => errs.push(s) }, setExitCode: c => { code = c; },
            hosts: () => ['hosta', 'hostb', 'hostc'],
            remote: (host, id) => [{ id, from: 'DSP', to: 'HAND-03', body: `원격 원장 ${host}#${id}`, createdAt: at(seed).toISOString(), kind: 'info' } as unknown as Message] });
          await prog.parseAsync(['node', 'x', 'msg', 'list', '--thread', arg]);
          return { out, errs, code };
        };
        const a = await run('hostb:3440');
        if (a.code !== 0 || !a.out[0]?.startsWith(`#${relayed.id} `) || a.out.at(-1) !== `(hostb:3440 = 본부 #${relayed.id} · 중계본)`) return fail('relayed', `seed ${seed}: ${JSON.stringify(a)}`);
        const b = await run('hostc:13904');
        if (b.code !== 0 || !b.out[0]?.startsWith('[@hostc] #13904 ') || b.out.at(-1) !== '(hostc:13904 · 원격 원장에서 읽음)') return fail('remote', `seed ${seed}: ${JSON.stringify(b)}`);
        const c = await run('zzz:1');
        if (c.code !== 2 || !c.errs[0]?.includes('hosta · hostb · hostc')) return fail('unknown-host', `seed ${seed}: ${JSON.stringify(c)}`);
      }
      return done(ctx, 'host-id');
    },
  },
  {
    id: 'LIAISON-KPI-OWNER-LINT',
    title: 'real map lints 0 errors · BRD without ready_cells → kpi-owner-missing · a pulling-against sign → kpi-sign',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const real = lintOf(mapText()).filter(f => f.level === 'error');
        if (real.length) return fail('real-map', `seed ${seed}: ${JSON.stringify(real)}`);
        const noBrdKpi = mapText().replace(', kpis: { ready_cells: at_least }', '');
        const e1 = lintOf(noBrdKpi).filter(f => f.level === 'error').map(f => f.code);
        if (!same(e1, ['kpi-owner-missing'])) return fail('brd-kpi', `seed ${seed}: ${JSON.stringify(e1)}`);
        const flipped = mapText().replace("kpi: greens_per_hour,              sign: '+'", "kpi: greens_per_hour,              sign: '-'");
        const e2 = lintOf(flipped).filter(f => f.level === 'error').map(f => f.code);
        if (!same(e2, ['kpi-sign'])) return fail('sign', `seed ${seed}: ${JSON.stringify(e2)}`);
      }
      return done(ctx, 'kpi-lint');
    },
  },
  {
    id: 'LIAISON-WEAKEST-SUPPLY',
    title: 'lands 2/h · ready cells 0 → «가장 모자란 단계 = 공급 → 주인 BRD · ready_cells 0 (기준 ≥ 20)»',
    async run(ctx) {
      const { map } = parseLiaisonMap(mapText());
      if (!map) return fail('map', 'refused');
      for (const seed of seeds(ctx)) {
        const s = situationFrom(tp(seed, { lands: 2, ready: 0 }));
        const g = gapLine(map, s);
        if (g !== '가장 모자란 단계 = 공급 → 주인 BRD · ready_cells 0 (기준 ≥ 20)') return fail('weakest', `seed ${seed}: ${g}`);
        const root = join(ctx.universeRoot, `weak-${ctx.engine}-${seed}`); const dir = join(root, 'snapshots'); mkdirSync(dir, { recursive: true });
        writeSituation(root, tp(seed, { lands: 2, ready: 0 }), dir);
        const w = renderWorldBlock({ release: null, board: null, graph: null, org: null, rate: null, handsOpen: null, coach: null, situation: readSituation(dir) }, at(seed), 0);
        if (!w.includes(`- 📊 ${g}`) || !readFileSync(join(dir, SITUATION_FILE), 'utf8').includes('"readyCells":0')) return fail('world-line', `seed ${seed}: ${w}`);
      }
      return done(ctx, 'weakest-supply');
    },
  },
];
