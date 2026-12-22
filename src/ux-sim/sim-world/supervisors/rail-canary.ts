// SIM-WORLD supervisors · RAIL-CANARY-AUTO-ROLLBACK — the loop agent rail-canary (an agent.yaml instance of the shared kind
// canary.check) on the REAL path: supervisorTick over graphs/loop-agents/rail-canary/agent.yaml (policies · authority · HOLD gate)
// ⊕ the REAL probe pack graphs/policies/rail-canary.yaml ⊕ the real kit judgment and state file in this universe. Only the doors
// are fakes: install.json · the els server (its seat answer depends on the build it was last restarted with) · the fed snapshot ·
// the gh ledger % · `eln self-update --rollback` (swaps commit ↔ previous like rollbackDevInstall) · launchctl · git log · mail.
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no real install.
//   SUP-CANARY-REGRESS: a #40735-shaped build (els restarted at +3 → every pane seat=null · fed hands 0) → restart rung at +6 →
//                       still red after restart_settle_min → rollback at +11 · els ⊕ nexus restarted · one OP card naming #40735 with
//                       the attribution line · verify at +16 = fixed
//   (RAIL-CANARY-ATTRIBUTION 12-02) SUP-CANARY-PREINSTALL-STALL: the land tick stalled 2 min BEFORE the install → age 28 > 25 at +26 is
//                       not the new build's fault → no restart · no rollback · the reading says «설치 전부터 멈춤»
//   SUP-CANARY-RESTART-HEALS: the els server is broken until restarted → the restart rung heals it → no rollback
//   SUP-CANARY-BAD-TARGET: the previous build fails guardian-lint (38525dd4-shaped) → the regression of the new build is ONE no-target
//                       card naming it — never a rollback onto a known-bad build
//   SUP-CANARY-HEALTHY: a healthy swap ticked +1…+36 → no rollback · no card · the window closes at +30
//   SUP-CANARY-FLAP:    a probe that fails then passes on the confirm re-read (every tick) → no rollback · then a real regression of
//                       another build → ONE rollback · the rail re-installs that build and it regresses again → no second rollback,
//                       one «한도» card
//   SUP-CANARY-HOLD:    a regression under an active HOLD on cell RAIL → held (no rollback, journal «held») · HOLD lifted → rollback
//   SUP-CANARY-FALSE:   the OP GitHub budget jumps to 99% after the swap for a reason outside the build → rollback → still 99% on the
//                       old build after verify_min → one «되돌림 효과 없음» card · KPI false_rollbacks 1
//   SUP-CANARY-TIMEOUT:  (12-02 09:41) `els side ls` times out on the new build for the whole window (host load, not the build) →
//                       rollback 0 · re-read once per tick · one OP card «측정 불가 — 부하?» with the load line when the window closes
//   SUP-CANARY-TIMEOUT-RETRY: the first read of every tick times out, the re-read measures 8 → ok · no card · no rollback
//   SUP-CANARY-DROP:    a measured drop 8 → 3 panes (−62% > 50%) → rollback 1 at +6 (a measured regression still rolls back)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { readJournal } from '../../../loop-agent/journal.js';
import type { AgentPorts, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createCanaryBody, type CanaryDeps, type RunResult } from '../../../loop-agent/v3/canary-kind.js';
import { parseCanaryPack, readCanaryState } from '../../../kit/canary/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const CANARY = 'rail-canary';
const T0 = Date.parse('2026-11-28T14:00:00Z');
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const at = (min: number) => new Date(T0 + min * MIN);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const A = 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1'; const B = 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2'; const C = 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3';
const Z = 'f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0';
const dir = (sha: string) => `versions/0.3.40-dev.0-${sha.slice(0, 12)}`;
const SEATS = ['OP', 'JUD', 'TC', 'HAND-A', 'HAND-B', 'HAND-C', 'MK', 'UX'];

/** A host: install.json ⊕ an els server that answers with the build it was last restarted with ⊕ the other probe sources. */
function world(ctx: SimWorldScenarioContext, o: { badBuilds: readonly string[]; flapBuilds?: readonly string[]; ghPct?: (min: number) => number; hold?: (min: number) => string | null;
  recoveryPolicyPath?: URL;
  timeoutBuilds?: readonly string[]; timeoutFirstReadBuilds?: readonly string[]; dropBuilds?: readonly string[];
  /** RAIL-CANARY-ATTRIBUTION: the land graph stops progressing at this minute (null = always fresh) · builds whose guardian lint
   *  is refused · builds whose els server answers seat=null until the canary's restart door restarts it */
  landStallFrom?: number; lintBadBuilds?: readonly string[]; brokenUntilRestart?: readonly string[] }) {
  const stateRoot = join(ctx.universeRoot, 'state'); mkdirSync(stateRoot, { recursive: true });
  let clock = T0 - 30 * MIN;
  const install: { commit: string; previous: string; installedAt: string; versionDir: string } = { commit: A, previous: dir(Z), installedAt: at(-120).toISOString(), versionDir: dir(A) };
  let elsBuild = A; let flapRead = 0; let elsReads = 0; let canaryRestarted = false;
  const doors: string[] = []; const mails: Array<{ key: string; to: string; body: string }> = []; const keys = new Set<string>();
  const post = (key: string, to: string, body: string) => { if (keys.has(key)) return null; keys.add(key); mails.push({ key, to, body }); return mails.length; };
  const nowMin = () => Math.round((clock - T0) / MIN);
  const handsOf = (build: string) => (o.badBuilds.includes(build) ? 0 : SEATS.length);
  const res = (code: number, stdout = '', stderr = ''): RunResult => ({ code, stdout, stderr, timedOut: false });
  const deps: CanaryDeps = {
    recoveryPolicyPath: o.recoveryPolicyPath,
    pack: () => parseCanaryPack(readFileSync(join(REPO, 'graphs', 'policies', 'rail-canary.yaml'), 'utf8')).pack!,
    installRecord: () => ({ ...install }),
    run(argv) {
      const line = argv.join(' ');
      if (line.includes(' side ls --json')) {
        elsReads++;
        // host load: the read times out (always · or only the first read of a tick — elsReads is odd on a tick's first read)
        if ((o.timeoutBuilds ?? []).includes(elsBuild) || ((o.timeoutFirstReadBuilds ?? []).includes(elsBuild) && elsReads % 2 === 1)) return { code: null, stdout: '', stderr: '', timedOut: true };
        if ((o.dropBuilds ?? []).includes(elsBuild)) return res(0, JSON.stringify({ panes: SEATS.map((x, i) => ({ seat: i < 3 ? x : null })) }));
        // a flapping build: the first read of a tick fails, the confirm re-read passes
        const flap = nowMin() < 60 && (o.flapBuilds ?? []).includes(elsBuild) && (flapRead++ % 2 === 0); // flaps for the first hour only
        const bad = o.badBuilds.includes(elsBuild) || flap || ((o.brokenUntilRestart ?? []).includes(elsBuild) && !canaryRestarted);
        return res(0, JSON.stringify({ panes: SEATS.map(s => ({ seat: bad ? null : s })) }));
      }
      if (line.includes('config --get remote.origin.url')) return res(0, 'git@github.com:joosung80/elanous-agent.git\n');
      if (line.includes('loop agent lint guardian')) return (o.lintBadBuilds ?? []).includes(install.commit) ? res(1, 'guardian\tREFUSED\n  ✘ supervises: gate-desk twice\n') : res(0, 'guardian\tok\n');
      if (line.includes('self-update --rollback')) {
        doors.push(`rollback@${nowMin()}`);
        const cur = install.versionDir; const prev = install.previous;
        const sha = /-([0-9a-f]{12})$/u.exec(prev)?.[1];
        const to = [A, B, C, Z].find(s => s.startsWith(sha ?? '-'));
        if (!to) return res(2, '', 'no previous');
        Object.assign(install, { commit: to, versionDir: prev, previous: cur, installedAt: new Date(clock).toISOString() });
        return res(0, JSON.stringify({ exitCode: 0, current: prev }));
      }
      if (argv[0] === 'launchctl') { const svc = argv[3] ?? ''; doors.push(`${svc.split('/').pop()}@${nowMin()}`); if (svc.endsWith('dev.elanous.els')) { elsBuild = install.commit; canaryRestarted = true; } return res(0); }
      return res(127, '', `unknown door ${line}`);
    },
    readFile(path) {
      if (path.endsWith('land-rail/main-age.json')) {
        return { text: JSON.stringify({ overLimit: 0 }), mtimeMs: clock - MIN };
      }
      if (path.endsWith('land-graph/fired.json')) {
        const p = o.landStallFrom === undefined ? clock - 4 * MIN : Math.min(clock - 4 * MIN, T0 + o.landStallFrom * MIN);
        return { text: JSON.stringify({ at: new Date(p).toISOString(), progressAt: new Date(p).toISOString() }), mtimeMs: p }; // LAND-TICK-PROGRESS (#41741) reads progressAt
      }
      if (path.endsWith('fed-state/snapshots/latest.json')) { const h = handsOf(elsBuild); return { text: JSON.stringify({ totals: { hands: { idle: h, holding: 0, working: 0, noPane: SEATS.length - h } } }), mtimeMs: clock - MIN }; }
      return null;
    },
    sensor: () => (o.ghPct ? o.ghPct(nowMin()) : 10),
    sleep: async () => {},
    suspects: (_repo, from, to) => (from.startsWith('a1a1') && (to.startsWith('b2b2') || to.startsWith('c3c3')) ? [{ pr: 40735, sha: to, title: 'fix(els): seat inference only for eln commands' }, { pr: 40730, sha: '9'.repeat(40), title: 'docs: x' }] : []),
    post: (key, to, body) => post(key, to, body),
    load: () => '부하 97/88 (1분/5분 · 코어 18)',
    vars: { stateRoot, installRoot: join(ctx.universeRoot, 'install'), hqRepo: '/hq', uid: '501', eln: ['bun', '/pkg/bin/elanous.mjs'] },
  };
  const card = loadCard(CANARY);
  const body = createCanaryBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, CANARY, card.supervisor), post: (k, to, b) => post(k, to, b), beat: () => {},
    ...(o.hold ? { holdOn: () => o.hold!(nowMin()) } : {}) };
  const tick = async (min: number): Promise<TickReport> => { clock = T0 + min * MIN; return (await supervisorTick(card, body, ports, at(min))).report; };
  /** The rail: install a new build (the els server keeps the old one until the rail's own els-refresh at `elsAfter`). */
  const rail = (sha: string, min: number) => { Object.assign(install, { previous: install.versionDir, versionDir: dir(sha), commit: sha, installedAt: at(min).toISOString() }); };
  const elsRefresh = () => { elsBuild = install.commit; canaryRestarted = false; };
  const state = () => readCanaryState(agentHome(stateRoot, CANARY));
  return { stateRoot, install, doors, mails, tick, rail, elsRefresh, state, home: agentHome(stateRoot, CANARY), elsReads: () => elsReads };
}
const sha12 = (s: string) => s.slice(0, 12);
const acted = (r: TickReport) => r.acted;

async function regress(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [B] });
  await w.tick(-10); await w.tick(-5);                 // baseline on A
  w.rail(B, 0);
  const r1 = await w.tick(1);                          // els still the old server → probes pass
  w.elsRefresh();                                      // +3: the rail restarts els on B → every pane seat=null
  const r2 = await w.tick(6);                          // confirmed → the restart rung (els on B is still B — the build is bad)
  const waiting = await w.tick(9);                     // still red within the settle period → no action
  const r3 = await w.tick(11);                         // restart_settle_min 5 passed, still red → rollback
  const r4 = await w.tick(16);                         // verify on A
  const s = w.state();
  const card = w.mails.find(m => m.key === `rail-canary:rollback:${sha12(B)}`);
  const obs = { acted: [acted(r1), acted(r2), acted(waiting), acted(r3), acted(r4)], installed: sha12(w.install.commit), doors: w.doors, rollbacks: s.rollbacks.map(r => `${r.from}>${r.to}:${r.probes.join('+')}:${r.minutes}:${r.verdict}`),
    swapToRollbackMin: s.rollbacks[0] ? Math.round((Date.parse(s.rollbacks[0].at) - T0) / MIN) : null, cardTo: card?.to ?? null,
    card: card ? ['#40735', 'seat-panes', '8→0', 'eln self-update --rollback', '재기동: els ok · nexus ok', '귀속: 교체 14:00Z 전 이전 빌드에서 통과 · 교체 뒤 시작한 실패 · 재기동(14:06Z) 뒤 재탐침에도 빨강'].map(x => card.body.includes(x)) : null,
    kpi: [r2.kpi, r3.kpi, r4.kpi], mails: w.mails.length, bad: s.bad };
  ctx.recorder.event('sup:canary-regress', obs);
  const want = { acted: [[], [`restart:RAIL-RESTART@${sha12(B)}`], [], [`rollback:RAIL@${sha12(B)}`], []], installed: sha12(A),
    doors: ['dev.elanous.els@6', 'com.elanous.nexus@6', 'rollback@11', 'dev.elanous.els@11', 'com.elanous.nexus@11'],
    rollbacks: [`${sha12(B)}>${sha12(A)}:seat-panes+fed-hands:5:fixed`], swapToRollbackMin: 11, cardTo: 'OP', card: [true, true, true, true, true, true], kpi: [0, 5, 0], mails: 1, bad: [sha12(B)] };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('regress-rollback', obs);
  return { ok: true };
}

async function healthy(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [] });
  await w.tick(-10); await w.tick(-5);
  w.rail(B, 0);
  const reports: TickReport[] = [];
  for (const m of [1, 6, 11, 16, 21, 26, 31, 36]) { if (m === 6) w.elsRefresh(); reports.push(await w.tick(m)); }
  const s = w.state();
  const obs = { acted: reports.flatMap(acted), doors: w.doors, mails: w.mails.length, installed: sha12(w.install.commit), rollbacks: s.rollbacks.length, kpi: reports.map(r => r.kpi),
    state: `${s.origin}:${s.sha}:${s.prevSha}:${s.failSince}`, probesOk: Object.values(s.readings[s.sha!] ?? {}).map(r => r.ok) };
  ctx.recorder.event('sup:canary-healthy', obs);
  const pack = parseCanaryPack(readFileSync(join(REPO, 'graphs', 'policies', 'rail-canary.yaml'), 'utf8')).pack!;
  const want = { acted: [], doors: [], mails: 0, installed: sha12(B), rollbacks: 0, kpi: [0, 0, 0, 0, 0, 0, 0, 0], state: `swap:${sha12(B)}:${sha12(A)}:null`, probesOk: pack.probes.map(() => true) };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('healthy-no-rollback', obs);
  return { ok: true };
}

async function flap(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [C], flapBuilds: [B] });
  await w.tick(-10); await w.tick(-5);
  w.rail(B, 0); w.elsRefresh();
  const flapActs: string[] = [];
  for (const m of [1, 6, 11, 16]) flapActs.push(...acted(await w.tick(m)));
  // a real regression on the next rail (C) → one rollback to B (the build watched healthy before it)
  w.rail(C, 120); w.elsRefresh();
  const r0 = await w.tick(121);                        // the restart rung
  const r1 = await w.tick(126);                        // still red → rollback
  // the next rail re-installs C (main not fixed yet) and it regresses again
  w.rail(C, 240); w.elsRefresh();
  const r2 = await w.tick(241); const r3 = await w.tick(246);
  const s = w.state();
  const obs = { flapActs, restartAct: acted(r0), rollbackAct: acted(r1), again: [acted(r2), acted(r3)], rollbacks: s.rollbacks.map(r => `${r.from}>${r.to}`), installed: sha12(w.install.commit),
    mails: w.mails.map(m => m.key), limitTo: w.mails.find(m => m.key.startsWith('rail-canary:limit:'))?.to ?? null };
  ctx.recorder.event('sup:canary-flap', obs);
  const want = { flapActs: [], restartAct: [`restart:RAIL-RESTART@${sha12(C)}`], rollbackAct: [`rollback:RAIL@${sha12(C)}`], again: [[`card:limit:${sha12(C)}`], []], rollbacks: [`${sha12(C)}>${sha12(B)}`], installed: sha12(C),
    mails: [`rail-canary:rollback:${sha12(C)}`, `rail-canary:limit:${sha12(C)}`], limitTo: 'OP' };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('flap-one-rollback', obs);
  return { ok: true };
}

async function hold(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [B], hold: m => (m < 10 ? 'H-RAIL-1 (OP · RAIL · ~14:30Z)' : null) });
  await w.tick(-10); await w.tick(-5);
  w.rail(B, 0); w.elsRefresh();
  const r1 = await w.tick(1); const r2 = await w.tick(6); const r3 = await w.tick(11); const r4 = await w.tick(16);
  const held = readJournal(w.home, T0, T0 + 17 * MIN).filter(j => j.action === 'restart' || j.action === 'rollback').map(j => `${j.action}:${j.status}`);
  const obs = { acted: [acted(r1), acted(r2), acted(r3), acted(r4)], deferred: [r1.deferred?.length ?? 0, r2.deferred?.length ?? 0], held, doors: w.doors.filter(d => d.startsWith('rollback')), installed: sha12(w.install.commit) };
  ctx.recorder.event('sup:canary-hold', obs);
  // the HOLD (until +10) holds the first rung too: held at +1 and +6 → the restart at +11 → still red → rollback at +16
  const want = { acted: [[], [], [`restart:RAIL-RESTART@${sha12(B)}`], [`rollback:RAIL@${sha12(B)}`]], deferred: [1, 1], held: ['restart:refused', 'restart:refused', 'restart:acted', 'rollback:acted'], doors: ['rollback@16'], installed: sha12(A) };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('hold-respected', obs);
  return { ok: true };
}

async function falseRollback(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [], ghPct: m => (m >= 4 ? 99 : 10) });
  await w.tick(-10); await w.tick(-5);
  w.rail(B, 0); w.elsRefresh();
  const r1 = await w.tick(6); const r2 = await w.tick(11); const r3 = await w.tick(21); const r4 = await w.tick(26);
  const s = w.state();
  const card = w.mails.find(m => m.key.startsWith('rail-canary:false-rollback:'));
  const obs = { acted: [acted(r1), acted(r2), acted(r3), acted(r4)], verdicts: s.rollbacks.map(r => `${r.probes.join('+')}:${r.verdict}`), installed: sha12(w.install.commit),
    card: card ? [card.to, card.body.includes('거짓 되돌림'), card.body.includes('eln self-update --rollback')] : null,
    kpi: JSON.parse(readFileSync(join(w.home, 'canary.json'), 'utf8')).kpi as unknown };
  ctx.recorder.event('sup:canary-false', obs);
  const want = { acted: [[`restart:RAIL-RESTART@${sha12(B)}`], [`rollback:RAIL@${sha12(B)}`], [], [`card:false-rollback:${sha12(B)}`]], verdicts: ['op-gh-budget:false'], installed: sha12(A),
    card: ['OP', true, true], kpi: { canary_fail_to_rollback_minutes: 0, false_rollbacks: 1 } };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('false-rollback-card', obs);
  return { ok: true };
}

async function timeout(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [], timeoutBuilds: [B] });
  await w.tick(-10); await w.tick(-5);                 // baseline on A: 8 panes
  w.rail(B, 0);
  const acts: string[][] = []; let readsAt26 = 0;
  for (const m of [1, 6, 11, 16, 21, 26, 31, 36]) { if (m === 6) w.elsRefresh(); acts.push(acted(await w.tick(m))); if (m === 26) readsAt26 = w.elsReads(); }
  const s = w.state();
  const card = w.mails.find(m => m.key === `rail-canary:unmeasured:${sha12(B)}`);
  const obs = { acts, doors: w.doors, installed: sha12(w.install.commit), rollbacks: s.rollbacks.length, readsAt26, mails: w.mails.map(m => m.key),
    reading: `${s.readings[sha12(B)]?.['seat-panes']?.ok}:${s.readings[sha12(B)]?.['seat-panes']?.unmeasured}`,
    card: card ? [card.to, ...['측정 불가 — 부하?', 'seat-panes', '측정 못 함 · bun /pkg/bin/elanous.mjs side ls: timeout 20s', '부하 97/88 (1분/5분 · 코어 18)', '되돌리지 않았다'].map(x => card.body.includes(x))] : null };
  ctx.recorder.event('sup:canary-timeout', obs);
  // reads: −10 · −5 · +1 (old els, 1 each) = 3 · +6…+26 (5 ticks × read + 1 re-read) = 10 → 13 by +26
  const want = { acts: [[], [], [], [], [], [], [`card:unmeasured:${sha12(B)}`], []], doors: [], installed: sha12(B), rollbacks: 0, readsAt26: 13,
    mails: [`rail-canary:unmeasured:${sha12(B)}`], reading: 'null:true', card: ['OP', true, true, true, true, true] };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('timeout-no-rollback', obs);
  return { ok: true };
}

async function timeoutRetry(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [], timeoutFirstReadBuilds: [B] });
  await w.tick(-10); await w.tick(-5);
  w.rail(B, 0); w.elsRefresh();
  const acts: string[][] = [];
  for (const m of [1, 6, 11, 16, 21, 26, 31, 36]) acts.push(acted(await w.tick(m)));
  const s = w.state();
  const obs = { acts: acts.flat(), doors: w.doors, mails: w.mails.length, installed: sha12(w.install.commit), unmeasured: s.unmeasured,
    reading: s.readings[sha12(B)]?.['seat-panes'] ? `${s.readings[sha12(B)]!['seat-panes']!.ok}:${s.readings[sha12(B)]!['seat-panes']!.detail}` : null };
  ctx.recorder.event('sup:canary-timeout-retry', obs);
  const want = { acts: [], doors: [], mails: 0, installed: sha12(B), unmeasured: {}, reading: 'true:8→8' };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('timeout-retry-ok', obs);
  return { ok: true };
}

async function drop(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [], dropBuilds: [B] });
  await w.tick(-10); await w.tick(-5);
  w.rail(B, 0);
  const r1 = await w.tick(1); w.elsRefresh();
  const r2 = await w.tick(6); const r3 = await w.tick(11); const r4 = await w.tick(16);
  const s = w.state();
  const obs = { acted: [acted(r1), acted(r2), acted(r3), acted(r4)], installed: sha12(w.install.commit), rollbacks: s.rollbacks.map(r => `${r.from}>${r.to}:${r.probes.join('+')}:${r.verdict}`),
    base: s.readings[sha12(B)]?.['seat-panes']?.detail ?? null };
  ctx.recorder.event('sup:canary-drop', obs);
  const want = { acted: [[], [`restart:RAIL-RESTART@${sha12(B)}`], [`rollback:RAIL@${sha12(B)}`], []], installed: sha12(A), rollbacks: [`${sha12(B)}>${sha12(A)}:seat-panes:fixed`], base: '8→3 (−63% > 50%)' };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('measured-drop-rollback', obs);
  return { ok: true };
}

// RAIL-CANARY-ATTRIBUTION ① — 12-02 16:04 shape: the land tick stopped progressing BEFORE the install; at +26 its age 28 > 25
async function preinstallStall(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [], landStallFrom: -2 });
  await w.tick(-10); await w.tick(-5);                 // baseline on A: land progress 4 min old
  w.rail(B, 0); w.elsRefresh();
  const acts: string[][] = [];
  for (const m of [6, 16, 26, 31]) acts.push(acted(await w.tick(m)));
  const s = w.state();
  const r = s.readings[sha12(B)]?.['land-tick-age'];
  const obs = { acts, doors: w.doors, mails: w.mails.length, installed: sha12(w.install.commit), rollbacks: s.rollbacks.length, restarted: Object.keys(s.restarted ?? {}),
    land: r ? `${r.ok}:${r.value}:${r.detail}` : null };
  ctx.recorder.event('sup:canary-preinstall-stall', obs);
  const want = { acts: [[], [], [], []], doors: [], mails: 0, installed: sha12(B), rollbacks: 0, restarted: [],
    land: 'null:33:33 > 25 · 설치(14:00Z) 전부터 멈춤(13:58Z) — 새 판 탓 아님' };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('preinstall-stall-not-attributed', obs);
  return { ok: true };
}

// RAIL-CANARY-ATTRIBUTION ② — the first rung heals: the els server is broken until restarted → restart → green → no rollback
async function restartHeals(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [], brokenUntilRestart: [B] });
  await w.tick(-10); await w.tick(-5);
  w.rail(B, 0); w.elsRefresh();
  const acts: string[][] = [];
  for (const m of [6, 11, 16, 31]) acts.push(acted(await w.tick(m)));
  const s = w.state();
  const obs = { acts, doors: w.doors, mails: w.mails.length, installed: sha12(w.install.commit), rollbacks: s.rollbacks.length, failSince: s.failSince };
  ctx.recorder.event('sup:canary-restart-heals', obs);
  const want = { acts: [[`restart:RAIL-RESTART@${sha12(B)}`], [], [], []], doors: ['dev.elanous.els@6', 'com.elanous.nexus@6'], mails: 0, installed: sha12(B), rollbacks: 0, failSince: null };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('restart-heals-no-rollback', obs);
  return { ok: true };
}

// RAIL-CANARY-ATTRIBUTION ③ — 12-02 16:04 rolled ONTO 38525dd4 (guardian lint refused): a previous build with a failing probe is never
// a target — the new build's regression is one no-target card naming it, the host keeps the new build
async function badTarget(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, { badBuilds: [B], lintBadBuilds: [A] });
  await w.tick(-10); await w.tick(-5);                 // A: guardian-lint refused (the other probes pass)
  w.rail(B, 0); w.elsRefresh();
  const r1 = await w.tick(6); const r2 = await w.tick(11);
  const s = w.state();
  const card = w.mails.find(m => m.key === `rail-canary:no-target:${sha12(B)}`);
  const obs = { acted: [acted(r1), acted(r2)], doors: w.doors, installed: sha12(w.install.commit), rollbacks: s.rollbacks.length,
    card: card ? [card.to, card.body.includes(`이전 빌드 ${sha12(A)} 는 캐너리가 건강하게 본 적 없는 판(실패 탐침 guardian-lint)`), card.body.includes('마지막 건강한 판 모름')] : null };
  ctx.recorder.event('sup:canary-bad-target', obs);
  const want = { acted: [[`card:no-target:${sha12(B)}`], []], doors: [], installed: sha12(B), rollbacks: 0, card: ['OP', true, true] };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('bad-target-card-not-rollback', obs);
  return { ok: true };
}

async function waitBeforeRestart(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  mkdirSync(ctx.universeRoot, { recursive: true });
  const recoveryPolicyPath = pathToFileURL(join(ctx.universeRoot, 'canary-recovery.yaml'));
  writeFileSync(recoveryPolicyPath, `decision:
  mode: rule
  choices: [restart, wait, rollback]
  rules:
    - { when: 'restarted == false', choice: wait, rationale: 'Wait for the next probe before restarting' }
    - { when: 'settle_remaining_ms > 0', choice: wait, rationale: 'The restart is still settling' }
    - { when: 'settle_remaining_ms <= 0', choice: rollback, rationale: 'The probe failed after settling' }
`);
  const w = world(ctx, { badBuilds: [B], recoveryPolicyPath });
  await w.tick(-10); await w.tick(-5);
  w.rail(B, 0); w.elsRefresh();
  const reports = [await w.tick(6), await w.tick(11)];
  const s = w.state();
  const obs = {
    errors: reports.map(r => r.error ?? null), planned: reports.map(r => r.planned), acted: reports.flatMap(acted),
    doors: w.doors, mails: w.mails.length, installed: sha12(w.install.commit), regressed: s.regressed,
    restarted: Object.keys(s.restarted ?? {}), rollbacks: s.rollbacks.length,
  };
  ctx.recorder.event('sup:canary-wait-before-restart', obs);
  const want = {
    errors: [null, null], planned: [0, 0], acted: [], doors: [], mails: 0, installed: sha12(B),
    regressed: ['seat-panes', 'fed-hands'], restarted: [], rollbacks: 0,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('wait-before-restart', obs);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SUP-CANARY-WAIT-BEFORE-RESTART', title: 'rail-canary: YAML wait on a confirmed regression before any restart', run: waitBeforeRestart },
  { id: 'SUP-CANARY-REGRESS', title: 'rail-canary (canary.check kind): #40735-shaped build (els seat=null from +3) → restart rung at +6 → still red → rollback at +11 · one OP card naming #40735 with the attribution line · verify fixed at +16', run: regress },
  { id: 'SUP-CANARY-HEALTHY', title: 'rail-canary: healthy swap ticked +1…+36 → no rollback · no card · window closed after +30', run: healthy },
  { id: 'SUP-CANARY-FLAP', title: 'rail-canary: a probe that recovers on the confirm re-read → no rollback · a real regression → one rollback · the same build re-installed and regressing → no second rollback, one limit card', run: flap },
  { id: 'SUP-CANARY-HOLD', title: 'rail-canary: regression under an active HOLD → the restart rung held twice (journal) · HOLD lifted → restart → rollback', run: hold },
  { id: 'SUP-CANARY-TIMEOUT', title: 'rail-canary (12-02 09:41): els side ls times out for the whole window under host load → rollback 0 · re-read once per tick · one «측정 불가 — 부하?» OP card when the window closes', run: timeout },
  { id: 'SUP-CANARY-TIMEOUT-RETRY', title: 'rail-canary: the first read of every tick times out · the re-read measures 8 → ok · no card · no rollback', run: timeoutRetry },
  { id: 'SUP-CANARY-DROP', title: 'rail-canary: a measured drop 8 → 3 panes (−63% > 50%) → restart at +6 → rollback 1 at +11 · verify fixed', run: drop },
  { id: 'SUP-CANARY-FALSE', title: 'rail-canary: OP GitHub budget 99% after the swap (not the build) → restart → rollback → still 99% after verify_min → one «되돌림 효과 없음» card · KPI false_rollbacks 1', run: falseRollback },
  { id: 'SUP-CANARY-PREINSTALL-STALL', title: 'rail-canary (RAIL-CANARY-ATTRIBUTION · 12-02 16:04): the land tick stalled before the install → age 33 > 25 is not the new build\'s fault → no restart · no rollback', run: preinstallStall },
  { id: 'SUP-CANARY-RESTART-HEALS', title: 'rail-canary (RAIL-CANARY-ATTRIBUTION): a regression the restart rung heals → restart once · no rollback', run: restartHeals },
  { id: 'SUP-CANARY-BAD-TARGET', title: 'rail-canary (RAIL-CANARY-ATTRIBUTION · 12-02 16:04): the previous build fails guardian-lint → no rollback onto it · one no-target card naming it', run: badTarget },
];
