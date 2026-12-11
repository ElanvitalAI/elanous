// AGENT-LINT-REFUSED-SILENT (0.4.12 P0 · OP 12-11) — two scenes on the real code paths:
//   ① pregate: a throwaway git repo carrying the shipped DSP package · a PR that names a policy the agent.yaml does not declare
//      (the #44652 shape) → runAgentLintGate rc 1 · a PR outside the watch globs → 0 · a lint-clean edit to agent.yaml → 0 ·
//      a refusal main already carries (goal.yaml drift) under an unrelated policy edit → 0 (new refusals only).
//   ② runtime: supervisorTick on the refused package → ONE open incident `agent-yaml-refused:dsp` (owner from the policy · a second
//      refused tick merges) · the fleet audit counts the freshly-ticked agent as «틱 정지 (lint REFUSED)» · the fixed package's
//      next tick resolves the incident and the audit flag clears.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { loadAgentLintGatePolicy, lintRefusedKey, openLintRefusals, runAgentLintGate } from '../../../loop-agent/v3/agent-lint-gate.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { readIncidents } from '../../../kit/incident/index.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';
import { judgeFleet, readFleetReading, whyLine, type FleetPolicy } from '../../../kit/fleet-audit/index.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const AGENT = 'dsp';
const GOOD_REF = '$policies.working_hands_ratio_min';
const BAD_REF = '$policies.ready_to_claim_per_hour_min_typo';
const T0 = Date.parse('2026-12-11T04:24:00.000Z');
const MIN = 60_000;

/** The audit's numbers for this scene (sim data — the shipped auditor reads its own agent.yaml). */
const AUDIT: FleetPolicy = {
  windowMin: 60, staleTickMin: 45, staleCadenceX: 3, watchOnlyBreachMin: 60, falseGreenUnactedMin: 3, rungWaitMin: 30, healMaxPerTick: 3,
  redWatchOnlyMin: 3, redAfterMin: 60, partial: 0.5, summaryLinesMax: 8,
  weights: { outcome: 30, response: 20, proactive: 15, robust: 15, judgment: 10, sustain: 10 },
};

const seedPackage = (graphs: string): void => {
  cpSync(join(REPO, 'graphs', 'loop-agents', AGENT), join(graphs, 'loop-agents', AGENT), { recursive: true });
  mkdirSync(join(graphs, 'policies'), { recursive: true });
  cpSync(join(REPO, 'graphs', 'policies', 'agent-lint-gate.yaml'), join(graphs, 'policies', 'agent-lint-gate.yaml'));
  writeFileSync(join(graphs, 'policies', 'unrelated.yaml'), 'schema: 1\nvalue: 1\n');
};
const edit = (file: string, from: string, to: string): void => {
  const text = readFileSync(file, 'utf8');
  if (!text.includes(from)) throw new Error(`sim seed: ${from} not in ${file}`);
  writeFileSync(file, text.replace(from, to));
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'AGENT-LINT-REFUSED-SILENT',
    title: 'A PR that makes a loop agent lint REFUSED is RED at pregate; a refused tick is an incident row and an audited tick stop',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });
      const fail = (reason: string, diff: string) => ({ ok: false as const, reason, diff });

      // ── scene ① pregate ──────────────────────────────────────────────────────────────────────────────────────
      const repo = join(root, 'repo');
      mkdirSync(repo, { recursive: true });
      const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@invalid' } });
      git('init', '-q', '-b', 'main');
      seedPackage(join(repo, 'graphs'));
      writeFileSync(join(repo, 'README.md'), 'sim\n');
      git('add', '-A'); git('commit', '-q', '-m', 'base');
      const agentYaml = join(repo, 'graphs', 'loop-agents', AGENT, 'agent.yaml');
      const gate = (branch: string, change: () => void): { rc: number; lines: string[] } => {
        git('checkout', '-q', '-B', branch, 'main');
        change();
        git('add', '-A'); git('commit', '-q', '-m', branch);
        const lines: string[] = [];
        const rc = runAgentLintGate({ cwd: repo, base: 'main', log: l => lines.push(l) });
        git('checkout', '-q', 'main');
        return { rc, lines };
      };
      const broken = gate('pr-undeclared-policy', () => edit(agentYaml, GOOD_REF, BAD_REF));
      const outside = gate('pr-readme', () => writeFileSync(join(repo, 'README.md'), 'sim 2\n'));
      const clean = gate('pr-clean-edit', () => writeFileSync(agentYaml, `${readFileSync(agentYaml, 'utf8')}# sim: a lint-clean edit\n`));
      // main already refused (goal.yaml drift) — an unrelated policy edit inherits it, never owns it
      edit(join(repo, 'graphs', 'loop-agents', AGENT, 'goal.yaml'), 'cooldown_min: 45', 'cooldown_min: 46');
      git('add', '-A'); git('commit', '-q', '-m', 'main drifts');
      const inherited = gate('pr-unrelated-policy', () => writeFileSync(join(repo, 'graphs', 'policies', 'unrelated.yaml'), 'schema: 1\nvalue: 2\n'));
      ctx.recorder.event('gate.agent-lint-refused.pregate', { broken: broken.rc, outside: outside.rc, clean: clean.rc, inherited: inherited.rc });
      if (broken.rc !== 1 || !broken.lines.some(l => l.includes(`${AGENT}:`) && l.includes('ready_to_claim_per_hour_min_typo'))) return fail('pregate: undeclared policy ref not RED', JSON.stringify(broken));
      if (outside.rc !== 0) return fail('pregate: an unwatched change went RED', JSON.stringify(outside));
      if (clean.rc !== 0) return fail('pregate: a lint-clean agent.yaml edit went RED', JSON.stringify(clean));
      if (inherited.rc !== 0) return fail('pregate: an inherited main refusal blamed on the PR', JSON.stringify(inherited));

      // ── scene ② runtime ──────────────────────────────────────────────────────────────────────────────────────
      const stateRoot = join(root, 'state');
      const cards = join(root, 'runtime', 'graphs', 'loop-agents');
      seedPackage(join(root, 'runtime', 'graphs'));
      const runtimeYaml = join(cards, AGENT, 'agent.yaml');
      edit(runtimeYaml, GOOD_REF, BAD_REF);
      const incidents = liveIncidentIo(stateRoot, () => 1);
      if (!incidents) return fail('runtime: incident policy unreadable', 'liveIncidentIo null');
      const card = loadCard(AGENT, cards);
      const body: AgentBody = { observe: () => ({ kpi: null, subjects: [], facts: [] }), plan: () => [], actions: {} };
      const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, AGENT, card.supervisor), post: () => 1, beat: () => {}, incidents };
      const open = () => readIncidents(incidents).filter(i => i.key === lintRefusedKey(AGENT) && i.state !== 'resolved');
      const audit = (at: Date) => {
        const refusals = openLintRefusals(incidents);
        const r = readFleetReading(stateRoot, { id: AGENT, l0: card.supervisor, trigger: null, cadenceMin: null }, at, AUDIT.windowMin);
        if (!r) return null;
        const refusal = refusals.get(AGENT);
        return judgeFleet([refusal ? { ...r, lintRefused: refusal.detail } : r], AUDIT, at)[0]!;
      };
      await supervisorTick(card, body, ports, new Date(T0), cards);
      await supervisorTick(card, body, ports, new Date(T0 + 5 * MIN), cards);
      const rows = open();
      const owner = loadAgentLintGatePolicy().incidentOwner;
      ctx.recorder.event('gate.agent-lint-refused.runtime', { open: rows.length, owner: rows[0]?.owner ?? null, count: rows[0]?.meta.count ?? null });
      if (rows.length !== 1 || rows[0]!.owner !== owner || rows[0]!.meta.count !== 2) return fail('runtime: refused ticks did not leave one open incident (merged)', JSON.stringify(rows.map(r => ({ owner: r.owner, count: r.meta.count }))));
      const stopped = audit(new Date(T0 + 6 * MIN));
      if (!stopped || !stopped.flags.includes('tick-stale') || !whyLine(stopped).includes('lint REFUSED')) return fail('runtime: audit did not count the refused agent as 틱 정지', JSON.stringify(stopped?.flags ?? null));
      edit(runtimeYaml, BAD_REF, GOOD_REF);
      await supervisorTick(card, body, ports, new Date(T0 + 10 * MIN), cards);
      const healed = audit(new Date(T0 + 11 * MIN));
      ctx.recorder.event('gate.agent-lint-refused.healed', { open: open().length, flags: healed?.flags ?? null });
      if (open().length !== 0) return fail('runtime: clean tick did not resolve the incident', `${open().length} open`);
      if (!healed || healed.flags.includes('tick-stale')) return fail('runtime: audit still flags the healed agent', JSON.stringify(healed?.flags ?? null));
      return { ok: true };
    },
  },
];
