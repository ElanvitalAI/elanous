// MISSION-RUN-REFUSE-MISSING-BODY — which body an `eln mission run` may start on this host, asked BEFORE a mission id exists.
//
// S: 12-22 09:40–10:40 KST: 34 agy missions went to hosts with no agy binary or no agy sign-in. Each launch answered
//    `status: running`; on 828a the worker then moved to codex by an order of its own and billed paid credits.
// A: `missionBodyReady` = the binary and the login of the named body, read where the worker will look (no model call, no token
//    value). `nextMissionBody` = the central brain door (kit/brain-door · role implement) — no body order lives here: it only drops
//    routes a mission cannot run, bodies already tried and codex accounts that may bill credits. Every start failure is reported to
//    the door's ledger on this host, so the next consumer here does not try the same body again.
// 세 얼굴: 관측 = the refusal reason ⊕ `elanous logs --category brain-door` / 판단 근거 = body-login.yaml · mission-cli-auth.yaml ·
//          the door / 수복과 인계 = the reason names the missing piece and the command that fixes it.
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { debug, redactSecretText } from '../debug/log.js';
import type { BrainCandidate } from '../kit/brain-door/door.js';
import { applyMissionCodexHome, liveCodexHomePorts, type LiveCodexHomePorts } from './codex-cli-home.js';
import { resolveMissionCliAuth } from './mission-cli-auth.js';
import type { MissionAgent } from './mission-out.js';

export interface MissionBodyChoice {
  readonly agent: MissionAgent;
  /** the codex account the door picked */
  readonly account?: string | undefined;
  /** the brain door chose this body — the caller did not name it */
  readonly doorChosen?: boolean | undefined;
}
export type MissionBodyReady = { readonly ok: true } | { readonly ok: false; readonly reason: 'binary-missing' | 'login-missing'; readonly detail: string };
type Env = Readonly<Record<string, string | undefined>>;

const missingBinary = (agent: string, detail: string): MissionBodyReady => ({ ok: false, reason: 'binary-missing', detail: `${agent} is not installed on this host · is not on PATH (${detail})` });
const missingLogin = (agent: string, detail: string): MissionBodyReady => ({ ok: false, reason: 'login-missing', detail: `${agent} is not logged in on this host (${detail})` });

/** Can this body start here? Presence only: an expired login still fails in the worker, with its own reason. */
export async function missionBodyReady(root: string, body: MissionBodyChoice, env: Env = process.env, codexPorts?: LiveCodexHomePorts): Promise<MissionBodyReady> {
  const { agent } = body;
  if (agent === 'subagent' || agent === 'acp-hq-relay') return { ok: true };   // no CLI of their own on this host
  const home = env.HOME?.trim() || homedir();
  if (agent === 'agy') {
    const [{ AGY_ACP_HAND_SPEC }, { resolveAcpBinPath }, { loadBodyLoginPolicy }] = await Promise.all([
      import('../acp/acp-hand-runner.js'), import('../acp/client.js'), import('../kit/body-login/index.js')]);
    const bin = resolveAcpBinPath(AGY_ACP_HAND_SPEC, { env: { ...env }, homedir: home });
    if (!bin.ok) return missingBinary(agent, bin.detail ?? bin.status);
    const file = loadBodyLoginPolicy().bodies.agy.tokenFile;
    if (!file) return { ok: true };
    const path = file.startsWith('~/') ? join(home, file.slice(2)) : file;
    return existsSync(path) && statSync(path).size > 0 ? { ok: true } : missingLogin(agent, 'no sign-in file · `eln body login <host> agy`');
  }
  if (!Bun.which(agent, { PATH: env.PATH ?? '' })) return missingBinary(agent, `command ${agent}`);
  try {
    const probe = { ...env };
    if (agent === 'codex') applyMissionCodexHome(probe, env, body, codexPorts);
    resolveMissionCliAuth(root, agent, probe);
    return { ok: true };
  } catch (e) { return missingLogin(agent, redactSecretText(String((e as Error)?.message ?? e))); }
}

const AGENT_OF_PROVIDER: Readonly<Record<string, MissionAgent>> = { codex: 'codex', agy: 'agy', claude: 'claude', grok: 'grok' };

async function door(root: string) {
  const { BrainDoor, liveDoorIo } = await import('../kit/brain-door/live.js');
  // the refusal goes back to the caller — a mission's own filtered ask is not an all-out card
  // Read the same mission state root that receives the door's ledger facts. Without
  // an explicit read root, isolated mission selection silently reads the host usage
  // cache and can ignore a measured over-cap account.
  const { card: _card, ...io } = liveDoorIo(root, root);
  return new BrainDoor(io);
}

/** Tell the door's ledger how a body started here (never throws: the mission's own record is the authority). */
export async function reportMissionBody(root: string, body: MissionBodyChoice, result: { ok: true } | { ok: false; class: string; why: string }): Promise<void> {
  if (!AGENT_OF_PROVIDER[body.agent]) return;
  try {
    // the door's own words for its classes: a sign-in fault holds until a sign-in, a missing tool for a short while
    const error = result.ok ? '' : result.class === 'auth' || result.class === 'login-missing' ? `not signed in: ${result.why}`
      : result.class === 'timeout-at-handshake' ? result.why : `tool unavailable: ${result.why}`;
    (await door(root)).report({ candidate: { id: `mission-${body.agent}`, provider: body.agent, account: body.account ?? null },
      result: result.ok ? { ok: true } : { ok: false, error: redactSecretText(error) }, consumer: 'mission-run' });
  } catch (e) { debug.log('agent-mission', 'brain-report-failed', { agent: body.agent, error: redactSecretText(String(e)) }, { level: 'warn' }); }
}

/** Pure: the door's implement chain → the routes a mission may still run. */
export function missionBrainCandidates(chain: readonly BrainCandidate[], tried: readonly MissionAgent[], creditAccounts: ReadonlySet<string>): BrainCandidate[] {
  return chain.flatMap((c) => {
    const agent = AGENT_OF_PROVIDER[c.provider];
    if (!agent || tried.includes(agent)) return [];
    if (agent !== 'codex') return [c];
    const accounts = c.accounts.filter(a => !creditAccounts.has(a));
    // a route that names no account could be billed anywhere — a mission takes named accounts only
    return accounts.length ? [{ ...c, accounts }] : [];
  });
}

export interface TriedBody { readonly agent: MissionAgent; readonly why: string }
export type NextMissionBody = { readonly ok: true; readonly body: MissionBodyChoice } | { readonly ok: false; readonly refused: string };

/** The next body, chosen by the central brain door. A choice that cannot start here is reported and asked again. */
export async function nextMissionBody(root: string, triedIn: readonly TriedBody[], deps: {
  env?: Env; codexPorts?: LiveCodexHomePorts; chain?: readonly BrainCandidate[];
  ready?: (body: MissionBodyChoice) => Promise<MissionBodyReady>;
} = {}): Promise<NextMissionBody> {
  const env = deps.env ?? process.env;
  const tried = [...triedIn];
  const live = await door(root);
  const credit = new Set((deps.codexPorts ?? liveCodexHomePorts(env.HOME?.trim() || homedir())).accounts().filter(a => a.credits).map(a => a.account));
  const chain = deps.chain ?? live.candidatesFor('implement');
  for (;;) {
    const choice = live.ask({ role: 'implement', candidates: missionBrainCandidates(chain, tried.map(t => t.agent), credit),
      tried: tried.map(t => ({ id: `mission-${t.agent}`, error: t.why })) });
    if (!choice.ok) return { ok: false, refused: choice.refused };
    const body: MissionBodyChoice = { agent: AGENT_OF_PROVIDER[choice.provider]!, ...(choice.account ? { account: choice.account } : {}), doorChosen: true };
    const ready = await (deps.ready ?? ((b) => missionBodyReady(root, b, env, deps.codexPorts)))(body);
    if (ready.ok) return { ok: true, body };
    await reportMissionBody(root, body, { ok: false, class: ready.reason, why: ready.detail });
    tried.push({ agent: body.agent, why: ready.detail });
  }
}
