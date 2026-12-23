// DESKTOP-WIN-CODE-BRAIN-WSL (P0 · 12-10 22:4x Windows 11 zero-base): a special code also connects the Elanous brain.
// applyClassLlm (codex-setup.ts) points Codex at the class key — the Elanous daemon never read it, so the daemon stayed in setup
// mode and the desktop looped back to «Connect your AI» (2× on Windows ⊕ WSL). The brain reads provider keys from the vault: a class
// key whose provider is a key row of ai-connect.yaml (`key_provider` → `key_env`, e.g. openrouter → OPENROUTER_API_KEY) is saved
// there — in the environment the daemon runs in (native: here · Windows ⊕ WSL: inside WSL through `eln grant adopt --stdin`).
//
// Ownership: the vault id is written only when it is empty or holds the key an earlier code put there (sha in the brain state file
// next to the seats file) — a key the person saved themselves is never replaced (their brain already has that provider). Undo
// removes only what a code put there. Relay delivery registers a fallback route and keeps its token in the seat file.
//
// 세 얼굴: 관측 = the result's `detail` (never a key) · 판단 근거 = ai-connect.yaml key rows ⊕ the brain state file / 수복과 인계 =
// undoClassBrain (seat removed / released) · a key a person owns is left as it is.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ClassLlmSetup } from './codex-setup.js';
import type { SeatEntry } from './seat-state.js';
import { readSeats, seatsFile } from './seat-state.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';

export interface BrainVault {
  get(id: string): Promise<string | undefined>;
  set(id: string, value: string): Promise<void>;
  delete(id: string): Promise<boolean>;
}
export interface BrainSetupDeps {
  vault: BrainVault;
  /** <instance>/compute-grant/brain.json — which vault id a code wrote (sha of the value only). */
  statePath: string;
  /** The vault id for a provider's key (ai-connect.yaml `key_provider` → `key_env`) · null = no key row for it. */
  keyIdFor(provider: string): string | null;
  /** DESKTOP-CODE-BRAIN-PROVIDER — point llm.provider at the key's provider when the configured one has no usable route
   *  (onboarding/brain-route.ts pointBrainAt) · returns the line for the person. Absent = config untouched. */
  pointBrain?(provider: string, opts?: { newKey?: boolean }): Promise<string>;
}
interface RelayRoute { grant: string; seat: string; apiBase: string; model: string }
interface BrainState { entries: Array<{ grant: string; vaultId: string; sha256: string }>; relay?: RelayRoute }

/** Resolve only routes registered for a still-present, unexpired seat. The token stays in seats.json. */
export function readRelayBrain(seatsPath = seatsFile(effectiveInstanceRoot())): (RelayRoute & { token: string }) | null {
  const route = readBrainState(brainStatePath(seatsPath)).relay;
  if (!route) return null;
  const seat = readSeats(seatsPath).find((s) => s.grant === route.grant && s.seat === route.seat);
  if (!seat || !seat.token?.startsWith('egs_') || !(Date.parse(seat.until) > Date.now()) || !validRelayBase(seat.relay, route.apiBase)) return null;
  return { ...route, token: seat.token };
}

function validRelayBase(relay: string, apiBase: string): boolean {
  try {
    const r = new URL(relay);
    const a = new URL(apiBase);
    return (r.protocol === 'https:' || r.protocol === 'http:') && !r.username && !r.password && !r.search && !r.hash &&
      a.href === `${r.href.replace(/\/$/, '')}/llm/openai/v1` && !a.username && !a.password;
  } catch { return false; }
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const brainStatePath = (seatsPath: string) => join(dirname(seatsPath), 'brain.json');

function readBrainState(path: string): BrainState {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<BrainState>;
    return { entries: Array.isArray(v.entries) ? v.entries : [], ...(v.relay ? { relay: v.relay } : {}) };
  } catch { return { entries: [] }; }
}
function writeBrainState(path: string, state: BrainState): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export type BrainResult = { ok: true; vaultId: string; changed: boolean; detail: string } | { ok: false; detail: string };

/** Connect the Elanous brain with a class code's key (the daemon reads it after its next restart). Never logs the key. */
export async function applyClassBrain(llm: Pick<ClassLlmSetup, 'provider' | 'key'> & Partial<Pick<ClassLlmSetup, 'apiBase' | 'model'>> & { via?: string }, grant: string, deps: BrainSetupDeps, seat?: SeatEntry): Promise<BrainResult> {
  if (llm.via === 'relay' && (llm.provider === 'openrouter-relay' || llm.provider === 'openrouter') && seat && seat.grant === grant && seat.token === llm.key && seat.token.startsWith('egs_') && llm.apiBase && llm.model && validRelayBase(seat.relay, llm.apiBase)) {
    const state = readBrainState(deps.statePath);
    const route = { grant, seat: seat.seat, apiBase: llm.apiBase, model: llm.model };
    const changed = JSON.stringify(state.relay) !== JSON.stringify(route);
    writeBrainState(deps.statePath, { ...state, relay: route });
    return { ok: true, vaultId: '', changed, detail: 'Elanous brain relay registered; restart the daemon' };
  }
  const r = await keyIntoBrain(llm, grant, deps);
  if (!r.ok || !deps.pointBrain) return r;
  // the key is in the vault (the code's or the person's own) — the configured provider must be one that can use a key here
  // newKey only when this code just wrote the vault key (a person's own key that was kept is not «new»)
  const route = await deps.pointBrain(llm.provider, { newKey: r.changed }).catch((e) => `brain provider not changed: ${String((e as Error)?.message ?? e)}`);
  return { ...r, detail: `${r.detail} · ${route}` };
}

async function keyIntoBrain(llm: Pick<ClassLlmSetup, 'provider' | 'key'> & { via?: string }, grant: string, deps: BrainSetupDeps): Promise<BrainResult> {
  if (llm.via === 'relay') return { ok: false, detail: 'this code reaches AI through its relay — the Elanous brain needs a key code (or connect a provider)' };
  const vaultId = deps.keyIdFor(llm.provider);
  if (!vaultId) return { ok: false, detail: `the Elanous brain has no key row for «${llm.provider}»` };
  const key = llm.key.trim();
  if (!key) return { ok: false, detail: 'the code came without a key' };
  const state = readBrainState(deps.statePath);
  const current = await deps.vault.get(vaultId);
  if (current && sha(current) === sha(key)) {
    // already this key (a second adopt of the same seat) — nothing to write
    return { ok: true, vaultId, changed: false, detail: `Elanous brain already uses this code (${vaultId})` };
  }
  const ours = current ? state.entries.some((e) => e.vaultId === vaultId && e.sha256 === sha(current)) : false;
  if (current && !ours) return { ok: true, vaultId, changed: false, detail: `You already have your own ${vaultId} — the Elanous brain keeps using it; the code is kept for your other tools` };
  await deps.vault.set(vaultId, key);
  writeBrainState(deps.statePath, { ...state, entries: [...state.entries.filter((e) => e.vaultId !== vaultId), { grant, vaultId, sha256: sha(key) }] });
  return { ok: true, vaultId, changed: true, detail: `Elanous brain connected with the code (${vaultId})` };
}

/** Take a code's key out of the brain again — only the value that code put there (a person's own key stays). */
export async function undoClassBrain(grant: string, deps: Pick<BrainSetupDeps, 'vault' | 'statePath'>): Promise<{ removed: boolean }> {
  const state = readBrainState(deps.statePath);
  const mine = state.entries.filter((e) => e.grant === grant);
  const relayRemoved = state.relay?.grant === grant;
  if (!mine.length && !relayRemoved) return { removed: false };
  let removed = relayRemoved;
  for (const e of mine) {
    const v = await deps.vault.get(e.vaultId);
    if (v && sha(v) === e.sha256) removed = (await deps.vault.delete(e.vaultId)) || removed;
  }
  writeBrainState(deps.statePath, { entries: state.entries.filter((e) => e.grant !== grant), ...(!relayRemoved && state.relay ? { relay: state.relay } : {}) });
  return { removed };
}
