// WEAVE-USER-BUILDS-BY-WORDS — C2: the person sees what it will cost and which accounts it uses
// before the first live run. A draft weave declares its live plan on its Elans: every `agent`
// node names the account it uses (`account:`) and its per-run cost estimate (`costUsd:`).
// This preview adds that plan up — the total a live run would spend, the accounts it would bill,
// and any Elan that stayed silent. Play in the sim universe is always free (`costUsd` 0,
// «0원 Play»); this is what the press that makes the draft live would spend.
import { parse } from 'yaml';

export interface WeaveLiveElan {
  readonly node: string;
  readonly account: string | null;
  readonly costUsd: number | null;
}

export interface WeaveLivePreview {
  /** How many Elans (agent nodes) the draft would run live. */
  readonly elans: number;
  /** The summed per-run `costUsd` the Elans declare (a declared estimate, never a bill). */
  readonly costUsd: number;
  /** The distinct accounts the Elans use, sorted. */
  readonly accounts: readonly string[];
  /** Elans that declared no account or no costUsd — flagged, never guessed. */
  readonly missing: readonly WeaveLiveElan[];
}

const EMPTY: WeaveLivePreview = { elans: 0, costUsd: 0, accounts: [], missing: [] };

const round = (usd: number): number => Math.round(usd * 1e6) / 1e6;

/** The agent (Elan) nodes of a draft weave — total over YAML that is not a weave. */
function elanNodes(draftYaml: string): Array<{ id: string; account: unknown; costUsd: unknown }> {
  try {
    const doc = parse(draftYaml) as { nodes?: unknown } | null;
    if (!doc || !Array.isArray(doc.nodes)) return [];
    return doc.nodes.filter((node): node is { id: string; account: unknown; costUsd: unknown } =>
      !!node && typeof node === 'object' && !Array.isArray(node)
      && typeof (node as { id?: unknown }).id === 'string'
      && (node as { type?: unknown }).type === 'agent',
    );
  } catch {
    return [];
  }
}

/** Sum a draft weave's declared live plan — what it will cost and which accounts it uses. */
export function previewWeaveLive(draftYaml: string): WeaveLivePreview {
  if (typeof draftYaml !== 'string' || !draftYaml.trim()) return EMPTY;
  const nodes = elanNodes(draftYaml);
  if (!nodes.length) return EMPTY;
  const missing: WeaveLiveElan[] = [];
  const accounts = new Set<string>();
  let costUsd = 0;
  for (const node of nodes) {
    const account = typeof node.account === 'string' && node.account.trim() ? node.account.trim() : null;
    const cost = typeof node.costUsd === 'number' && Number.isFinite(node.costUsd) && node.costUsd >= 0 ? node.costUsd : null;
    if (account === null || cost === null) missing.push({ node: node.id, account, costUsd: cost });
    if (account !== null) accounts.add(account);
    if (cost !== null) costUsd = round(costUsd + cost);
  }
  return { elans: nodes.length, costUsd, accounts: [...accounts].sort(), missing };
}