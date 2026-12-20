// GUARDIAN-SITUATION-BOARD-HEAL (대표 12-19 08:5x «전체 상황 조망을 수호자가 못 보고 있다 · 리터럴로 박혀 있는 상황도 모르고 · 상황별로
// 수리해서 레인에 넣을 줄도 모른다»). Scene on the REAL guardian pulse (runResidentPulse) with the shipped policies
// (guardian-situation-board.yaml · guardian-world-rows.yaml doors · the rule source files) and the board's own live helpers
// (lanesAndFreezes · spotInputs · hostInputs · readRuleValues · drFromTsv) over fixture ledgers shaped like today's:
//   DISK      minim5 lane closed «reserved (disk pressure — free 18109MB < 20480MB…)» 52 min → board row (age · rule
//             macrophage-hygiene.yaml:hand_wt_age.hold.free_mb_below=20480) → ladder runs disk-reclaim once («[ladder]» act row ·
//             ssh minim5 … hand workspace gc) → +25 min the hold lifted → «복귀 minim5»
//   FREEZE    impl knob frozen 40 min with queue 863 → one OP line with the unfreeze command (the guardian is not the parent) ·
//             the same freeze with queue 0 (release window · demand 0) → shown, no line (CHECKLIST 10)
//   BOOT      spot 12190658 push-failed rc=128 (host observation) → host-quarantine door once (eln world host set … --health down)
//   RUNAWAY   9 launches in the hour, 6 of them failed → board row «failed 6 counted» · rule fleet.yaml:scale_up.step_max · OP line
//   IDEMPOTENT the same pulse again +5 min → no second door run, no second OP line (the hour key)
//   UNREADABLE every family unreadable → «못 읽은 원천» line · no door · no line (CHECKLIST 6)
//   REPAIR-OFF act_after_min past every age (the ladder off) → no door ran — the DISK/BOOT assertions would be RED
//   DR        golden-ledger.tsv 71 h old (> 26 h) and image 0.4.17 ≠ installed 0.4.20 → «비상 전환 준비도» line ⊕ one repair attempt
// Fakes are boundaries only: the clock, the door exec (ssh / the eln door CLI), the mail port. No shadow mode.
import { afterEach, setDefaultTimeout, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runResidentPulse, type PulseDeps } from './pulse.js';
import { fileMemory } from '../judge-butler/memory.js';
import { loadWorldRowsPolicy, appendAct, readActs, judgeActs, learnFromOutcomes } from '../kit/res-organs/world-rows-live.js';
import { runDoor, type HostView, type WorldInput } from '../kit/res-organs/world-rows.js';
import { drFromTsv, hostInputs, lanesAndFreezes, loadBoardPolicy, readRuleValues, spotInputs } from '../kit/res-organs/situation-board-live.js';
import { sameVersion, situationBoard, type BoardInput, type BoardPolicy } from '../kit/res-organs/situation-board.js';

const T0 = new Date('2026-12-19T00:00:00.000Z');
const MIN = 60_000; // 출처: #40065 test clock unit — one minute in ms
const at = (m: number): Date => new Date(T0.getTime() + m * MIN);
const iso = (m: number): string => at(m).toISOString();
// R-TST17: multi-tick simulations reopen the full guardian and its on-disk ledgers.
setDefaultTimeout(60_000);
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const SPOT = 'spot-aws-12190658-4e59209b';
const hv = (host: string, o: Partial<HostView> = {}): HostView => ({ host, spot: false, hq: false, state: 'active', health: 'ready', lastSeenAt: iso(0), probed: true, reachable: true, leaseState: null, load1: 1, ncpu: 16, onboard: null, ...o });

interface World { lanesBlind: boolean; spotQuarantined: boolean; diskHeld: boolean; freezeQueue: number; spotPushFail: boolean; unreadable: boolean; golden: string; blind: boolean; minim5Open: boolean; boardError: string | null }
const GOLDEN_OLD = 'ts_kst\timage\tfamily\tsha\teln_version\tsize_gb\tbake_sec\tsecrets_scan\tboot_test\tnote\n2026-12-16 09:20:29\telanous-hq-golden-20261216-0907\telanous-hq-golden\t90dab773ef5c\t0.4.17-dev.0\t62.4\t809\tok\tok(78s)\tpromoted=true\n';

/** The board reading — the live reader's helpers over fixture ledgers (the resource-ledger read is the only part replaced). */
/** The world's host rows this pulse (the registry health the lanes read) — the SAME rows reach the world table and, through the pulse's
 *  own situationPass (worldRead → readingOf(hosts)), the board · blind = the host family unread (unobservable). */
const hostViews = (w: World): HostView[] => [hv('msb1'), hv('minim5', { health: w.diskHeld ? 'reserved' : 'ready' }), hv('mshq', { hq: true }), hv(SPOT, { spot: true, health: w.spotQuarantined ? 'down' : 'ready' })];

/** The board reading — the live reader's helpers over fixture ledgers; `hosts` = what the pulse handed d.situation (its world rows). */
function boardInput(w: World, now: Date, policy: BoardPolicy, seen: Record<string, string>, hosts: readonly HostView[] | null): BoardInput {
  if (w.unreadable) return { nowMs: now.getTime(), hosts: null, lanes: null, freezes: null, spots: null, llm: null, mail: null, dr: [], ruleValues: readRuleValues(policy), seen, unreadable: ['호스트(원장·관측)', 'stage-slots', '스팟 함대', 'LLM 자격(brain status)', '우편(GUARDIAN)'] };
  const hold = 'disk pressure — free 18109MB < 20480MB after the hand worktree pass';
  const snapshot = { stages: {
    test: { queueDepth: 30, why: 'x', lane: { open: [{ host: 'msb1', room: 4 }, ...(w.minim5Open ? [{ host: 'minim5', room: 4 }] : [])], closed: w.diskHeld ? [{ host: 'minim5', why: `reserved (${hold})` }, { host: 'mshq', why: 'HQ is reserved for essential workloads' }] : [{ host: 'mshq', why: 'HQ is reserved for essential workloads' }] } },
    impl: { queueDepth: w.freezeQueue, why: `대기 ${w.freezeQueue} · 손잡이 동결(효과 없는 증설 2회 · ${iso(-40)}) — 그대로 · 구조 처방 대기`, lane: { open: [{ host: 'msb1', room: 24 }], closed: [] } },
  } };
  const knobs = [{ kind: 'knob', elan: 'GUARDIAN', knob: 'stage-slots.impl.cap', status: 'frozen', at: iso(-40) }];
  const { lanes, freezes, openHosts } = lanesAndFreezes(snapshot, knobs);
  const fleet = { workers: [
    ...Array.from({ length: 6 }, (_, i) => ({ host: `spot-gcp-12190818-${i}`, state: 'failed', stateAt: iso(-30), launchedAt: iso(-50), instanceId: `i-${i}`, why: "onboard sanitize exit 1: source_tree_fresh: Cloning into '/home/x/source/elanous-agent'... fatal: could not read" })),
    ...Array.from({ length: 3 }, (_, i) => ({ host: `spot-aws-ok-${i}`, state: 'ready', stateAt: iso(-20), launchedAt: iso(-45), instanceId: `j-${i}` })),
    { host: SPOT, state: 'ready', stateAt: iso(-25), launchedAt: iso(-70), instanceId: 'k-1' },
  ] };
  const actors = [{ id: 'host:minim5', host: 'minim5', meta: w.diskHeld ? { diskHold: { since: iso(-52), freeMb: 18109, why: 'free 18109MB < 20480MB after the hand worktree pass' } } : {} }];
  const transport = new Map(w.spotPushFail ? [[SPOT, [{ signal: 'push', ok: false, rc: 128, at: iso(-20), detail: 'infra pregate push-failed rc=128 access rights' }]]] : []);
  const dr = [drFromTsv(w.golden, policy.dr.find(d => d.id === 'golden-image')!)].filter(x => x !== null);
  // BLIND: the host ⊕ lane families unread this pulse (the reader's port failed) — everything else still read
  // LANES-BLIND: the stage-slots snapshot unread while the host rows ARE read (the blocked hosts are in the world table)
  if (w.lanesBlind && hosts) return { nowMs: now.getTime(), hosts: hostInputs(hosts, actors, transport), lanes: null, freezes: null, openHosts: null, spots: spotInputs(fleet), llm: [], mail: [], dr, installed: '0.4.20-dev.0', ruleValues: readRuleValues(policy), seen, unreadable: ['stage-slots'] };
  if (w.blind || !hosts) return { nowMs: now.getTime(), hosts: null, lanes: null, freezes, openHosts: null, spots: spotInputs(fleet), llm: [], mail: [], dr, installed: '0.4.20-dev.0', ruleValues: readRuleValues(policy), seen, unreadable: ['호스트(원장·관측)', 'stage-slots'] };
  return { nowMs: now.getTime(), hosts: hostInputs(hosts, actors, transport), lanes, freezes, openHosts, spots: spotInputs(fleet), llm: [], mail: [], dr, installed: '0.4.20-dev.0', ruleValues: readRuleValues(policy), seen };
}

function scene(o: { policy?: (p: BoardPolicy) => BoardPolicy } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'guardian-board-')); roots.push(root);
  const memory = fileMemory(root, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP', 'SIM']) });
  memory.setLevel('L1', 'OP', 'situation board scene', T0);
  const wp = loadWorldRowsPolicy(); const bp = (o.policy ?? (p => p))(loadBoardPolicy());
  const posts = new Map<string, { to: string; body: string }>(); const execs: string[][] = []; let seen: Record<string, string> = {};
  // the learning port: the REAL learnFromOutcomes (lessons in the scene's state root) — every outcome it was handed is recorded
  const learned: Array<{ action: string; target: string; outcome: string }> = [];
  // what the pulse handed d.situation each tick (its own world host rows · null = unobservable)
  const seenHosts: Array<string[] | null> = [];
  const w: World = { lanesBlind: false, spotQuarantined: false, diskHeld: true, freezeQueue: 863, spotPushFail: true, unreadable: false, golden: GOLDEN_OLD, blind: false, minim5Open: false, boardError: null };
  const tick = (now: Date) => {
    const empty = { unobservable: 'scene' } as const;
    // the world table carries the real blocked hosts (minim5 disk hold · the rc128 spot) — blind = the host family unobservable
    const input: WorldInput = { desk: empty, spotGraph: empty, hosts: w.blind ? { unobservable: 'scene: host ledger port failed' } : hostViews(w), accounts: empty, clamps: empty, registryDrift: null, nowMs: now.getTime() };
    const d: PulseDeps = {
      stateRoot: root, now, memory, probes: () => [], fuelSnapshot: () => null, refreshFuel: () => {}, credentials: () => [], scanSecrets: () => [], supervisors: () => [],
      // the mail port: one row per key (the live port is appendOnce by key)
      post: (key, to, body) => { if (posts.has(key)) return 0; posts.set(key, { to, body }); return posts.size; },
      heavy: () => { throw new Error('no heavy view in this scene'); }, beat: () => {},
      world: () => ({ input, policy: wp }),
      // the door runs the SHIPPED door steps — only the process exec (ssh / the eln door CLI) is the fake boundary
      worldAct: (action, target, why) => {
        const door = wp.doors[action];
        if (!door) return { ok: false, line: `문 없음 ${action}` };
        const r = runDoor(door, { target, why, account: '', provider: 'codex', repo: '/repo' }, wp.forbidArgv, (argv) => {
          execs.push([...argv]);
          // the registry write the real `eln world host set … --health down` makes — the next pulse's world rows read it
          if (argv.includes('host') && argv.includes('set') && argv.includes('down')) w.spotQuarantined = true;
          return { status: 0, out: 'ok' };
        });
        return { ok: r.ok, line: r.line };
      },
      worldLedger: () => ({ append: row => { appendAct(root, row); }, judge: (still, after, defer) => judgeActs(root, still, now.getTime(), after, defer), outcomes: () => readActs(root).outcomes, acts: () => readActs(root).acts }),
      worldLearn: (outcomes, promoteAfter) => { for (const o of outcomes) learned.push({ action: o.action, target: o.target, outcome: o.outcome }); return learnFromOutcomes(root, outcomes, promoteAfter, now); },
      situation: (hosts) => { seenHosts.push(hosts ? hosts.map(h => `${h.host}:${h.health}`) : null); return w.boardError ? { error: w.boardError } : { input: boardInput(w, now, bp, seen, hosts), policy: bp }; },
      situationSeen: (s) => { seen = { ...s }; },
    };
    return runResidentPulse(d);
  };
  return { root, w, tick, posts, execs, bp, learned, seenHosts };
}

const boardPosts = (posts: Map<string, { to: string; body: string }>) => [...posts].filter(([k]) => k.startsWith('guardian-board:')).map(([, v]) => v);
const fact0 = (r: ReturnType<typeof runResidentPulse>): string => r.elan?.facts[0] ?? '';

describe('GUARDIAN-SITUATION-BOARD-HEAL', () => {
  test('four situations → board rows (reason · age · rule) · ladder rows · OP lines · idempotent · recovery returns to the lane', () => {
    const s = scene();
    const r1 = s.tick(T0);
    const board = fact0(r1);
    // the board is the FIRST fact of the brain turn (the judge keeps 12) — every situation with its age and its rule source
    expect(board).toContain('## 수호자 상황판');
    expect(board).toMatch(/레인 minim5 quarantined 52분 — reserved \(disk pressure/u);
    expect(board).toContain('macrophage-hygiene.yaml:hand_wt_age.hold.free_mb_below=20480(원장 키 없음)');
    expect(board).toMatch(/손잡이 stage-slots\.impl\.cap draining 40분 — 손잡이 동결 impl · 대기 863/u);
    expect(board).toContain('elan-ledger.yaml:knob.freeze_after_no_effect=2');
    expect(board).toMatch(new RegExp(`호스트 ${SPOT} quarantined 20분 — push-failed rc=128`, 'u'));
    expect(board).toMatch(/스팟 함대 spot-fleet requested 50분 — runaway count: launches last hour 9 \(failed 6 counted\)/u);
    expect(board).toContain('guardian-spot-workers/fleet.yaml:scale_up.step_max=7');
    expect(board).toContain('설계상 닫힘(사다리 없음): mshq(hq-reserved)');
    expect(board).toContain('실패 스팟(최근 6h · 레인 밖) 6 — 사유 onboard sanitize exit 1');
    expect(board).toMatch(/비상 전환 준비도: 골든 이미지 \d+(\.\d)?일 전 ✗>1\.1일 판 0\.4\.17-dev\.0≠설치본 0\.4\.20-dev\.0/u);
    expect(board).toContain('Backup RPO 미측정(원격)');
    expect(board).toContain('리터럴(원장 키 없음 · 칸 후보)');
    // ladder: the two doors ran once each through the shipped door steps · «[ladder]» act rows in world-actions.jsonl
    expect(s.execs).toEqual([
      ['ssh', 'minim5', 'bash -lc "eln hand workspace gc --worktrees --last --detach --json"'],
      expect.arrayContaining(['eln', 'world', 'host', 'set', SPOT, '--health', 'down', '--by', 'GUARDIAN']),
    ]);
    // the blocked targets reached the board through the pulse's own world rows (not a side channel)
    expect(s.seenHosts[0]).toEqual(['msb1:ready', 'minim5:reserved', 'mshq:ready', `${SPOT}:ready`]);
    const acts = readActs(s.root).acts.filter(a => a.line.startsWith('[ladder]'));
    expect(acts.map(a => `${a.action} ${a.target} ${a.ok}`)).toEqual(['disk-reclaim minim5 true', `host-quarantine ${SPOT} true`]);
    // no guardian door: freeze (the parent decides) · runaway (#48157 scaleUpInspection) → ONE L0 line this hour
    const lines = boardPosts(s.posts);
    expect(lines.length).toBe(1);
    // the L0 line rides the guardian's declared voice door (agent.yaml voice.door → COS · «OP 수신 = COS 한 문»)
    expect(lines[0]!.to).toBe('COS');
    expect(lines[0]!.body).toContain('eln elan knob unfreeze GUARDIAN stage-slots.impl.cap --by OP');
    expect(lines[0]!.body).toMatch(/spot-fleet .*failed 6 counted/u);
    expect(lines[0]!.body).not.toContain('golden-image');
    expect(r1.elan?.situation?.ladder.filter(l => l.includes('hq-golden-daily'))).toHaveLength(1);
    expect(lines[0]!.body).not.toContain('minim5');   // the guardian repairs that one itself
    expect(r1.elan?.situation?.ladder.some(l => l.startsWith('disk-reclaim minim5 ok'))).toBe(true);
    const posted = boardPosts(s.posts).length;

    // IDEMPOTENT: +5 min the same world → no second door run, no second OP line · the doors wait for the remeasure
    const r2 = s.tick(at(5));
    expect(s.execs.length).toBe(2);
    expect(boardPosts(s.posts).length).toBe(posted);
    expect(r2.elan?.situation?.ladder).toContain('disk-reclaim minim5 재측정 대기 15분');
    // the quarantine door's registry write reached the next pulse's world rows: the spot is out of the lanes (down)
    expect(s.seenHosts[1]).toContain(`${SPOT}:down`);

    // RECOVERY: +25 min the hold lifted (the pass freed the disk) → minim5 leaves the board · «복귀» line · no OP line for it
    s.w.diskHeld = false; s.w.minim5Open = true;
    const r3 = s.tick(at(25));
    expect(s.seenHosts.at(-1)).toContain('minim5:ready');
    expect(fact0(r3)).not.toContain('레인 minim5');
    expect(r3.elan?.situation?.ladder.some(l => l.startsWith('복귀 minim5 — disk-reclaim'))).toBe(true);
    // +65 min (next hour): the spot still fails after its quarantine + remeasure → ladder spent → in the next hour's one line
    const r4 = s.tick(at(65));
    const l4 = boardPosts(s.posts);
    expect(l4.length).toBe(2);
    expect(l4[1]!.body).toMatch(new RegExp(`${SPOT} — host-quarantine 뒤 20분 재측정에도 막힘`, 'u'));
    expect(r4.elan?.situation?.ladder.some(l => l.startsWith('OP 한 통'))).toBe(true);
    expect(s.execs.length).toBe(2);   // no door re-run after a spent ladder
  });

  test('freeze with queue 0 (release window · demand 0) is shown, never laddered (CHECKLIST 10)', () => {
    const s = scene();
    s.w.freezeQueue = 0; s.w.diskHeld = false; s.w.spotPushFail = false;
    const r = s.tick(T0);
    expect(fact0(r)).not.toContain('손잡이 stage-slots.impl.cap');
    expect(boardPosts(s.posts).some(l => l.body.includes('stage-slots.impl.cap'))).toBe(false);
  });

  test('UNREADABLE: every family unreadable → «못 읽은 원천» line · no door · no OP line about a resource (CHECKLIST 6 · 11)', () => {
    const s = scene();
    s.w.unreadable = true;
    const r = s.tick(T0);
    expect(fact0(r)).toContain('못 읽은 원천: 호스트(원장·관측) · stage-slots · 스팟 함대');
    expect(fact0(r)).toContain('골든 이미지 미측정');
    expect(s.execs).toEqual([]);
    expect(boardPosts(s.posts)).toEqual([]);
  });

  test('REPAIR-OFF: the ladder off (act_after_min past every age) → no door ran (the DISK · BOOT assertions above are RED)', () => {
    const s = scene({ policy: p => ({ ...p, actAfterMin: 100_000 }) });
    const r = s.tick(T0);
    expect(fact0(r)).toContain('레인 minim5 quarantined 52분');   // still seen …
    expect(s.execs).toEqual([]);                                 // … but nothing repaired
    expect(readActs(s.root).acts.filter(a => a.line.startsWith('[ladder]'))).toEqual([]);
  });

  test('BOARD-UNREADABLE: the policy / reader fails → the first fact says «못 읽음» · no ladder · no line (RED before: null dropped it)', () => {
    const s = scene();
    s.w.boardError = 'guardian-situation-board.yaml: act_after_min: number required';
    const r = s.tick(T0);
    expect(fact0(r)).toContain('## 수호자 상황판 — 못 읽음: guardian-situation-board.yaml: act_after_min: number required');
    expect(r.elan?.situation?.error).toContain('act_after_min');
    expect(s.execs).toEqual([]);
    expect(boardPosts(s.posts)).toEqual([]);
  });

  test('REPAIRED-THEN-BLIND: disk-reclaim ran · the host/lane families unread past outcome_after_min → no return · no outcome · no lesson; read again → healed', () => {
    const s = scene();
    s.tick(T0);
    expect(readActs(s.root).acts.some(a => a.action === 'disk-reclaim')).toBe(true);
    s.w.diskHeld = false; s.w.blind = true;
    const r = s.tick(at(25));   // > outcome_after_min (20): the world ledger would judge it now
    expect(fact0(r)).toContain('못 읽은 원천: 호스트(원장·관측) · stage-slots');
    expect(r.elan?.situation?.ladder).toContain('복귀 판정 보류 — 호스트·레인 원천을 못 읽음');
    expect(r.elan?.situation?.ladder.some(l => l.startsWith('복귀 minim5'))).toBe(false);
    expect(s.learned.filter(l => l.action === 'disk-reclaim')).toEqual([]);   // no lesson input …
    expect(readActs(s.root).outcomes.filter(o => o.action === 'disk-reclaim')).toEqual([]);   // unjudged — neither healed nor no-effect
    // still blind long past any window (+70 · +200 min > remeasure ×3): no outcome, no lesson — unobserved stays unobserved
    const diskLearned = () => s.learned.filter(l => l.action === 'disk-reclaim');
    expect(diskLearned()).toEqual([]);
    for (const m of [70, 200]) { s.tick(at(m)); expect(readActs(s.root).outcomes.filter(o => o.action === 'disk-reclaim')).toEqual([]); expect(diskLearned()).toEqual([]); }
    // the board itself unreadable is the same: no outcome
    s.w.blind = false; s.w.boardError = 'reader down';
    s.tick(at(210));
    expect(readActs(s.root).outcomes.filter(o => o.action === 'disk-reclaim')).toEqual([]);
    expect(diskLearned()).toEqual([]);
    // read again with minim5 measured OPEN → the outcome is judged healed (the «복귀» line has its own window · the act is old now)
    s.w.boardError = null; s.w.minim5Open = true;
    s.tick(at(215));
    expect(readActs(s.root).outcomes.filter(o => o.action === 'disk-reclaim').map(o => o.outcome)).toEqual(['healed']);
    // learning only now, on the observed outcome — exactly one healed lesson input
    expect(diskLearned()).toEqual([{ action: 'disk-reclaim', target: 'minim5', outcome: 'healed' }]);
  });

  test('LANES-BLIND WITH BLOCKED HOSTS: the world table carries minim5 (disk hold) ⊕ the rc128 spot while the lane source is unread → worldFacet judges nothing healed · no lesson; read again still held → no-effect (observed)', () => {
    const s = scene();
    s.tick(T0);
    expect(readActs(s.root).acts.filter(a => a.line.startsWith('[ladder]')).map(a => `${a.action} ${a.target}`)).toEqual(['disk-reclaim minim5', `host-quarantine ${SPOT}`]);
    s.w.lanesBlind = true;   // minim5 still held · the spot now down — both IN the world host rows the pulse reads
    for (const m of [25, 70, 200]) {
      const r = s.tick(at(m));   // every tick past outcome_after_min (20) and past remeasure ×3 (60)
      expect(s.seenHosts.at(-1)).toEqual(['msb1:ready', 'minim5:reserved', 'mshq:ready', `${SPOT}:down`]);
      expect(fact0(r)).toContain('못 읽은 원천: stage-slots');
      expect(r.elan?.situation?.ladder).toContain('복귀 판정 보류 — 호스트·레인 원천을 못 읽음');
      expect(readActs(s.root).outcomes.filter(o => o.action === 'disk-reclaim' || o.action === 'host-quarantine')).toEqual([]);
      expect(s.learned.filter(l => l.action === 'disk-reclaim' || l.action === 'host-quarantine')).toEqual([]);
    }
    // read again, minim5 still held → the act is judged on the observation: no-effect (never healed) · no healed lesson
    s.w.lanesBlind = false;
    s.tick(at(205));
    expect(readActs(s.root).outcomes.filter(o => o.action === 'disk-reclaim').map(o => o.outcome)).toEqual(['no-effect']);
    expect(s.learned.filter(l => l.action === 'disk-reclaim' && l.outcome === 'healed')).toEqual([]);
  });

  test('ROW-GONE-NOT-OPEN: the hold row left but minim5 is not measured open in any lane → «복귀 판정 보류», not «복귀»', () => {
    const s = scene();
    s.tick(T0);
    s.w.diskHeld = false; s.w.minim5Open = false;
    const r = s.tick(at(25));
    expect(r.elan?.situation?.ladder).toContain('복귀 판정 보류 minim5 — 막힘 행은 없지만 레인 open 측정 없음');
    expect(r.elan?.situation?.ladder.some(l => l.startsWith('복귀 minim5'))).toBe(false);
  });

  test('VERSION: semver equality — 0.4.1 is not 0.4.17 (a prefix is never the same release) · the mismatch is a board row', () => {
    expect(sameVersion('0.4.17-dev.0', '0.4.1-dev.0')).toBe(false);
    expect(sameVersion('0.4.17', '0.4.1')).toBe(false);
    expect(sameVersion('0.4.20-dev.0 261219_0845 037e3f5', '0.4.20-dev.0')).toBe(true);
    expect(sameVersion('v0.4.20-dev.0', '0.4.20-dev.0')).toBe(true);
    expect(sameVersion('0.4.20-dev.0', '0.4.20')).toBe(false);
    expect(sameVersion('garbage', 'garbage')).toBe(false);
    const p = loadBoardPolicy();
    const tsv = GOLDEN_OLD.replace('0.4.17-dev.0', '0.4.1-dev.0').replace('2026-12-16 09:20:29', '2026-12-19 08:00:00');
    const v = drFromTsv(tsv, p.dr.find(d => d.id === 'golden-image')!)!;
    const b = situationBoard({ nowMs: T0.getTime(), hosts: [], lanes: [], freezes: [], spots: [], llm: [], mail: [], dr: [v], installed: '0.4.17-dev.0', ruleValues: {}, seen: {} }, p);
    expect(b.rows.find(r => r.id === 'golden-image:version')?.reason).toBe('골든 이미지 판 0.4.1-dev.0 ≠ 설치본 0.4.17-dev.0');
  });

  test('pure: every class rule source resolves to a value (a renamed key is a board «못 읽음», caught here)', () => {
    const p = loadBoardPolicy();
    const v = readRuleValues(p);
    const missing = Object.entries(v).filter(([, x]) => x === undefined).map(([k]) => k);
    expect(missing).toEqual([]);
    const b = situationBoard({ nowMs: T0.getTime(), hosts: [], lanes: [], freezes: [], spots: [], llm: [], mail: [], dr: [], ruleValues: v, seen: {} }, p);
    expect(b.due).toEqual([]);
  });
});
