import { readFileSync } from 'node:fs';
import type { ButlerMemory } from '../../judge-butler/memory.js';
import type { FuelRoutes, UsageSnapshot } from '../../guardian-agent/fuel.js';
import type { FuelPhasePorts } from '../../guardian-agent/fuel-phase-run.js';

export type ReadFuelRoutes = (now?: Date) => FuelRoutes | null;
export type BuildFuelPhasePorts = (
  stateRoot: string,
  memory: ButlerMemory,
  now: Date,
  sent: Readonly<Record<string, string>>,
  mark: (key: string, value: string) => void,
) => FuelPhasePorts;

/** 연료관 live routes: the llm-accounts decision (the same one the router · codex rotation read) → per usage account. */
export const liveFuelRoutes: ReadFuelRoutes = (now = new Date()) => {
  try {
    const { llmAccountDecision } = require('../resource-facts/llm-decide.js') as typeof import('../resource-facts/llm-decide.js');
    const { USAGE_TO_PACK_PROVIDER } = require('../../guardian-agent/fuel-phase.js') as typeof import('../../guardian-agent/fuel-phase.js');
    const d = llmAccountDecision('guardian-fuel', now);
    if (!d.revision) return null;
    const back = Object.fromEntries(Object.entries(USAGE_TO_PACK_PROVIDER).map(([u, pk]) => [pk, u] as const));
    const accounts: Record<string, FuelRoutes['accounts'][string]> = {};
    for (const a of d.accounts) accounts[`${back[a.provider] ?? a.provider}:${a.account}`] = { pack: a.provider, routed: a.subscriptionRoutable, routable: a.routable, level: a.level };
    const providers: Record<string, string[]> = {};
    // the SUBSCRIPTION route (skipped accounts stay in llm-decide `route` only for their credits path)
    for (const a of d.accounts) providers[a.provider] = (d.route[a.provider] ?? []).filter(acc => d.accounts.some(x => x.provider === a.provider && x.account === acc && x.subscriptionRoutable));
    return { accounts, providers };
  } catch { return null; }
};

/** LLM-PHASE-BY-GUARDIAN live ports: the usage snapshot, codex credit balances (rotation candidates), the decision ledger, the
 *  guardian journal. Every reader fails open into «unknown» (a level with unknown input stays where it was). */
export const liveFuelPhasePorts: BuildFuelPhasePorts = (stateRoot, memory, now, sent, mark) => {
  const j = require('../../loop-agent/journal.js') as typeof import('../../loop-agent/journal.js');
  const tz = (() => { try { return j.readJournalPolicy().tz; } catch { return 'Asia/Seoul'; } })();
  const decisions = () => { const m = require('../../decisions/decision-ledger.js') as typeof import('../../decisions/decision-ledger.js'); return new m.DecisionLedger({ stateDir: stateRoot }); };
  return {
    creditBurn: {
      sources: (require('../resource-facts/codex-credit-usage.js') as typeof import('../resource-facts/codex-credit-usage.js')).liveCodexCreditSources(now, (require('../resource-facts/llm-accounts.js') as typeof import('../resource-facts/llm-accounts.js')).loadLlmAccountPack().pack?.levels.creditBurnAlertMin ?? 0),
      autoPaid: day => (require('../resource-facts/auto-paid.js') as typeof import('../resource-facts/auto-paid.js')).liveAutoPaidHosts(day, now),
      incident: (require('../resource-facts/llm-state-watch.js') as typeof import('../resource-facts/llm-state-watch.js')).liveStateWatchIo(stateRoot, 'GUARDIAN'),
      alert: body => {
        const { sendTelegramDirect } = require('../../domains/outbound-alert.js') as typeof import('../../domains/outbound-alert.js');
        // Reuse the CEO operations route; P0 bypasses quiet-hour deferral. Secrets travel on stdin only.
        return sendTelegramDirect(body, 'ops-alert', { sendRaw: (token, chat, text) => {
          try {
            const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
            const input = `url = ${JSON.stringify('https://api.telegram.org/bot' + token + '/sendMessage')}\nheader = "Content-Type: application/json"\ndata = ${JSON.stringify(JSON.stringify({ chat_id: chat, text }))}\n`;
            return JSON.parse(execFileSync('curl', ['--silent', '--max-time', '15', '--config', '-'], { input, encoding: 'utf8', timeout: 20000 })).ok === true;
          } catch { return false; }
        } });
      },
    },
    policyReach: (({ readReachRecord, startPolicyReachPush }) => ({ record: () => readReachRecord(stateRoot), send: () => { startPolicyReachPush(); } }))(require('../resource-facts/policy-reach.js') as typeof import('../resource-facts/policy-reach.js')),
    now, day: j.dayKey(now, tz), sent, mark,
    noLogin: () => (require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js')).codexAccountsWithoutLogin(),
    usage: () => {
      try {
        const u = require('../../statusline/sources/llm-usage.js') as typeof import('../../statusline/sources/llm-usage.js');
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        return (u.parseLlmUsageSnapshot(readFileSync(u.llmUsageCachePath(), 'utf8')) as UsageSnapshot | null)?.accounts ?? null;
      } catch { return null; }
    },
    credits: () => {
      try {
        const s = require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js');
        return Object.fromEntries(s.inspectCodexRotation().candidates.map(c => [`openai-codex:${c.name}`, typeof c.creditBalance === 'number' ? c.creditBalance : null]));
      } catch { return {}; }
    },
    // No global maintenance signal yet: OP/CEO enter it with `eln policy override set --scope '*' --action mode:maintenance`.
    maintenance: () => false,
    raise: (card, ref) => { try { return decisions().raiseOnce({ ...card, options: [...card.options], refs: [...card.refs, ref], raisedBy: { ...card.raisedBy } }, ref).id; } catch { return null; } },
    decided: (id) => {
      try {
        const e = decisions().list({ status: 'all' }).find(x => x.id === id);
        if (!e || e.status === 'open') return null;
        if (e.status === 'withdrawn') return { choice: 'withdrawn', human: false };
        return { choice: e.choice ?? '', human: e.decidedBy?.kind === 'human' };
      } catch { return null; }
    },
    journal: (rows) => { j.appendJournal(memory.root, rows); },
  };
};
