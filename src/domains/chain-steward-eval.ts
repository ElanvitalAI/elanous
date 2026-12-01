import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { lintAgentDir } from '../loop-agent/v3/agent-yaml.js';
import { readPluginYamlGeneratedManifest } from '../plugins/core/plugin-yaml.js';

export type ChainOutcome = 'confirming' | 'diverging' | 'inconclusive';

export interface ChainStewardReplayEvent {
  readonly tick: number;
  readonly chainId: string;
  readonly outcome: ChainOutcome;
  readonly regime: string;
  readonly evidenceRef: string;
}

export interface ChainStewardProposal {
  readonly proposalId: string;
  readonly kind: 'l1_remeasure_proposal';
  readonly cap: 'L1';
  readonly chainId: string;
  readonly divergingStreak: number;
  readonly tick: number;
  readonly evidenceRefs: readonly string[];
}

export interface ChainStewardFreeze {
  readonly freezeId: string;
  readonly kind: 'promotion_freeze';
  readonly fromRegime: string;
  readonly toRegime: string;
  readonly tick: number;
  readonly evidenceRef: string;
  readonly promotionFrozen: true;
}

export interface ChainStewardLedgerRow {
  readonly seq: number;
  readonly tick: number;
  readonly agentId: string;
  readonly action: 'l1_remeasure_proposal' | 'promotion_freeze';
  readonly chainId?: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

export interface ChainStewardReplayResult {
  readonly agentId: string;
  readonly lintOk: boolean;
  readonly lintErrors: readonly string[];
  readonly lintWarnings: readonly string[];
  readonly pluginCodeFiles: readonly string[];
  readonly proposals: readonly ChainStewardProposal[];
  readonly freezes: readonly ChainStewardFreeze[];
  readonly promotionFrozen: boolean;
  readonly ledger: readonly ChainStewardLedgerRow[];
  readonly canonicalHash: string;
}

const CODE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts',
  '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.sh', '.bash', '.zsh', '.rb', '.go', '.rs',
]);

/** Audit a loop-agent plugin directory to verify zero agent-specific code files exist. */
export function auditLoopAgentPluginZeroCode(pluginDir: string): string[] {
  const root = resolve(pluginDir);
  const codeFiles: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (CODE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        codeFiles.push(relative(root, fullPath).replace(/\\/g, '/'));
      }
    }
  };
  if (existsSync(root)) walk(root);
  return codeFiles.sort();
}

/** Generic policy-driven evaluator for any agent.yaml v3 chain-steward plugin instance (zero agent-specific TS). */
export function evaluateChainStewardReplay(
  pluginDir: string,
  agentSubpath: string,
  triggersSubpath: string,
  events: readonly ChainStewardReplayEvent[],
): ChainStewardReplayResult {
  const root = resolve(pluginDir);
  const agentDir = resolve(root, agentSubpath);
  const triggersDir = resolve(root, triggersSubpath);

  // Verify plugin.yaml <-> plugin.json parity and zero code files inside the plugin bundle.
  readPluginYamlGeneratedManifest(root);
  const pluginCodeFiles = auditLoopAgentPluginZeroCode(root);

  const lint = lintAgentDir(agentDir, { triggersDir });
  const compiled = lint.compiled;
  const agentId = compiled?.id ?? '';

  if (!lint.ok || !compiled) {
    const emptyHash = createHash('sha256')
      .update(JSON.stringify({ agentId, lintOk: false, lintErrors: lint.errors }))
      .digest('hex');
    return {
      agentId,
      lintOk: false,
      lintErrors: lint.errors,
      lintWarnings: lint.warnings,
      pluginCodeFiles,
      proposals: [],
      freezes: [],
      promotionFrozen: false,
      ledger: [],
      canonicalHash: emptyHash,
    };
  }

  const streakThreshold = Number(compiled.policies.diverging_streak_for_l1_proposal);
  const maxProposalsPerWindow = Number(compiled.policies.max_l1_proposals_per_window);
  const freezeOnRegimeTransition = Number(compiled.policies.regime_transition_freezes_promotion) > 0;
  if (!Number.isFinite(streakThreshold) || streakThreshold <= 0) {
    throw new Error('compiled agent.yaml must declare positive policies.diverging_streak_for_l1_proposal');
  }
  if (!Number.isFinite(maxProposalsPerWindow) || maxProposalsPerWindow <= 0) {
    throw new Error('compiled agent.yaml must declare positive policies.max_l1_proposals_per_window');
  }

  const streaks = new Map<string, string[]>();
  const proposals: ChainStewardProposal[] = [];
  const freezes: ChainStewardFreeze[] = [];
  const ledger: ChainStewardLedgerRow[] = [];
  let prevRegime: string | null = null;
  let promotionFrozen = false;
  let seq = 0;

  for (const ev of events) {
    if (ev.outcome === 'diverging') {
      const refs = streaks.get(ev.chainId) ?? [];
      refs.push(ev.evidenceRef);
      streaks.set(ev.chainId, refs);
      if (refs.length === streakThreshold && proposals.length < maxProposalsPerWindow) {
        const proposal: ChainStewardProposal = {
          proposalId: `l1:${agentId}:${ev.chainId}:t${ev.tick}`,
          kind: 'l1_remeasure_proposal',
          cap: 'L1',
          chainId: ev.chainId,
          divergingStreak: refs.length,
          tick: ev.tick,
          evidenceRefs: [...refs],
        };
        proposals.push(proposal);
        seq += 1;
        ledger.push({
          seq,
          tick: ev.tick,
          agentId,
          action: 'l1_remeasure_proposal',
          chainId: ev.chainId,
          detail: {
            proposalId: proposal.proposalId,
            divergingStreak: proposal.divergingStreak,
            evidenceRefs: proposal.evidenceRefs,
          },
        });
      }
    } else {
      streaks.set(ev.chainId, []);
    }

    if (prevRegime !== null && ev.regime !== prevRegime && freezeOnRegimeTransition) {
      promotionFrozen = true;
      const freeze: ChainStewardFreeze = {
        freezeId: `freeze:${agentId}:${prevRegime}-to-${ev.regime}:t${ev.tick}`,
        kind: 'promotion_freeze',
        fromRegime: prevRegime,
        toRegime: ev.regime,
        tick: ev.tick,
        evidenceRef: ev.evidenceRef,
        promotionFrozen: true,
      };
      freezes.push(freeze);
      seq += 1;
      ledger.push({
        seq,
        tick: ev.tick,
        agentId,
        action: 'promotion_freeze',
        chainId: ev.chainId,
        detail: {
          freezeId: freeze.freezeId,
          fromRegime: freeze.fromRegime,
          toRegime: freeze.toRegime,
          evidenceRef: freeze.evidenceRef,
        },
      });
    }
    prevRegime = ev.regime;
  }

  const payload = {
    agentId,
    lintOk: true,
    pluginCodeFiles,
    proposals,
    freezes,
    promotionFrozen,
    ledger,
  };
  const canonicalHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  return {
    ...payload,
    lintErrors: lint.errors,
    lintWarnings: lint.warnings,
    canonicalHash,
  };
}
