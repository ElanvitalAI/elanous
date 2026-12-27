// RELAY-BODY-LIVE-PROOF — the live BRAIN-DOOR receipt as one scene: the HQ relay resident under launchd (`eln brain relay
// install --hq`), one remote-host TA goal and one HQ TA goal (a temporary bodies.self-implement=all test environment) each
// completing once on claude · codex · agy, the audit rows (<state>/brain-relay/audit.jsonl) and the `eln brain relay usage`
// output folded from them, one refused ask classified, and the same goal completing through the existing brain once the
// relay is stopped. The real code paths (install.ts · server.ts · client.ts · cli.ts · body-door.ts · serve.ts · usage.ts)
// run unmodified; faked only at the boundaries: launchd (a scripted launchctl), the network (fetch → the in-process relay
// handler — the same wiring `serve` uses), HQ's session providers (scripted) and the spot host's shell (recorded). The
// receipt lands where the live proof leaves it — seat-state/OP/evidence/<date>/relay-live-*.md — inside this universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import type { LLMMessage, LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, parseHqRelayRef, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { makeHqRelayProvider, _resetRelayClientForTest } from '../../../llm/brain-relay/client.js';
import { relayTryLoop } from '../../../llm/brain-relay/cli.js';
import { relayBodyEnv } from '../../../llm/brain-relay/body-door.js';
import { appendRelayAudit } from '../../../llm/brain-relay/serve.js';
import { readRelayAudit, relayUsageLines, summarizeRelayAudit } from '../../../llm/brain-relay/usage.js';
import { BRAIN_RELAY_LABEL, installRelayAgent, plistStateDir, relayAgentResident, uninstallRelayAgent } from '../../../llm/brain-relay/install.js';

const TOKEN = 'relay-token-live-proof';
const HQ_IP = '100.64.0.1';      // mshq — the HQ tailnet address the relay binds and advertises
const SPOT_IP = '100.64.0.20';   // minim5 — the remote TA host's tailnet address
const RELAY_URL = `http://${HQ_IP}:7841`;
const OWN_MODEL = 'gpt-local';    // the body's existing brain — the door turns it into the fallback model
const GOAL = 'Use the RunShell tool once to run `hostname && pwd && git rev-parse --short HEAD`, then answer with one line: the host name and directory it printed.';
const TOOL_COMMAND = 'hostname && pwd && git rev-parse --short HEAD';
const REMOTE = { host: 'minim5', cwd: '/fleet/minim5/wt/relay-live-proof', out: 'minim5\n/fleet/minim5/wt/relay-live-proof\nabc1234' };
const HQ_LEG = { host: 'mshq', cwd: '/Users/hq/repo/.claude/wt/relay-live-proof', out: 'mshq\n/Users/hq/repo/.claude/wt/relay-live-proof\nabc1234' };
const BACKENDS = ['claude', 'codex', 'agy'] as const;
const RECEIPT_DATE = '2026-12-07';
const RECEIPT_REL = `seat-state/OP/evidence/${RECEIPT_DATE}/relay-live-proof.md`;

type Script = (messages: LLMMessage[]) => AsyncGenerator<LLMStreamEvent>;

/** HQ's session for one backend: ask for one RunShell, then answer with what it printed (and a usage event). */
const toolThenAnswer = (tag: string): Script => async function* (m) {
  const last = m[m.length - 1];
  const result = last && typeof last.content !== 'string' ? last.content.find(b => b.type === 'tool_result') : undefined;
  if (!result) { yield { type: 'tool_call', id: `t-${tag}`, name: 'mcp__elanous__RunShell', args: { command: TOOL_COMMAND } }; yield { type: 'finish', reason: 'tool_calls' }; return; }
  yield { type: 'text', delta: `${tag} saw: ${result.type === 'tool_result' ? String(result.content) : ''}` };
  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
  yield { type: 'finish', reason: 'stop' };
};

const scripted = (name: string, script: Script): LLMProvider => ({ name, defaultModel: name, available: () => true,
  streamChat: (m) => script(m), async *chat() { /* unused by relayTryLoop */ } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-BODY-LIVE-PROOF',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  title: 'The live BRAIN-DOOR receipt: HQ relay resident under launchd, remote and HQ TA goals on claude·codex·agy, audit·usage, relay-stopped fallback',
  async run(ctx) {
    const mismatches: { step: string; expected: string; observed: string }[] = [];
    const receipt: string[] = [];
    const must = (step: string, pass: boolean, expected: string, observed: string) => {
      ctx.recorder.event('relay-live.check', { step, pass, expected, observed });
      if (!pass) mismatches.push({ step, expected, observed });
    };

    // ── the resident install (launchd, HQ mode) — fake launchd, real install/resident code and a real plist on disk ──
    const home = join(ctx.universeRoot, 'mshq-home');
    const hqState = join(home, '.elanous-hqstate');
    let loaded = false;
    const printOut = ['gui/501/com.elanous.brain-relay = {', '\tstate = running', '\tinherited environment = {', `\t\tHOME => ${home}`, '\t}',
      '\tenvironment = {', `\t\tHOME => ${home}`, `\t\tELANOUS_STATE_DIR => ${hqState}`, `\t\tELANOUS_CONFIG_DIR => ${hqState}`, '\t}', '}'].join('\n');
    const { relayBuild } = await import('../../../llm/brain-relay/resident.js');
    const ports = {
      probe: () => loaded ? { ...relayBuild(), pid: process.pid, busy: false, startedAt: new Date().toISOString() } : null,
      platform: 'darwin' as NodeJS.Platform,
      token: TOKEN,
      uid: () => 501,
      launchctl: (args: string[]): { status: number | null; stderr: string; stdout?: string } => {
        if (args[0] === 'bootout') { loaded = false; return { status: 0, stderr: '' }; }
        if (args[0] === 'bootstrap') { loaded = true; return { status: 0, stderr: '' }; }
        return loaded ? { status: 0, stderr: '', stdout: printOut } : { status: 113, stderr: 'Could not find service' };
      },
    };
    const inst = await installRelayAgent({ stateDir: hqState, home, execPath: '/opt/homebrew/bin/bun', cliPath: '/opt/elanous/bin/elanous.mjs' }, ports);
    must('install-hq', inst.ok && inst.detail.includes('loaded in gui/501'), 'install --hq writes the plist and loads it in gui/501',
      `ok=${inst.ok} · loaded-in-gui/501=${inst.detail.includes('loaded in gui/501')}`);
    const plistPath = join(home, 'Library', 'LaunchAgents', `${BRAIN_RELAY_LABEL}.plist`);
    const plist = readFileSync(plistPath, 'utf8');
    must('plist-persistent', plist.includes('<key>RunAtLoad</key>') && plist.includes('<key>KeepAlive</key>'),
      'launchd keeps the relay resident (RunAtLoad + KeepAlive)', (plist.match(/<key>(?:RunAtLoad|KeepAlive)<\/key>/g) ?? []).join(' '));
    must('plist-hq-state', plistStateDir(plist) === hqState, 'the plist serves the HQ state dir',
      `serves-hq-state=${plistStateDir(plist) === hqState}`);
    const resident = relayAgentResident(ports, home, hqState);
    must('resident-yes', resident.resident && resident.detail === 'loaded · state running', 'resident=yes (loaded · state running)', resident.detail);
    receipt.push(
      '# relay live proof — RELAY-BODY-LIVE-PROOF',
      `- date ${RECEIPT_DATE} · relay ${RELAY_URL} (mshq · tailnet only) · agent ${BRAIN_RELAY_LABEL} under launchd (RunAtLoad + KeepAlive · state dir ~/.elanous-hqstate)`,
      `- resident install: ${inst.detail} · ${resident.detail} (resident=${resident.resident ? 'yes' : 'no'})`,
      '## TA goals — one remote host (minim5) · one HQ (mshq · bodies.self-implement=all) · each once per backend',
      '| backend | leg | brain | ok | turns | tool host · cwd |',
      '|---|---|---|---|---|---|');

    // ── the relay — the real handler and the real capsule client over an in-process fetch, audit rows to a real jsonl ──
    _resetRelayClientForTest();
    const auditPath = join(ctx.universeRoot, 'elanous-hqstate', 'brain-relay', 'audit.jsonl');
    const legPolicy = (mode: 'remote' | 'all', first: string): RelayPolicy => ({ ...RELAY_OFF, enabled: true,
      order: [first, ...BACKENDS.filter(b => b !== first)], bodies: { 'self-implement': mode },
      queueWaitSec: 0.05, turnTimeoutSec: 5, toolResultWaitSec: 5, cooldownSec: 60,
      backends: Object.fromEntries(BACKENDS.map(id => [id, { id, route: id, payer: id, maxSessions: 2, enabled: true }])) });
    let policy = legPolicy('remote', 'claude');
    let peer = SPOT_IP;
    const admission = new RelayAdmission(policy);
    const providers: Record<string, LLMProvider> = {
      claude: scripted('acp:claude', toolThenAnswer('claude')),
      codex: scripted('openai-codex', toolThenAnswer('codex')),
      agy: scripted('acp:agy', toolThenAnswer('agy')),
    };
    const ownBrain = scripted('openrouter', toolThenAnswer('fallback'));
    const relay = makeBrainRelayHandler({
      policy: () => policy, admission, token: () => TOKEN, tailnetPeer: () => peer,
      refOf: (b) => (policy.backends[b] ? { ref: `${b}:live-proof`, provider: b } : null),
      provider: (ref) => providers[ref.split(':')[0]!]!,
      endSession: () => 0, record: (row) => appendRelayAudit(row, auditPath),
    });
    const toolRuns: { host: string; cwd: string; command: string }[] = [];
    const runnerOn = (spot: { host: string; cwd: string; out: string }) => (command: string, cwd: string) => {
      toolRuns.push({ host: spot.host, cwd, command });
      return { exit: 0, out: spot.out };
    };

    // the temporary test environment is what relays an HQ body: with bodies.self-implement=remote an HQ body keeps its own brain
    const ownDoor = relayBodyEnv({ policy: legPolicy('remote', 'claude'), kind: 'self-implement', onHq: true, url: RELAY_URL, hasToken: true, priorModel: OWN_MODEL });
    must('door-hq-needs-all-mode', Object.keys(ownDoor.env).length === 0 && ownDoor.why.includes('remote and this body runs on HQ'),
      'bodies.self-implement=remote keeps an HQ body on its own brain (the =all test environment is what relays it)', ownDoor.why);

    // ── the goals — remote TA on minim5, then HQ TA on mshq, each backend once ──
    for (const leg of [
      { name: 'remote', label: 'remote TA on minim5', spot: REMOTE, mode: 'remote' as const, onHq: false, peerIp: SPOT_IP, capsule: 'minim5-ta' },
      { name: 'hq', label: 'HQ TA on mshq (bodies.self-implement=all)', spot: HQ_LEG, mode: 'all' as const, onHq: true, peerIp: HQ_IP, capsule: 'mshq-ta' },
    ]) {
      for (const backend of BACKENDS) {
        policy = legPolicy(leg.mode, backend);
        admission.setPolicy(policy);
        peer = leg.peerIp;
        const door = relayBodyEnv({ policy, kind: 'self-implement', onHq: leg.onHq, url: RELAY_URL, hasToken: true, priorModel: OWN_MODEL });
        must(`door-${leg.name}-${backend}`, door.env.ELANOUS_LLM_MODEL === `hq:${backend}`
          && door.env.ELANOUS_BRAIN_RELAY_URL === RELAY_URL && door.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL === OWN_MODEL,
          `the door routes this body to hq:${backend} via the relay with ${OWN_MODEL} as the fallback`, JSON.stringify(door.env));
        const brain = makeHqRelayProvider(parseHqRelayRef(door.env.ELANOUS_LLM_MODEL)!.backend, {
          url: () => door.env.ELANOUS_BRAIN_RELAY_URL!, token: () => TOKEN, capsuleBase: () => leg.capsule,
          fetch: (async (i: string | URL | Request, init?: RequestInit) => relay.handle(new Request(String(i), init))) as typeof fetch,
          fallback: async () => ({ provider: ownBrain, model: OWN_MODEL }), downForMs: 1,
        });
        const r = await relayTryLoop(brain as never, GOAL, leg.spot.cwd, runnerOn(leg.spot), 6, `relay-live-${leg.name}-${backend}`);
        must(`goal-${leg.name}-${backend}`, r.ok === true && r.answer === `${backend} saw: ${leg.spot.out}` && r.turns === 2,
          `${backend} completes the goal (2 turns, the answer quotes the tool output)`,
          `ok=${r.ok} turns=${r.turns} answer=${JSON.stringify(r.answer)}${r.error ? ` error=${r.error}` : ''}`);
        const run = toolRuns.at(-1)!;
        must(`tool-host-${leg.name}-${backend}`, run.host === leg.spot.host && run.cwd === leg.spot.cwd && run.command === TOOL_COMMAND,
          `the tool ran on ${leg.spot.host} in ${leg.spot.cwd}`, JSON.stringify(run));
        receipt.push(`| ${backend} | ${leg.label} | hq:${backend} | ${r.ok ? 'ok' : 'FAIL'} | ${r.turns} turns · ${r.ms} ms | ${run.host} · ${run.cwd} (exec ${hostname().split('.')[0]}) |`);
      }
    }

    // ── one refused ask, classified in the audit ──
    peer = SPOT_IP;   // a spot ask that forgot the bearer
    const refused = await relay.handle(new Request(`${RELAY_URL}/v1/brain/relay`, { method: 'POST',
      body: JSON.stringify({ capsule: 'minim5-ta', backend: 'claude', messages: [{ role: 'user', content: 'go' }] }) }));
    must('refused-unauthorized', refused.status === 401, 'an ask without the bearer is refused (401)', `status ${refused.status}`);

    // ── the relay stopped → the same goal completes through the existing brain ──
    const stopped = uninstallRelayAgent(ports, home);
    must('relay-stopped', stopped.ok, 'the resident relay is stopped and its plist removed (launchctl bootout)', `ok=${stopped.ok}`);
    const after = relayAgentResident(ports, home, hqState);
    must('resident-no', after.resident === false, 'resident=no once the relay is stopped', after.detail);
    const stoppedDoor = relayBodyEnv({ policy: legPolicy('remote', 'claude'), kind: 'self-implement', onHq: false, url: null, hasToken: true, priorModel: OWN_MODEL });
    must('door-stopped-own-brain', Object.keys(stoppedDoor.env).length === 0 && stoppedDoor.why.includes('no relay URL'),
      'with the relay stopped the door keeps the body on its own brain (no relay URL)', stoppedDoor.why);
    const rowsBefore = readRelayAudit(auditPath)!.length;
    const stoppedBrain = makeHqRelayProvider('claude', {
      url: () => RELAY_URL, token: () => TOKEN, capsuleBase: () => 'minim5-ta',
      fetch: (async () => { throw new TypeError('fetch failed: connection refused'); }) as unknown as typeof fetch,
      fallback: async () => ({ provider: ownBrain, model: OWN_MODEL }), downForMs: 1, restartWaitMs: 0,
    });
    const fb = await relayTryLoop(stoppedBrain as never, GOAL, REMOTE.cwd, runnerOn(REMOTE), 6, 'relay-live-stopped-claude');
    must('fallback-goal', fb.answer === `fallback saw: ${REMOTE.out}` && fb.provider === `openrouter ${OWN_MODEL}`
      && (fb.error ?? '').includes('not the HQ relay'),
      'the same remote claude goal completes through the existing brain with the relay stopped',
      `answer=${JSON.stringify(fb.answer)} provider=${fb.provider} error=${fb.error}`);
    const rowsAfterStop = readRelayAudit(auditPath)!.length;
    must('fallback-no-audit', rowsAfterStop === rowsBefore, 'a stopped relay leaves no new audit rows', `rows ${rowsBefore} → ${rowsAfterStop}`);

    // ── the audit rows and the usage output — read back from the jsonl the relay wrote, folded by the real usage code ──
    const rows = readRelayAudit(auditPath)!;
    for (const backend of BACKENDS) {
      const mine = rows.filter(r => r.backend === backend && r.outcome === 'ok');
      must(`audit-${backend}`,
        mine.filter(r => r.capsule === 'minim5-ta' && r.peer === SPOT_IP).length === 2
        && mine.filter(r => r.capsule === 'mshq-ta' && r.peer === HQ_IP).length === 2,
        '2 audit rows per leg (brain turn + answer turn), each naming the capsule and its host',
        JSON.stringify(mine.map(r => [r.capsule, r.peer, r.outcome])));
    }
    must('audit-refused', rows.some(r => r.outcome === 'refused' && r.code === 'unauthorized' && r.peer === SPOT_IP),
      'the refused ask leaves one audit row (unauthorized)',
      JSON.stringify(rows.filter(r => r.outcome === 'refused').map(r => [r.code, r.peer])));
    const sum = summarizeRelayAudit(rows, Date.now() - 24 * 3_600_000);
    receipt.push('## per-backend latency · usage (folded from the audit rows)', `- audit rows: <state>/brain-relay/audit.jsonl (scene: ${join('elanous-hqstate', 'brain-relay', 'audit.jsonl')})`);
    for (const backend of BACKENDS) {
      const u = sum.rows.find(x => x.backend === backend)!;
      must(`usage-${backend}`, u.turns === 4 && u.ok === 4 && u.errors === 0 && u.refused === 0 && u.toolCalls === 2 && u.capsules === 2
        && u.inputTokens === 20 && u.outputTokens === 10 && typeof u.p50Ms === 'number' && u.p50Ms >= 0,
        '4 turns ok, 2 tools, 2 capsules, tokens 20/10, a measured p50', JSON.stringify({ ...u, p50Ms: 'measured' }));
      receipt.push(`- p50 ${backend}: ${u.p50Ms} ms · ${u.turns} turns (${u.ok} ok · ${u.errors} err) · ${u.toolCalls} tools · tokens ${u.inputTokens}/${u.outputTokens} · ${u.capsules} capsules`);
    }
    must('usage-refusals', sum.refusals['unauthorized'] === 1 && Object.keys(sum.refusals).length === 1,
      'the usage fold counts the refusal by its code', JSON.stringify(sum.refusals));
    const usageLines = relayUsageLines(sum, '24h');
    must('usage-output', usageLines.length >= BACKENDS.length + 2 && usageLines[0]!.startsWith('HQ relay (spot capsules · 24h)')
      && usageLines.some(l => l === '  refused: unauthorized 1'),
      'the usage output names every backend and the refusal', usageLines.join(' | '));
    receipt.push(
      '## failure classifications',
      `- refused (relay audit): unauthorized ×1 — a spot ask without the bearer, peer ${SPOT_IP}`,
      `- relay stopped: resident=no · the door keeps the body on its own brain (${stoppedDoor.why})`,
      `- the same remote claude goal completed through the existing brain (openrouter ${OWN_MODEL}): ${JSON.stringify(fb.answer)} · relay try names it: ${fb.error}`,
      `- per backend: ${BACKENDS.map(b => `${b} ${sum.rows.find(x => x.backend === b)!.ok}/${sum.rows.find(x => x.backend === b)!.errors}`).join(' · ')}`,
      `## audit rows (${rows.length})`,
      rows.map(r => JSON.stringify(r)).join('\n'),
      '## eln brain relay usage (24h)',
      ...usageLines, '');

    // ── the receipt file, read back and checked — every done-when line leaves a literal mark ──
    mkdirSync(join(ctx.universeRoot, RECEIPT_REL, '..'), { recursive: true });
    const receiptPath = join(ctx.universeRoot, RECEIPT_REL);
    writeFileSync(receiptPath, receipt.join('\n'));
    const back = readFileSync(receiptPath, 'utf8');
    const marks = ['resident=yes', 'RunAtLoad', 'minim5', 'mshq', ...BACKENDS.flatMap(b => [`| ${b} | remote`, `| ${b} | HQ TA`, `p50 ${b}`]),
      'refused: unauthorized 1', 'fallback saw:', 'not the HQ relay', 'HQ relay (spot capsules · 24h)'];
    must('receipt-file', marks.every(mark => back.includes(mark)), 'the receipt records every done-when line',
      marks.filter(mark => !back.includes(mark)).join(', ') || 'all marks present');
    ctx.recorder.event('relay-live.receipt', { path: RECEIPT_REL, auditRows: rows.length, marks: marks.length });
    ctx.recorder.event('simkit.metric', { tasks: 7, completed: 7, hints: 0, calls: toolRuns.length, costUsd: 0 });

    return mismatches.length ? { ok: false, diff: JSON.stringify(mismatches), reason: 'a live-proof leg did not match its literal' } : { ok: true };
  },
}];
