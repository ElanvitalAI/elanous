// CANVAS-PORT-BROWSER-PROFILE (0.4.12 · 내부 문서 `WORKFLOW-CANVAS` §6 ④ · ELANOUS-BROWSER §8 PROFILES) — the browser
// port of a weave node.
//
// S: a weave node that drives a browser had no way to say «in which box»: it ran in whatever jar the browser body had —
//    for a person that can be their own default profile, with every sign-in they own.
// C: the words already exist — a session is `machine` (the app's own cookie jar) or `human` (the person's shared tabs, first
//    use needs their consent) (graphs/policies/browser-contract.yaml `bodies.*.session`), and a profile is one named box
//    (ELANOUS-BROWSER-PROFILES #42941: name pattern · `persist:elanous-browser-<name>` partition). YAML is canon; the port must
//    lower like the other node ports (connectors) and must never fall back to a default profile.
// Q: how does `browser: { profile, session }` on a node reach the browser body, refuse a default box, stop a human session that
//    has no consent before any tab is touched, and leave every action recorded against that profile id?
// A: three pieces, no new node kind, no new execution path —
//    · `parseBrowserPort(raw)` — the lowering check (lower.ts): a profile name (never `default`) ⊕ a session word; the lowered
//      node input carries `browser: { profile, session, partition }`.
//    · `withBrowserProfile(provider, deps)` — a capability provider wrapper (the same `invoke` boundary the runner already
//      dispatches through): no port → refused (no default box) · human session without consent → `needs-human` with a consent
//      card and the inner provider never called (no tab) · otherwise the inner provider runs with the port, and each action
//      is one row in the profile's action book.
//    · `fileBrowserProfileBooks(root)` — consents (names only) ⊕ cards ⊕ actions under `<state root>/browser-profiles/`.
//
// 세 얼굴: 관측 = `<state root>/browser-profiles/{actions,cards}.jsonl` (profile id on every row) ⊕ the node's evidence
//          {profile, session} / 판단 근거 = the node's `browser:` port (YAML) ⊕ the consent book / 수복과 인계 = no consent → one
//          card per profile until the person consents (then the same node runs) · a malformed port is a load error, never a run.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseProfilesPolicy } from '../browser-contract/profiles.js';
import type { GraphCapabilityProviderDeclaration } from '../graph-runner/capabilities.js';

export const BROWSER_SESSIONS = ['machine', 'human'] as const;
export type BrowserSession = (typeof BROWSER_SESSIONS)[number];
/** ELANOUS-BROWSER-PROFILES name pattern and stage-1 partition prefix — one source: graphs/policies/browser-profiles.yaml
 *  (the same rules the browser contract's profile book uses, so a weave port and a browser_act profile name the same box). */
const PROFILES_POLICY = parseProfilesPolicy();
const PROFILE_RE = PROFILES_POLICY.namePattern;
const PARTITION_PREFIX = PROFILES_POLICY.partitionPrefix;
/** Names that would mean «the browser's own default box» — refused as a port value. */
const DEFAULT_NAMES = new Set(['default', 'default-profile', 'profile-default']);

export interface BrowserPort {
  readonly profile: string;
  readonly session: BrowserSession;
  /** The box the body opens: its own partition, never the default one. */
  readonly partition: string;
}

/** Pure: the lowering check. `browser: research-1` (machine) or `browser: { profile, session }`. */
export function parseBrowserPort(raw: unknown): { port: BrowserPort | null; error: string | null } {
  const obj = typeof raw === 'string' ? { profile: raw } : raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!obj) return { port: null, error: 'browser 는 프로필 이름 또는 { profile, session } 이어야 한다' };
  const extra = Object.keys(obj).filter((k) => k !== 'profile' && k !== 'session');
  if (extra.length) return { port: null, error: `browser 에는 profile · session 만 쓴다 (${extra.join(', ')})` };
  const profile = typeof obj.profile === 'string' ? obj.profile : '';
  if (!PROFILE_RE.test(profile)) return { port: null, error: 'browser.profile 은 영문 소문자·숫자·- 프로필 이름이어야 한다' };
  if (DEFAULT_NAMES.has(profile)) return { port: null, error: 'browser.profile 은 기본 브라우저 프로필일 수 없다 — 이름 붙은 상자를 쓴다' };
  const session = obj.session === undefined ? 'machine' : obj.session;
  if (!(BROWSER_SESSIONS as readonly unknown[]).includes(session)) return { port: null, error: `browser.session 은 ${BROWSER_SESSIONS.join('|')}` };
  return { port: { profile, session: session as BrowserSession, partition: `${PARTITION_PREFIX}${profile}` }, error: null };
}

export interface BrowserConsentCard {
  readonly kind: 'browser-consent';
  readonly profile: string;
  readonly session: 'human';
  readonly nodeId: string | null;
  readonly ask: string;
}

export interface BrowserActionRow {
  readonly at: string;
  readonly profile: string;
  readonly session: BrowserSession;
  readonly partition: string;
  readonly provider: string;
  readonly nodeId: string | null;
  readonly runId: string | null;
  readonly outcome: string;
}

export interface BrowserProfileBooks {
  hasConsent(profile: string): boolean;
  grantConsent(profile: string, by: string): void;
  card(card: BrowserConsentCard): void;
  action(row: BrowserActionRow): void;
}

/** File books under `<root>/browser-profiles/` — names only, never a cookie or a value. */
export function fileBrowserProfileBooks(root: string): BrowserProfileBooks & { readonly dir: string } {
  const dir = join(root, 'browser-profiles');
  const consentFile = join(dir, 'consents.json');
  const ensure = () => { if (!existsSync(dir)) mkdirSync(dir, { recursive: true }); };
  const consents = (): Record<string, { by: string; at: string }> => {
    try { return existsSync(consentFile) ? JSON.parse(readFileSync(consentFile, 'utf8')) as Record<string, { by: string; at: string }> : {}; } catch { return {}; }
  };
  return {
    dir,
    hasConsent: (profile) => Object.hasOwn(consents(), profile),
    grantConsent: (profile, by) => { ensure(); writeFileSync(consentFile, `${JSON.stringify({ ...consents(), [profile]: { by, at: new Date().toISOString() } }, null, 2)}\n`); },
    card: (card) => { ensure(); appendFileSync(join(dir, 'cards.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...card })}\n`); },
    action: (row) => { ensure(); appendFileSync(join(dir, 'actions.jsonl'), `${JSON.stringify(row)}\n`); },
  };
}

const portOf = (input: unknown): BrowserPort | null => {
  const b = input && typeof input === 'object' ? (input as Record<string, unknown>).browser : undefined;
  if (!b || typeof b !== 'object') return null; // the lowered port is always { profile, session, partition }
  const o = b as Record<string, unknown>;
  const port = parseBrowserPort({ profile: o.profile, session: o.session }).port;
  return port && o.partition === port.partition ? port : null;
};

/** Wrap a browser capability provider: it runs only inside the node's named profile. */
export function withBrowserProfile(provider: GraphCapabilityProviderDeclaration, books: BrowserProfileBooks): GraphCapabilityProviderDeclaration {
  return {
    ...provider,
    invoke: async (context) => {
      // Only the node's own input carries the port (lower.ts writes it there and refuses `with.browser`); the run's input is
      // never read for it, so a graph input cannot pick a box.
      const port = portOf(context.nodeInput ?? context.input);
      const nodeId = context.nodeId ?? null;
      if (!port) return { ok: false, outcome: 'failed', error: 'browser-profile-required', evidence: { reason: '브라우저 노드는 이름 붙은 프로필 포트가 있어야 돈다 — 기본 프로필로 대신하지 않는다' } };
      if (port.session === 'human' && !books.hasConsent(port.profile)) {
        const card: BrowserConsentCard = { kind: 'browser-consent', profile: port.profile, session: 'human', nodeId,
          ask: `«${port.profile}» 프로필로 내 브라우저의 공유 탭을 써도 될까요? (처음 한 번 동의)` };
        books.card(card);
        return { ok: false, outcome: 'needs-human', error: 'browser-consent-required', evidence: { profile: port.profile, session: port.session, card } };
      }
      const row = (outcome: string): BrowserActionRow => ({ at: new Date().toISOString(), profile: port.profile, session: port.session,
        partition: port.partition, provider: provider.id, nodeId, runId: context.runId ?? null, outcome });
      let result: Awaited<ReturnType<GraphCapabilityProviderDeclaration['invoke']>>;
      try { result = await provider.invoke({ ...context, browser: port } as typeof context); }
      catch (error) { books.action(row('error')); throw error; } // the body may have touched a tab before it threw
      books.action(row(String((result as { outcome?: unknown }).outcome ?? (result.ok ? 'ok' : 'failed'))));
      return { ...result, evidence: { ...((result as { evidence?: Record<string, unknown> }).evidence ?? {}), profile: port.profile, session: port.session } };
    },
  };
}
