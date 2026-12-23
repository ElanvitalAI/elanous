import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initialHistoryScroll } from '../../../loop-agent/v3/loop-history.js';
import { colorizeLoopView, loopViewSession, organBar } from '../../../loop-agent/v3/loop-view-cli.js';
import { loadLoopViewPolicy, type LoopViewSnapshot } from '../../../loop-agent/v3/loop-view.js';
import { collectOrganView, findOrganView, loadOrganViewPolicy, readOrganMembers, type OrganViewSnapshot } from '../../../loop-agent/v3/organ-view.js';
import { historyFrame, memberChip, organHeader } from '../../../tui/widgets/scenes/loop-agent-view.js';
import type { SimWorldRecorder } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const NOW = new Date('2026-12-09T03:20:00.000Z'); // 12:20 KST
const kstIso = (hhmm: string): string => `2026-12-09T${String(Number(hhmm.slice(0, 2)) - 9).padStart(2, '0')}:${hhmm.slice(3)}:00.000Z`;

export interface OpElanViewMembersProbeResult {
  readonly unionStates: readonly string[];
  readonly corruptStates: readonly string[];
  readonly unionChips: readonly string[];
  readonly mergedLines: readonly string[];
}

function check(cond: boolean, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function checkEqual<T>(actual: T, expected: T, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label} mismatch:\nactual:   ${a}\nexpected: ${b}`);
}

function writeJsonl(path: string, rows: readonly unknown[]): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${rows.map(r => JSON.stringify(r)).join('\n')}\n`);
}

function seedOrganTree(repo: string): void {
  mkdirSync(join(repo, 'graphs', 'loop-agents', '_organs', 'op'), { recursive: true });
  copyFileSync(
    join(REPO, 'graphs', 'loop-agents', '_organs', 'op', 'organ.yaml'),
    join(repo, 'graphs', 'loop-agents', '_organs', 'op', 'organ.yaml'),
  );
  // ORGAN-MEMBERS-FROM-LIAISON: OP members are generated from liaison-map up: OP — the seeded tree carries the real map
  mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });
  copyFileSync(join(REPO, 'graphs', 'policies', 'liaison-map.yaml'), join(repo, 'graphs', 'policies', 'liaison-map.yaml'));
  for (const { agent } of readOrganMembers(REPO, 'op', null).members) {
    mkdirSync(join(repo, 'graphs', 'loop-agents', agent), { recursive: true });
    copyFileSync(join(REPO, 'graphs', 'loop-agents', agent, 'agent.yaml'), join(repo, 'graphs', 'loop-agents', agent, 'agent.yaml'));
  }
  mkdirSync(join(repo, 'graphs', 'triggers'), { recursive: true });
  writeFileSync(join(repo, 'graphs', 'triggers', 'stage-meter.yaml'), 'graph_id: stage-meter\n'); // the doctor feed = TC stage meter (대표 12-21)
  writeFileSync(join(repo, 'graphs', 'triggers', 'op-landing-auditor.yaml'), 'id: op-landing-auditor\n');
  // op-ceo-tick.yaml and op-inspector remain absent → grey «아직 착지 전» member chips
}

const captainFixture = (): LoopViewSnapshot => ({
  id: 'steward-mail',
  address: 'COS',
  name: 'cos',
  role: '비서실장',
  brain: 'terra',
  space: 'OP',
  spaceDeclared: true,
  l0: 'OP',
  level: 'live',
  levelBy: 'default',
  lastTickAt: kstIso('12:17'),
  ageMin: 3,
  cadenceMin: 5,
  staleAfterMin: 15,
  liveness: 'alive',
  ticks: 1290,
  kpis: [],
  recent: [],
  unread: { count: 0, rows: [] },
  sent: [],
  lessons: { active: 37, candidate: 0, rows: [] },
  knowhow: 5,
  refused: null,
  watch: [],
});

/**
 * OP-ELAN-VIEW-1 probe (imported by OP-ELAN-VIEW-3 and executable standalone via `bun`):
 * verifies resident/feed union, alive/stalled/never/unlanded («아직 착지 전») member chips via the real
 * organ renderer, and continued merging without false alive status when a ledger is missing or unreadable.
 */
export async function probeOpElanViewMembers(root: string, recorder?: SimWorldRecorder): Promise<OpElanViewMembersProbeResult> {
  const op = findOrganView(loadOrganViewPolicy(join(REPO, 'graphs', 'policies', 'organ-view.yaml')), 'OP');
  check(op !== null, 'failed to load OP organ-view policy');

  // 1) Resident ⊕ feed union: alive · stalled · never · grey «아직 착지 전»
  const unionRepo = join(root, 'union-repo');
  const unionState = join(root, 'union-state');
  seedOrganTree(unionRepo);

  writeJsonl(join(unionState, 'cos', 'intake.jsonl'), [
    { at: Date.parse(kstIso('12:14')), decision: 'fold', source: 'mail', reason: 'dup', grade: 'info', body: 'brief fold #343740' },
  ]);
  mkdirSync(join(unionState, 'loop-agents', 'steward-mail'), { recursive: true });
  writeFileSync(join(unionState, 'loop-agents', 'steward-mail', 'last-tick.json'), JSON.stringify({ at: kstIso('12:17') }));
  writeJsonl(join(unionState, 'stage-meter', 'observations.jsonl'), [
    {
      at: kstIso('12:16'),
      outcome: 'ongoing',
      cause: 'review_tick_health',
      metrics: { review_tick_health: 74, lands_per_hour: 11, greens_per_hour: 9, 'target:lands_per_hour': 50, 'target:greens_per_hour': 10 },
    },
  ]);
  mkdirSync(join(unionState, 'loop-agents', 'bottleneck-doctor'), { recursive: true });
  writeFileSync(join(unionState, 'loop-agents', 'bottleneck-doctor', 'state.json'), JSON.stringify({ episodes: [] }));
  mkdirSync(join(unionState, 'loop-agents', 'fed-auditor'), { recursive: true });
  writeFileSync(join(unionState, 'loop-agents', 'fed-auditor', 'state.json'), JSON.stringify({ lastTickAt: kstIso('12:19') }));
  // landing-audit older than fresh_min (90m): 10:00 is 140m before 12:20 → stalled («✕ 착지감사 2시간»)
  writeJsonl(join(unionState, 'elan', 'organs', 'op', 'landing-audit.jsonl'), [
    { at: kstIso('10:00'), window_min: 60, total: 12, first: { class: 'build-red', count: 6, owner: 'TRAIN-MANAGER' }, acts: [] },
  ]);

  const unionSnap: OrganViewSnapshot = collectOrganView({
    repo: unionRepo,
    stateRoot: unionState,
    now: NOW,
    decl: op,
    unread: () => 2,
    timeZone: 'Asia/Seoul',
    git: () => ({ branch: 'master', dirty: true }),
  });

  // 178a1e3097: resident membership comes from the live liaison rule, not a historical roster.
  // 878141c057: the TC meter remains a timeline/KPI feed, never an OP member.
  const residents = readOrganMembers(REPO, op.id, null).members;
  check(residents.some(m => m.agent === op.captain), 'live membership must include the captain');
  const expectedResidents = residents.map(m => ({
    ref: `resident:${m.agent}`,
    label: op.feeds.find(f => f.agent === m.agent && !f.read)?.label ?? m.label,
    captain: m.agent === op.captain,
  }));
  const extraFeeds = op.feeds.filter(f => !f.read && !residents.some(m => m.agent === f.agent));
  const feedProof: Record<string, { state: string; chip: string; corrupt: string }> = {
    landing: { state: 'stalled', chip: '✕ 착지감사 2시간', corrupt: '○ 착지감사 틱 없음' },
    ceo: { state: 'unlanded', chip: '[아직 착지 전 · CEO틱 OP-ELAN-THINK-LAYER]', corrupt: '[아직 착지 전 · CEO틱 OP-ELAN-THINK-LAYER]' },
    inspector: { state: 'unlanded', chip: '[아직 착지 전 · 감독 OP-ELAN-INSPECTOR]', corrupt: '[아직 착지 전 · 감독 OP-ELAN-INSPECTOR]' },
  };
  for (const feed of extraFeeds) check(feedProof[feed.id] !== undefined, `seed a state proof for feed ${feed.id}`);
  const expectedRefs = [...expectedResidents.map(m => m.ref), ...extraFeeds.map(f => f.trigger ? `trigger:${f.trigger}` : `resident:${f.agent ?? f.id}`)];
  checkEqual(unionSnap.members.map(m => m.ref), expectedRefs, 'live resident/feed union');
  const expectedStates = [
    ...expectedResidents.map(m => `${m.label}:${m.captain ? 'alive' : 'never'}`),
    ...extraFeeds.map(f => `${f.label}:${feedProof[f.id]!.state}`),
  ];
  const expectedChips = [
    ...expectedResidents.map(m => m.captain ? `● ${m.label} 3분` : `○ ${m.label} 틱 없음`),
    ...extraFeeds.map(f => feedProof[f.id]!.chip),
  ];
  const unionStates = unionSnap.members.map(m => `${m.label}:${m.state}`);
  checkEqual(unionStates, expectedStates, 'union member states');
  const unionChips = unionSnap.members.map(memberChip);
  checkEqual(unionChips, expectedChips, 'union member chips');
  const alive = expectedResidents.filter(m => m.captain).length;
  const unlanded = extraFeeds.filter(f => feedProof[f.id]!.state === 'unlanded').length;
  const total = expectedRefs.length;

  const headLines = organHeader(unionSnap, 150);
  checkEqual(
    headLines,
    [
      `● OP * master · COO · 멤버 ${alive}/${total - unlanded} 살아 있음 (+${unlanded} 착지 전) [● 살아 있음]`,
      '  캡틴 COS · 공간 OP · 대화 = COS 접수 (crown 우편은 Director) · 정의 graphs/loop-agents/_organs/op/organ.yaml',
      '  KPI [✕ 착지/h 11 (목표 ≥50)] [✕ 초록/h 9 (목표 ≥10)] [✕ 미답 2 (목표 =0)] [✓ 1]',
      '  ✓ 지금 막힘 없음 (열린 처방 0)',
      `  멤버 ${expectedChips.join(' · ')}`,
    ],
    'organHeader lines',
  );
  check(colorizeLoopView(headLines[4]!).includes('\x1b[2m[아직 착지 전 · CEO틱 OP-ELAN-THINK-LAYER]\x1b[22m'), 'missing grey dim chip for CEO틱');
  check(colorizeLoopView(headLines[4]!).includes('\x1b[2m[아직 착지 전 · 감독 OP-ELAN-INSPECTOR]\x1b[22m'), 'missing grey dim chip for 감독');

  // Drive the real landed session entrypoint (`loopViewSession`) with the organ collector.
  const cardsRoot = join(REPO, 'graphs', 'loop-agents');
  const session = loopViewSession({
    target: 'steward-mail',
    cardsRoot,
    stateRoot: unionState,
    policy: loadLoopViewPolicy(join(REPO, 'graphs', 'policies', 'loop-view.yaml')),
    mail: null,
    now: () => NOW,
    organ: { collect: () => unionSnap },
  });
  session.refresh();
  const sessionFrame = session.frame(150, 30);
  check(sessionFrame[0] === headLines[0], `loopViewSession header[0] mismatch: ${sessionFrame[0]}`);
  check(sessionFrame[4] === headLines[4], 'loopViewSession member strip mismatch');
  check(sessionFrame.at(-1)!.startsWith(`기관 OP · 멤버 ${alive}/${total} · 캡틴 COS 마지막 틱 3분 전`), `unexpected organ status bar: ${sessionFrame.at(-1)}`);
  recorder?.event('op-elan-view.members-union', { unionStates, unionChips });

  // 2) E1 edge case: missing and unreadable ledgers draw NO false alive, while remaining members merge cleanly
  const corruptRepo = join(root, 'corrupt-repo');
  const corruptState = join(root, 'corrupt-state');
  seedOrganTree(corruptRepo);

  // COS intake is unreadable (a directory in place of intake.jsonl → EISDIR) and steward-mail state.json is corrupt JSON.
  mkdirSync(join(corruptState, 'cos', 'intake.jsonl'), { recursive: true });
  mkdirSync(join(corruptState, 'loop-agents', 'steward-mail'), { recursive: true });
  writeFileSync(join(corruptState, 'loop-agents', 'steward-mail', 'state.json'), '{not-valid-json');
  // run-doctor state is also missing; landing-audit.jsonl is unreadable (directory → EISDIR).
  mkdirSync(join(corruptState, 'elan', 'organs', 'op', 'landing-audit.jsonl'), { recursive: true });
  // Doctor & Org remain valid so their timeline rows still merge.
  writeJsonl(join(corruptState, 'stage-meter', 'observations.jsonl'), [
    { at: kstIso('12:04'), outcome: 'ongoing', cause: 'review_tick_health', metrics: { review_tick_health: 70, lands_per_hour: 11, greens_per_hour: 9 } },
    { at: kstIso('12:16'), outcome: 'ongoing', cause: 'review_tick_health', metrics: { review_tick_health: 74, lands_per_hour: 11, greens_per_hour: 9 } },
  ]);
  mkdirSync(join(corruptState, 'loop-agents', 'fed-auditor'), { recursive: true });
  writeFileSync(join(corruptState, 'loop-agents', 'fed-auditor', 'state.json'), JSON.stringify({ lastTickAt: kstIso('12:19') }));

  const corruptSnap: OrganViewSnapshot = collectOrganView({
    repo: corruptRepo,
    stateRoot: corruptState,
    now: NOW,
    decl: op,
    unread: null,
    timeZone: 'Asia/Seoul',
    git: () => null,
  });

  const corruptStates = corruptSnap.members.map(m => `${m.label}:${m.state}`);
  checkEqual(
    corruptStates,
    [...expectedResidents.map(m => `${m.label}:never`), ...extraFeeds.map(f => `${f.label}:${feedProof[f.id]!.state === 'unlanded' ? 'unlanded' : 'never'}`)],
    'corrupt/missing ledger member states',
  );
  checkEqual(corruptSnap.state, 'never', 'organ state must be never when captain ledger is unreadable');
  checkEqual(corruptSnap.members.map(m => m.ref), expectedRefs, 'corrupt live resident/feed union');
  const corruptChips = [...expectedResidents.map(m => `○ ${m.label} 틱 없음`), ...extraFeeds.map(f => feedProof[f.id]!.corrupt)];
  checkEqual(corruptSnap.members.map(memberChip), corruptChips, 'corrupt member chips');
  const corruptHead = organHeader(corruptSnap, 150);
  checkEqual(
    corruptHead,
    [
      `○ OP · COO · 멤버 0/${total - unlanded} 살아 있음 (+${unlanded} 착지 전) [○ 틱 없음]`,
      '  캡틴 COS · 공간 OP · 대화 = COS 접수 (crown 우편은 Director) · 정의 graphs/loop-agents/_organs/op/organ.yaml',
      '  KPI [✕ 착지/h 11 (목표 ≥20)] [✕ 초록/h 9 (목표 ≥10)] [? 2]',
      '  ✓ 지금 막힘 없음 (열린 처방 0)',
      `  멤버 ${corruptChips.join(' · ')}`,
    ],
    'corrupt organHeader lines',
  );

  const corruptFrame = historyFrame(
    captainFixture(),
    160,
    24,
    { entries: corruptSnap.entries, scroll: initialHistoryScroll, scale: null, letters: true },
    undefined,
    { head: w => organHeader(corruptSnap, w), bar: organBar(corruptSnap) },
  );
  const mergedLines = corruptFrame.lines.map(l => l.trimEnd());
  check(
    mergedLines.includes('  ◆ 12:16 Meter · ongoing · review_tick_health 74 · 착지 11/h 초록 9/h ×2 (12:04부터)'),
    'healthy members failed to merge when sibling ledgers were missing/unreadable',
  );
  recorder?.event('op-elan-view.members-corrupt', { corruptStates, mergedCount: corruptSnap.entries.length });

  return { unionStates, corruptStates, unionChips, mergedLines };
}

if (import.meta.main) {
  const scratch = mkdtempSync(join(tmpdir(), 'op-elan-view-members-proof-'));
  try {
    const result = await probeOpElanViewMembers(scratch);
    console.log(JSON.stringify({
      ok: true,
      unionStates: result.unionStates,
      corruptStates: result.corruptStates,
    }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
