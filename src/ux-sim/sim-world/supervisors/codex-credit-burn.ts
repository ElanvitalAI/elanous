import { Command } from 'commander';
import { registerUsageCommand } from '../../../cli/usage-cli.js';
import { runHqToolDoor } from '../../../kit/remote-hand/hq-tool-door.js';
import { readHqGuardianState } from '../../../kit/resource-facts/llm-state-watch.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { llmAccountDecision, readLlmPolicyEvents, resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { runFuelPhase, type FuelPhasePorts } from '../../../guardian-agent/fuel-phase-run.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { codexHourlyCreditSpend } from '../../../kit/resource-facts/codex-credit-usage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = ['burn-dedup', 'all-exhausted', 'alert-retry', 'stale-state'].map<SimWorldScenario>(edge => ({
  id: `CODEX-CREDIT-${edge.toUpperCase()}`, title: `Fuel tick: ${edge}`,
  async run({ recorder }) {
    const root = mkdtempSync(join(tmpdir(), 'credit-burn-'));
    const env = { LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'overlay.yaml'), RESOURCE_FACTS_LEDGER: join(root, 'ledger.jsonl'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    writeFileSync(env.LLM_ACCOUNT_POLICY_PACK, llmAccountsViewYaml(join(import.meta.dir, '../../../../graphs/policies/llm')));
    Object.assign(process.env, env); resetLlmAccountPackCache(); resetLlmDecisionCache();
    try {
      const pack = loadLlmAccountPack().pack!;
      const names = pack.providers['openai-codex']!.order;
      const paid = names.find(n => pack.providers['openai-codex']!.accounts[n]!.credits === true)!;
      const id = `openai-codex:${paid}`;
      const sent: Record<string, string> = {}, messages: { at: number; body: string }[] = [];
      const incident: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
      let clock = Date.parse('2026-12-22T00:00:00Z'), balance = 11449, attempts = 0;
      const ports = (): FuelPhasePorts => ({ now: new Date(clock), day: '2026-12-22', sent, mark: (k, v) => { sent[k] = v; },
        usage: () => names.map(account => ({ provider: 'codex', account, usedPercent: account === paid || edge === 'all-exhausted' ? 100 : 26, status: 'ok' })),
        credits: () => ({ [id]: balance }), maintenance: () => false, raise: () => null, decided: () => null, journal: () => {}, paceStateDir: root, ledgerPath: env.RESOURCE_FACTS_LEDGER,
        creditBurn: { incident, sources: edge === 'stale-state' ? { [id]: ['HQ hands (usage)', 'relay', 'pad:sim-pad'] } : {}, alert: body => { if (edge === 'alert-retry' && attempts++ === 0) return false; messages.push({ at: clock, body }); return true; } },
      });
      runFuelPhase(ports()); clock += 60000; balance = 10781;
      const firstDrop = clock;
      runFuelPhase(ports()); clock += 60000; balance -= 1; runFuelPhase(ports());
      resetLlmDecisionCache();
      const snapshot = await runHqToolDoor('llm-state', { argsB64: Buffer.from('{}').toString('base64') }, { env: { ELANOUS_REMOTE_HOST: 'sim-pad', ELANOUS_TRACK: 'SIM' }, now: () => clock });
      const remote = readHqGuardianState('sim-hq', () => snapshot.answer.ok ? snapshot.answer.result : null);
      if (edge !== 'all-exhausted' && !remote.overrides?.some(o => o.scope === id && o.action === 'skip')) return { ok: false, diff: 'HQ override did not cross the remote snapshot door' };
      const now = edge === 'stale-state' ? new Date(clock + (pack.levels.stateMaxAgeMin! + 1) * 60000) : new Date(clock);
      const decision = llmAccountDecision(undefined, now), account = decision.accounts.find(a => a.id === id)!;
      const cases = readIncidents(incident).filter(c => c.key.startsWith('codex-credit-burn-sibling-room'));
      const spend = codexHourlyCreditSpend(readLlmPolicyEvents().events);
      const ok = edge === 'all-exhausted' ? messages.length === 0 && cases.length === 0 && account.credits.value
        : messages.length === (edge === 'stale-state' ? 2 : 1) && (edge !== 'stale-state' || messages[1]!.body.includes('although GUARDIAN banned it')) && messages[0]!.at - firstDrop <= pack.levels.creditBurnAlertMin! * 60000 && messages[0]!.body.includes(edge === 'stale-state' ? 'pad:sim-pad' : 'unknown host') && cases.length === 1 && cases[0]!.owner === 'GUARDIAN' && cases[0]!.meta.severity === 'P0' && account.skip.value && !account.credits.value && (edge !== 'stale-state' || account.level === 'L0');
      const command = new Command(), output: string[] = [];
      registerUsageCommand(command, { collect: async () => ({ rows: [], accountCounts: { codex: 0, grok: 0, openrouter: 0 } }), creditPlan: () => null, authoringPay: () => null, hourlyCredits: () => codexHourlyCreditSpend(readLlmPolicyEvents().events), readRunLogs: () => [], out: { log: line => output.push(line) } });
      await command.parseAsync(['usage'], { from: 'user' });
      if (!output.some(line => line.includes(`${id} | 669 | ${edge === 'stale-state' ? 'HQ hands (usage), relay, pad:sim-pad' : 'unknown host'}`))) return { ok: false, diff: 'Hourly account spend missing from usage output' };
      const observed = spend.reduce((sum, r) => sum + r.credits, 0);
      recorder.event('credit-burn', { edge, alerts: messages.length, incidents: cases.length, observed, skipped: account.skip.value });
      return ok && observed === 669 ? { ok: true } : { ok: false, reason: 'Fuel burn contract violated', diff: JSON.stringify({ messages, cases, account, spend }) };
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      resetLlmAccountPackCache(); resetLlmDecisionCache(); rmSync(root, { recursive: true, force: true });
    }
  },
}));
