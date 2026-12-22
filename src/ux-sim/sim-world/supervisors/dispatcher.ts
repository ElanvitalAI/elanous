// SIM-WORLD supervisors · DSP-DISPATCHER (대표 11-30 10:0x «디스패처 좋은 개념 · 지금 바로» · 10:1x «DSP 는 OP 직속 · TC 도 OP 공간»).
// The shipped policies (graphs/policies/dispatch.yaml · seat-roles.yaml · llm-accounts.yaml · claude-hands.yaml ·
// src/kit/mail-route/hand-routes.yaml · src/kit/mail-door/addresses.yaml) ⊕ the shipped agent cards and org map over the product's
// kits (kit/dispatch · kit/seat-area · kit/mail-route · kit/mail-door · org/org-map). Only the outside is faked: the idle workers'
// registry rows (runtime · host), the ready cells and the ✋ lines. Seeds shuffle the input order only, never a verdict.
//   DSP-ONE-ASSIGNER   W — four worker kinds in one pool: eln tab (local) → hand-tab · codex on another host → remote-hand · claude-code
//                          → claude-hand · a TA run → none (ta-run reserved: declared, never picked)
//                      A — ready cells by character, in priority order: hard (hot file) → the Claude hand · medium (RED fix) →
//                          the local tab · easy (docs) → the remote hand (the tab is taken) · a decision cell → never (BRD) ·
//                          a second hard cell with no idle worker → GUARDIAN (grow the pool)
//                      T — TC assigns 0: DSP is the only assigner · TC is not a pool seat · no hand row has scope TC · the
//                          three policies are one table (lint 0) · DSP = address of dsp, space OP · TC's space OP
//                      H — the ✋ ladder: a pool hand's technical ✋ → TC · an assignment ✋ → DSP · plan-limit → DSP · an
//                          unowned cell's scope → DSP · a coordinator's own design ✋ keeps OP · old HAND-STEWARD mail → DSP
// Literal expectations (OPS-RULES 11) · placeholder seats only · LLM 0 · no ssh · no mail store on disk past the scene.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import {
  buildHandDifficultyTable, collectGitAttribution, computeMixWeights, formatHandDifficultyMarkdown, renderUpdatedDispatchYaml,
} from '../../../kit/dispatch/attribution-mix.js';
import { dispatchPolicyPath, isAssigner, lintDispatch, loadDispatchPolicy, pickWorker, pickWorkerByMix, workerKindOf, type DispatchCell } from '../../../kit/dispatch/index.js';
import { BUILTIN_MAIL_ADDRESSES_FILE, readMailAddressBook } from '../../../kit/mail-door/addresses.js';
import { routeHandBlock } from '../../../kit/mail-route/hand-route.js';
import { BUILTIN_HAND_ROUTES_FILE, readHandRoutes } from '../../../kit/mail-route/hand-routes.js';
import { lintPack } from '../../../kit/resource-facts/llm-accounts.js';
import { isPoolSeat, loadSeatRoles } from '../../../kit/seat-area/index.js';
import { readAgents } from '../../../kit/supervisor-index/owners.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { DEFAULT_ORG, orgParentOf, orgSpaceOfSeat } from '../../../org/org-map.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { llmPackView } from '../../../kit/resource-facts/llm-pack.js';

const repo = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const LOCAL = 'sim-hq'; // not-policy: the coordinators' host name in this scene

function shuffled<T>(xs: readonly T[], random: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}

/** Before the codex default window reset (llm/hands.yaml runtimes.pause codex-hand until 2026-12-02T16:00+09:00). */
const BEFORE_CODEX_RESET = Date.parse('2026-12-01T09:00:00+09:00');

async function oneAssigner(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { policy, errors } = loadDispatchPolicy();
  if (!policy) return fail('policy', errors);
  const claude = loadClaudeHandsPolicy();
  const pack = lintPack(llmPackView('llm-accounts')).pack;

  // W — the worker pool: registry rows of six kinds (seed order). 대표 12-01 (llm/hands.yaml runtimes): agy hands · codex hands paused.
  const rows = shuffled([
    { seat: 'SIM-HAND-01', runtime: 'eln', host: null, idleMin: 40 },
    { seat: 'SIM-HAND-02', runtime: 'eln', host: 'sim-remote', idleMin: 30 },
    { seat: 'SIM-HAND-03', runtime: 'claude-code', host: LOCAL, idleMin: 20 },
    { seat: 'SIM-HAND-04', runtime: 'agy', host: LOCAL, idleMin: 15 },
    { seat: 'SIM-HAND-05', runtime: 'codex', host: LOCAL, idleMin: 10 },
    { seat: 'SIM-TA-RUN-1', runtime: 'ta-run', host: LOCAL, idleMin: 50 },
  ], ctx.random);
  const kinds = Object.fromEntries(rows.map(r => [r.seat, workerKindOf(r, policy, LOCAL)]));
  const wantKinds = { 'SIM-HAND-01': 'hand-tab', 'SIM-HAND-02': 'remote-hand', 'SIM-HAND-03': 'claude-hand', 'SIM-HAND-04': 'agy-hand', 'SIM-HAND-05': 'codex-hand', 'SIM-TA-RUN-1': null };
  if (JSON.stringify(Object.keys(wantKinds).map(s => kinds[s] ?? null)) !== JSON.stringify(Object.values(wantKinds))) return fail('W-kinds', kinds);
  if (policy.kinds.find(k => k.id === 'ta-run')?.status !== 'reserved') return fail('W-ta-run', policy.kinds);

  // A — DSP pairs: cells in the shared order (priority · id) · idle workers longest-idle first · one cell each.
  const cells: Array<DispatchCell & { priority: string }> = shuffled([
    { id: 'SIM-ELS-SERVER-HANG', paths: ['src/els/server.ts'], priority: 'P0' },
    { id: 'SIM-ROUTER-RED-FIX', paths: ['src/llm-route/router.ts'], priority: 'P1' },
    { id: 'SIM-DOCS-GUIDE', paths: ['docs/manual/x.md'], priority: 'P1' },
    { id: 'SIM-PICK-LAYOUT', paths: [], dispatchKind: 'decision', priority: 'P0' },
    { id: 'SIM-ATTACH-APP-SPLIT', paths: ['src/attach/attach-app.ts'], priority: 'P2' },
  ], ctx.random).sort((a, b) => a.priority.localeCompare(b.priority) || a.id.localeCompare(b.id));
  let idle = [...rows].sort((a, b) => b.idleMin - a.idleMin).map(r => ({ seat: r.seat, kind: kinds[r.seat] ?? null }));
  const lines: string[] = [];
  for (const c of cells) {
    const p = pickWorker(c, idle, policy, claude.route.dispatchKinds, BEFORE_CODEX_RESET);
    if ('kind' in p) { idle = idle.filter(w => w.seat !== p.seat); lines.push(`${c.id}→${p.seat}(${p.kind}·${p.tier})`); }
    else lines.push(`${c.id}→${p.to}(${p.tier})`);
  }
  // db6a3acf7d: OpenRouter-backed local/remote hands precede agy for easy/medium work.
  const want = [
    'SIM-ELS-SERVER-HANG→SIM-HAND-03(claude-hand·hard)',
    'SIM-PICK-LAYOUT→BRD(easy)',
    'SIM-DOCS-GUIDE→SIM-HAND-01(hand-tab·easy)',
    'SIM-ROUTER-RED-FIX→SIM-HAND-02(remote-hand·medium)',
    'SIM-ATTACH-APP-SPLIT→SIM-HAND-04(agy-hand·hard)',
  ];
  if (JSON.stringify(lines) !== JSON.stringify(want)) return fail('A-pairs', { got: lines, want });
  if (idle.map(w => w.seat).join(',') !== 'SIM-TA-RUN-1,SIM-HAND-05') return fail('A-ta-run-left', idle);

  // T — TC assigns 0 · DSP is the one assigner, TC's supply loop agent in the OP space · TC's tab in the OP space.
  const roles = loadSeatRoles();
  if (!isAssigner('DSP', policy) || isAssigner('TC', policy) || policy.assigners.length !== 1) return fail('T-assigners', policy.assigners);
  if (isPoolSeat('TC', roles)) return fail('T-tc-pool', 'TC is a pool seat');
  const tcScoped = roles.seats.filter(s => s.rule.scope === 'TC').map(s => s.key);
  if (tcScoped.length) return fail('T-tc-scope', tcScoped);
  if (roles.seats.find(s => s.key === 'TC')?.rule.homeWorkspace !== 'OP') return fail('T-tc-workspace', roles.seats.find(s => s.key === 'TC'));
  const lint = lintDispatch(policy, { llmTiers: pack?.handModels?.tiers ?? null, claudeTiers: claude.route.tiers });
  if (lint.length) return fail('T-one-table', lint);
  const dsp = readAgents(repo).find(a => a.id === 'dsp');
  // bcab9f8593 / 1cfe3b9181: TC owns supply; membership comes from the liaison-map up edge.
  if (dsp?.address !== 'DSP' || dsp.up !== 'TC') return fail('T-agent', dsp);
  // DEFAULT_ORG is the fallback fixture; the shipped DSP supervisor above comes from the live roster.
  const org = [orgParentOf(DEFAULT_ORG, 'DSP'), orgSpaceOfSeat(DEFAULT_ORG, 'DSP'), orgSpaceOfSeat(DEFAULT_ORG, 'TC')].join(',');
  if (org !== 'OP,OP,OP') return fail('T-org', org);

  // H — the ✋ ladder over the shipped table (the shipped seat roles decide «pool hand»).
  const table = readHandRoutes([BUILTIN_HAND_ROUTES_FILE]);
  const asks = shuffled([
    { key: 'tech', input: { seat: 'SIM-HAND-01', defaultTo: 'OP', reason: 'HUMAN_DECISION', detail: 'which schema shape?' }, want: 'TC' },
    { key: 'unclear', input: { seat: 'SIM-HAND-02', defaultTo: 'OP', reason: 'DEPENDENCY_WAIT', detail: 'stuck' }, cls: { root: 'ambiguous' as const, by: 'classifier' as const }, want: 'TC' },
    { key: 'assign', input: { seat: 'SIM-HAND-03', defaultTo: 'OP', reason: 'DEPENDENCY_WAIT', detail: '일감 0 — which cell next?' }, cls: { root: 'dispatch' as const, by: 'classifier' as const }, want: 'DSP' },
    { key: 'assign-at-tc', input: { seat: 'TC-H-04', defaultTo: 'TC', reason: 'DEPENDENCY_WAIT', detail: 'two hands claimed my cell' }, cls: { root: 'dispatch' as const, by: 'classifier' as const }, want: 'DSP' },
    { key: 'plan-limit', input: { seat: 'SIM-HAND-01', defaultTo: 'TC', cause: 'plan-limit', detail: 'auto-continue cap 10/10' }, want: 'DSP' },
    { key: 'scope-unowned', input: { seat: 'SIM-HAND-02', defaultTo: 'OP', cause: 'cell-scope', detail: 'in scope?', cell: 'SIM-NOBODY' }, want: 'DSP' },
    { key: 'ux-design', input: { seat: 'UX', defaultTo: 'OP', reason: 'HUMAN_DECISION', detail: 'which layout' }, want: 'OP' },
  ], ctx.random);
  const got: Record<string, string> = {};
  for (const a of asks) got[a.key] = routeHandBlock(a.input, a.cls, { table, cellOwnerOf: () => null }).to;
  const wantTo = Object.fromEntries(asks.map(a => [a.key, a.want]));
  if (JSON.stringify(Object.keys(wantTo).sort().map(k => got[k])) !== JSON.stringify(Object.keys(wantTo).sort().map(k => wantTo[k]))) return fail('H-ladder', { got, want: wantTo });
  // an assignment never lands at TC: no root row names TC as the owner of dispatch / auto-continue / cell-scope
  if ([table.roots.dispatch, table.roots['auto-continue']].some(r => r?.owner.kind !== 'address' || r.owner.address !== 'DSP')) return fail('H-rows', table.roots);

  // old address: a post to HAND-STEWARD (scripts · old mail) reaches DSP with its ref
  const dir = mkdtempSync(join(tmpdir(), 'sim-dsp-'));
  const store = new MsgStore(join(dir, 'm.db'), { addressBook: readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]) });
  try {
    const m = store.post({ from: 'SIM-HAND-01', to: 'HAND-STEWARD', kind: 'request', body: 'next cell?' }, { dedupe: true });
    if (m.to !== 'DSP' || !(m.refs ?? []).includes('forwarded-from:HAND-STEWARD')) return fail('H-alias', { to: m.to, refs: m.refs });
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  return { ok: true };
}

async function handMixFromAttribution(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { policy, errors } = loadDispatchPolicy();
  if (!policy || !policy.mix) return fail('policy', errors);
  const claude = loadClaudeHandsPolicy();
  const pack = lintPack(llmPackView('llm-accounts')).pack;
  const dir = mkdtempSync(join(tmpdir(), 'sim-hand-mix-'));
  try {
    const g = (args: string[]) => {
      const r = spawnSync('git', ['-C', dir, ...args], {
        encoding: 'utf8', timeout: 30_000, // 출처: 내부 문서 `HAND-CONTRACT` §13 — 시뮬 로컬 임시 git 저장소 상한
        env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.test', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.test' },
      });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} rc=${r.status}`);
    };
    g(['init', '-q', '-b', 'main']);
    const commit = (rel: string, content: string, msg: string) => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
      g(['add', '.']);
      g(['commit', '-q', '-m', msg]);
    };
    const prBase = 60000 + ctx.seed * 100;
    const plan = shuffled([
      // hard: 3 clean claude-hand · 3 clean hand-tab · 3 remote-hand (2 reverted + review findings)
      ...Array.from({ length: 3 }, (_, i) => ({ path: 'src/els/server.ts', pr: prBase + 1 + i, seat: 'SIM-H1', rt: 'claude-code', host: LOCAL })),
      ...Array.from({ length: 3 }, (_, i) => ({ path: 'src/els/server.ts', pr: prBase + 11 + i, seat: 'SIM-H2', rt: 'eln', host: LOCAL })),
      ...Array.from({ length: 3 }, (_, i) => ({ path: 'src/els/server.ts', pr: prBase + 21 + i, seat: 'SIM-H3', rt: 'codex-cli', host: 'sim-remote' })),
      // easy: 3 clean hand-tab · 3 remote-hand (1 reverted)
      ...Array.from({ length: 3 }, (_, i) => ({ path: 'docs/guide.md', pr: prBase + 31 + i, seat: 'SIM-H2', rt: 'eln', host: LOCAL })),
      ...Array.from({ length: 3 }, (_, i) => ({ path: 'docs/guide.md', pr: prBase + 41 + i, seat: 'SIM-H3', rt: 'codex', host: 'sim-remote' })),
    ], ctx.random);
    for (const item of plan) {
      commit(item.path, `// pr ${item.pr}\n`, `feat: work (#${item.pr})\n\nSeat: ${item.seat}\nRuntime: ${item.rt}\nHost: ${item.host}\n`);
    }
    commit('src/els/server.ts', '// revert 1\n', `Revert "feat: work (#${prBase + 21})" (#${prBase + 91})\n\nThis reverts commit aaaaaaa.\n`);
    commit('src/els/server.ts', '// revert 2\n', `Revert "feat: work (#${prBase + 22})" (#${prBase + 92})\n\nThis reverts commit bbbbbbb.\n`);
    commit('docs/guide.md', '// revert 3\n', `Revert "feat: work (#${prBase + 41})" (#${prBase + 93})\n\nThis reverts commit ccccccc.\n`);

    const records = collectGitAttribution(dir, { limit: 60, reviewFindingsByPr: { [prBase + 23]: 2 } });
    const table = buildHandDifficultyTable(records, policy, { localHost: LOCAL });
    const comp = computeMixWeights(table, policy);
    const md = formatHandDifficultyMarkdown(table, comp);
    const updated = renderUpdatedDispatchYaml(readFileSync(dispatchPolicyPath(repo), 'utf8'), comp.weights);
    const lint = lintDispatch(updated.policy, { llmTiers: pack?.handModels?.tiers ?? null, claudeTiers: claude.route.tiers });

    const idle = [
      { seat: 'SIM-H1', kind: 'claude-hand' },
      { seat: 'SIM-H2', kind: 'hand-tab' },
      { seat: 'SIM-H3', kind: 'remote-hand' },
    ];
    const picked: Record<string, number> = { 'claude-hand': 0, 'hand-tab': 0, 'remote-hand': 0 };
    for (let i = 0; i < 12; i++) {
      const res = pickWorkerByMix({ id: `SIM-ELS-CELL-${i}`, paths: ['src/els/server.ts'] }, idle, updated.policy, claude.route.dispatchKinds, picked);
      if ('kind' in res) picked[res.kind] = (picked[res.kind] ?? 0) + 1;
    }

    ctx.recorder.event('supervisors:hand-mix-from-attribution', {
      total: table.totalRecords,
      attributed: table.attributedRecords,
      hardWeights: comp.weights.hard,
      easyWeights: comp.weights.easy,
      lintErrors: lint.length,
      picked,
    });
    if (table.totalRecords !== 15 || table.attributedRecords !== 15) return fail('counts', { total: table.totalRecords, attr: table.attributedRecords });
    if (lint.length) return fail('lint', lint);
    if (!md.includes('| hard | claude-hand | 3 | 3 | 100% |')) return fail('markdown', md);
    if (Object.values(comp.weights.hard).reduce((a, b) => a + b, 0) !== 100) return fail('hard-sum', comp.weights.hard);
    if (comp.weights.hard['claude-hand']! <= comp.weights.hard['remote-hand']!) return fail('hard-order', comp.weights.hard);
    if ('claude-hand' in comp.weights.easy) return fail('easy-claude', comp.weights.easy);
    if (comp.weights.easy['hand-tab']! <= comp.weights.easy['remote-hand']!) return fail('easy-order', comp.weights.easy);
    if (picked['claude-hand']! <= picked['remote-hand']!) return fail('mix-pick', picked);
    return { ok: true };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DSP-ONE-ASSIGNER', title: 'DSP is the one assigner for four worker kinds (tab · remote · Claude · TA run reserved): cells by character → kind (hard → Claude · easy → tab/remote · decision → BRD · no idle → GUARDIAN) · TC assigns 0 · technical ✋ → TC · assignment ✋ → DSP · HAND-STEWARD → DSP', run: oneAssigner },
  { id: 'DSP-HAND-MIX-ATTRIBUTION', title: 'attribution fingerprints (Seat/Runtime/Host + reverts + review findings) build hand × difficulty table, update dispatch.yaml mix.weights cleanly (lint 0, easy claude-free), and shift pickWorkerByMix toward higher-scoring hands', run: handMixFromAttribution },
];
