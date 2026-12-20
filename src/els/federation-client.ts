import { tickTimeoutMs, TickBudgetExpired } from '../kit/tick-clock/index.js';
// Federation reads for live loops, kits and the els CLI (CHAIN-CUT-9): the federated pane list across this host, the
// registered hosts and herdr. Moved verbatim out of src/cli/els-cli.ts (which re-exports these) so nothing in the app
// has to import the CLI entry to read the federation.
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { requestEls } from './client.js';
import { createFederation } from './federation.js';
import { withHerdrHost } from './herdr-host.js';
import { deriveHostsFromWorldLedger, elsHostsPath, fetchHostJson, loadHostRegistry, type HostRegistry } from './hosts.js';
import { loadRemoteLsPolicyForState } from './remote-ls-policy.js';
import { elsHostName, elsSocketPath } from './protocol.js';

// 출처: the receiving owner renders the pane's screen to check it is not busy before it answers (≤ the 10 s local request).
const DO_TIMEOUT_MS = 8_000;

/** This machine's HQ identity (`elanous hq host` — e.g. «mshq»), which federation.yaml uses for it. Never fails the list. */
function selfAliases(): string[] {
  try { return [(require('../hq/hq.js') as typeof import('../hq/hq.js')).hqLocalHostName()]; } catch { return []; }
}

export function federation(registry?: HostRegistry, stateRoot = elanousStateRoot()) {
  const localHost = elsHostName();
  const effectiveRegistry = registry ?? loadHostRegistry(elsHostsPath(stateRoot));
  const resolvedRegistry = deriveHostsFromWorldLedger({
    stateRoot,
    selfHost: localHost,
    selfAliases: selfAliases(),
    existing: effectiveRegistry,
    syncFile: true,
  });
  // ELS-ONE-SPACE ④ — the herdr panes of this machine are one more host (`herdr:`) in the same list when herdr is here.
  // Isolated custom stateRoots (sim/tests) must not probe the host's ambient herdr daemon even when HERDR_ENV=1.
  const isAmbientState = stateRoot === elanousStateRoot();
  const isolatedEnv: NodeJS.ProcessEnv = { ...process.env, HERDR_ENV: '' };
  const timeout = (cap: number): number => {
    const remaining = tickTimeoutMs(cap);
    if (remaining <= 0) throw new TickBudgetExpired();
    return remaining;
  };
  const hosts = withHerdrHost({
    env: isAmbientState ? process.env : isolatedEnv,
    registry: resolvedRegistry,
    fetchJson: (host, path) => fetchHostJson(host, path, timeout(loadRemoteLsPolicyForState(stateRoot).timeoutMs)),
    postJson: (host, path, payload) => fetchHostJson(host, path, timeout(DO_TIMEOUT_MS), payload),
  });
  return createFederation({
    localHost,
    askLocal: (request) => {
      const ms = timeout(Infinity);
      return requestEls(elsSocketPath(stateRoot), request, Number.isFinite(ms) ? ms : undefined);
    },
    ...hosts,
  });
}

/** FED-OBSERVE: the whole `els ls` answer (panes ⊕ workspaces) for `eln fed snapshot|chatlog` — null when unreadable. */
/**
 * LOOP-AGENT-SPACE (대표 11-30 08:2x): the loop agents as `els ls` rows (kind=loop · under the space their agent.yaml declares, else
 * their L0 seat's) — state (alive · stalled · never · off) · last tick age · unread · the open view tab. Read from the agent.yaml
 * tree ⊕ each agent home ⊕ the mail ledger (read-only) by the CLI: the els server keeps no loop state (els stays light).
 */
export async function loopRowsForListing(listing: { panes?: unknown[]; workspaces?: unknown[] }, tail?: typeof import('../loop-agent/v3/organ-view.js').readJsonlTail): Promise<{ loops: unknown[]; organs?: unknown[] } | { loopsError: string }> {
  try {
    const lv = await import('../loop-agent/v3/loop-view.js');
    const { cardsRoot } = await import('../loop-agent/card.js');
    const { loadOrgMap } = await import('../org/org-map.js');
    const { readUnreadCount } = await import('../msg/msg-store.js');
    const { defaultMsgStorePath } = await import('../msg/msg-path.js');
    const msgPath = defaultMsgStorePath();
    const unread = (addresses: readonly string[]): number | null => {
      let n = 0;
      for (const a of addresses) { const c = readUnreadCount(a, msgPath); if (c === null) return null; n += c; }
      return n;
    };
    const loops = lv.loopElsRows({ cardsRoot: cardsRoot(), stateRoot: effectiveInstanceRoot(), now: new Date(), policy: lv.loadLoopViewPolicy(), org: loadOrgMap().org,
      listing: listing as import('../loop-agent/v3/loop-view.js').ElsListing, unread });
    // OP-ELAN-VIEW: the organ views (kind=organ · «★ OP 엘란(기관)») — an unreadable organ never hides the loop rows
    let organs: unknown[] = [];
    try {
      const ov = await import('../loop-agent/v3/organ-view.js');
      const { resolve } = await import('node:path');
      organs = ov.organElsRows({ tail, repo: resolve(import.meta.dir, '../..'), stateRoot: effectiveInstanceRoot(), now: new Date(), decls: ov.loadOrganViewPolicy(),
        listing: listing as Parameters<typeof ov.organElsRows>[0]['listing'] });
    } catch { /* «모름»: no organ rows */ }
    return { loops, organs };
  } catch (error) { return { loopsError: error instanceof Error ? error.message : String(error) }; }
}

export async function federationListing(): Promise<{ panes: Record<string, unknown>[]; workspaces: Record<string, unknown>[] } | null> {
  try {
    const answer = await federation().list();
    if (answer.exitCode !== 0) return null;
    const parsed = JSON.parse(answer.message) as { panes?: Record<string, unknown>[]; workspaces?: Record<string, unknown>[] };
    return { panes: parsed.panes ?? [], workspaces: parsed.workspaces ?? [] };
  } catch { return null; }
}

export function parseFederationPoolPanes(message: string): readonly { seat?: unknown; status?: unknown }[] | null {
  try {
    const panes = (JSON.parse(message) as { panes?: unknown } | null)?.panes;
    return Array.isArray(panes) && panes.every((pane) => pane !== null && typeof pane === 'object' && !Array.isArray(pane)) ? panes : null;
  } catch { return null; }
}

export async function federationPanesForPool(): Promise<readonly { seat?: unknown; status?: unknown }[] | null> {
  try {
    const answer = await federation().list();
    if (answer.exitCode !== 0) return null;
    return parseFederationPoolPanes(answer.message);
  } catch { return null; }
}

/** STUCK-HAND-DETECTION — one pane's screen through the federation (local or a registered host) · null = not readable. */
export async function federationReadScreen(address: string): Promise<string | null> {
  try {
    const answer = await federation().read(address);
    return answer.exitCode === 0 ? answer.message : null;
  } catch { return null; }
}

/**
 * DSP-OBSERVE-HOT-PATH — many panes' screens through ONE federation (one host-registry derivation for the whole batch).
 * {@link federationReadScreen} builds a federation per pane, and each build re-derives the host registry from the world ledger
 * (resource-ledger/events.jsonl · 150 MB): DSP's stuck-hands read paid that once per non-working hand pane (55 s of a 252 s
 * observe at HQ load 60). Same answers per address (null = not readable) · at most `concurrency` reads in flight.
 */
export async function federationReadScreens(addresses: readonly string[], concurrency: number,
  make: () => Pick<ReturnType<typeof federation>, 'read'> = () => federation()): Promise<ReadonlyMap<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!addresses.length) return out;
  let fed: Pick<ReturnType<typeof federation>, 'read'>;
  try { fed = make(); } catch { for (const a of addresses) out.set(a, null); return out; }
  const todo = [...new Set(addresses)];
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, async () => {
    while (next < todo.length) {
      const address = todo[next++]!;
      try {
        const answer = await fed.read(address);
        out.set(address, answer.exitCode === 0 ? answer.message : null);
      } catch { out.set(address, null); }
    }
  }));
  return out;
}

/** HAND-QUESTION-AUTO-CONTINUE — type one line into a pane through the federation (local owner or a registered host). */
export async function federationDo(address: string, text: string, from: string): Promise<{ ok: boolean; line: string }> {
  try {
    const answer = await federation().do(address, text, from);
    return { ok: answer.exitCode === 0, line: answer.message.slice(0, 200) };
  } catch (error) { return { ok: false, line: String(error).slice(0, 200) }; }
}

/** STUCK-HAND-DETECTION — the federation pane rows (address · host · seat · cwd · status · kind) · null = els does not answer. */
export async function federationPaneRows(): Promise<readonly Record<string, unknown>[] | null> {
  try {
    const answer = await federation().list();
    if (answer.exitCode !== 0) return null;
    return parseFederationPoolPanes(answer.message) as readonly Record<string, unknown>[] | null;
  } catch { return null; }
}
