import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerProviderCommands } from '../../../cli/provider-cli.js';
import { EMPTY_STATE, diagnose, vitalsOf } from '../../../kit/coord-homeostasis/index.js';
import { loadHomeostasisPolicy } from '../../../kit/coord-homeostasis/live.js';
import { appendJsonl } from '../../../kit/homeostasis/ledger.js';
import { kitPorts, prescriptionQueue, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
import type { KitPorts } from '../../../kit/homeostasis/playbook.js';
import { loadAgentHomeostasis, observePath } from '../../../kit/homeostasis/spec.js';
import { buildAgentDump, loadLoopDumpPolicy } from '../../../loop-agent/v3/loop-dump.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const now = new Date('2026-12-14T00:00:00Z');
const at = now.toISOString();
const expiredSoon = { id: 'openai-codex:codex-1', expiresAtMs: Date.parse('2026-12-14T12:00:00Z') };
const reason = '401 Unauthorized';
const rx = { finding: 'brain-fixture', agent: 'guardian', sign: 'brain', action: 'swap-brain', why: reason };

export function auditBrain(withVoiceErrors: boolean) {
  const policy = loadHomeostasisPolicy();
  const graphId = loadAgentHomeostasis('guardian').spec?.trigger;
  if (!graphId) throw new Error('GUARDIAN wake trigger is missing');
  const dump = buildAgentDump({
    id: 'guardian', address: 'GUARDIAN', name: 'Guardian', host: 'host-a', space: 'OP', l0: 'OP', rank: null,
    level: 'live', levelBy: 'yaml', liveness: 'alive', lastTickAt: at, cadenceMin: 30, staleAfterMin: 90,
    refused: null, llm: { voiceModel: null, turnsPerHour: null, voicePerHourMax: null },
    judgeTurnsMs: null, rightsProfile: null, kpis: [], kpiHistory: [],
    triggers: [{ graphId, stage: 'live', lastStatus: null, lastAt: null, lastWindow: null, schedule: '' }],
    fires: [], journal: [], cases: [], exec: [], lastTick: null, voiceTurnsMs: [],
    speak: withVoiceErrors ? Array.from({ length: 5 }, () => ({ at, refused: reason })) : [],
    mail: { unread: 0, oldestUnreadAt: null, unreadRows: [], sent: [
      { id: 1, at, peer: 'GUARDIAN', kind: 'escalation', body: '첫 올림' },
      { id: 2, at, peer: 'GUARDIAN', kind: 'escalation', body: '둘째 올림' },
    ] },
    incidents: [], logs: [], unreadable: [],
  }, now, loadLoopDumpPolicy(), policy.windowMin);
  const diagnosis = diagnose([vitalsOf(dump, policy, now, { overduePromises: 0 })], EMPTY_STATE, policy, now, null);
  return { swaps: diagnosis.prescriptions.filter(p => p.action === 'swap-brain'), findings: diagnosis.newFindings };
}

export function consumeBrain(root: string, creds: ReturnType<KitPorts['creds']>, input: typeof rx = rx) {
  const queue = prescriptionQueue();
  if (!queue) throw new Error('GUARDIAN prescription queue is missing');
  appendJsonl(observePath(queue.file, root, root), {
    kind: 'coord', deadline: at, state: 'open', restorer: 'GUARDIAN', ...input,
  });
  const cards: string[] = [];
  const result = runDutyPlaybook('guardian', 'consume-prescriptions', 'GUARDIAN', false, root, {
    ...kitPorts(root), now: () => now, creds: () => creds, card: (_key, line) => cards.push(line),
  });
  const receipt = JSON.parse(readFileSync(observePath(queue.consumed, root, root), 'utf8').trim()) as {
    executed: boolean; trail: string[];
  };
  return { cards, receipt, failed: result.result?.failed };
}

export function warningBrain(root: string) {
  return consumeBrain(root, [expiredSoon]);
}

export function registeredRefresh(card: string): boolean {
  const program = new Command();
  registerProviderCommands(program);
  const door = ['provider', 'codex', 'account', 'refresh'].reduce<Command | undefined>(
    (command, name) => command?.commands.find(child => child.name() === name), program);
  return door?.registeredArguments[0]?.name() === 'name' && card.includes('eln provider codex account refresh codex-1');
}

function check(ctx: SimWorldScenarioContext, mode: 'core' | 'edges' | 'event') {
  const clean = auditBrain(false);
  if (mode === 'event') {
    const { swaps, findings } = auditBrain(true);
    const input = swaps[0];
    const result = input ? consumeBrain(ctx.universeRoot, [expiredSoon], input) : null;
    ctx.recorder.event('guardian:brain-key-event', { clean, swaps, findings, result });
    return clean.swaps.length === 0 && swaps.length === 1 && input?.why === 'LLM 오류 5'
      && result?.receipt.executed === true && result.cards.length === 1
      && result.cards[0]?.includes('openai-codex:codex-1') && result.cards[0].includes('처방 사유 LLM 오류 5')
      ? { ok: true as const } : { ok: false as const, reason: 'audit → prescription → credential card', diff: JSON.stringify({ clean, swaps, result }) };
  }
  const result = mode === 'edges' ? consumeBrain(ctx.universeRoot, []) : warningBrain(ctx.universeRoot);
  ctx.recorder.event('guardian:brain-key-card', { mode, clean, result });
  const card = result.cards[0] ?? '';
  const ok = result.receipt.executed && (mode === 'edges'
    ? result.cards.length === 0 && result.receipt.trail.includes('자격 만료 임박 없음 · 처방 사유 401 Unauthorized')
    : clean.swaps.length === 0 && result.cards.length === 1 && card.includes('openai-codex:codex-1')
      && card.includes('2026-12-14 21:00:00 KST') && card.includes('처방 사유 401 Unauthorized') && registeredRefresh(card));
  return ok ? { ok: true as const } : { ok: false as const, reason: 'credential warning and receipt', diff: JSON.stringify({ clean, result }) };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'GUARDIAN-BRAIN-KEY-CARD-FALSE', title: 'One actionable card for an expiring credential', run: async ctx => check(ctx, 'core') },
  { id: 'GUARDIAN-BRAIN-KEY-CARD-FALSE-EDGES', title: 'A clean scan records why without sending a card', run: async ctx => check(ctx, 'edges') },
  { id: 'GUARDIAN-BRAIN-KEY-CARD-FALSE-EVENT', title: 'Self-mail is independent from a voice failure and credential warning', run: async ctx => check(ctx, 'event') },
];
