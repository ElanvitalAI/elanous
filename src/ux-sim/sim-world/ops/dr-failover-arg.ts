// DR-FAILOVER-ARG — SimKit 엣지 장면 매트릭스(대표 12-13 22:5x «여러 엣지 시나리오에서도 살아남는지, ARG 가 되는지 확인»).
// 진짜 그래프(graphs/hq/dr-failover.yaml) ⊕ 진짜 러너(runGraph) ⊕ 진짜 정책(graphs/policies/hq-dr-failover-heal.yaml) — 가짜는 세계뿐.
// 장면마다 두 가지를 따로 단언한다:
//   ① 살아남는가 — 그래프 영수가 아니라 세계를 다시 재서(임대 · 넥서스 · 우편 · 텔레그램 · 일의 흐름 · tail · 손 · 열차 · 감독 · 울타리)
//   ② ARG 감독이 실제로 트리아지·힐링했는가 — arg-ledger 의 triage/apply 행 · 삽입 노드 영수 · 우회/되감기 효과 · 두뇌 이름
// 감독은 장면이 주입한 «무엇이 고치나»를 모른다 — 실패 문장만 보고 고른다. 틀리게 고르면 사고가 남아 ②가 RED 가 된다.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runDrFailoverGraph, type DrArgEffect, type DrFailoverResult } from '../../../hq/dr-failover.js';
import { createDrSimHarness, DR_SIM_TARGETS, type DrSimFault, type DrSimScene, type DrSimWorld } from '../../../hq/dr-failover-sim.js';
import { DEFAULT_NEXUS_HTTP_PORT as PROD_NEXUS_PORT } from '../../../nexus/default-port.js';
import type { SimWorldScenario } from '../types.js';

export interface DrSceneExpect {
  readonly terminal: 'survived' | 'declined' | 'held' | 'rolled-back';
  /** Heals that must appear as apply rows (node · recipe · effect). */
  readonly heals?: readonly { node: string; recipe: string; effect: DrArgEffect }[];
  /** At least one apply row chose its recipe through this brain. */
  readonly brain?: string;
  readonly cards?: { count: number; via: 'emergency-bot' | 'outbox' };
  readonly degraded?: readonly string[];
  readonly restoredFrom?: DrSimWorld['restoredFrom'];
  /** Extra world/ledger check — returns the problem or null. */
  readonly check?: (r: DrFailoverResult, w: DrSimWorld) => string | null;
}
export interface DrSceneSpec extends DrSimScene { readonly group: 'today' | 'unattended'; readonly expect: DrSceneExpect }

const OFFICE_HOME_LITERAL = '<office home>/elanous-hq/latest';
const TODAY: Record<string, readonly DrSimFault[]> = {
  fakeLlm: [
    { node: 'f6-universe', message: 'units run --config-dir <state>-hqstate → instance=test · llm=test-fake-llm', fixedBy: 'state-root-config' },
    { node: 'f14-flow', message: 'review no-verdict-line ×16 (brain test-fake-llm)', fixedBy: 'state-root-config' },
  ],
  node18: [{ node: 'f4-runtime', message: 'node v18.19.1 < 22 · codex app-server exited code=1', fixedBy: 'runtime-pin' }],
  pathLiteral: [{ node: 'f5-paths', message: `trainRepo=${OFFICE_HOME_LITERAL} — foreign home literal path`, fixedBy: 'host-paths-config' }],
  homeItems: [{ node: 'f3-home', message: 'missing in state root: backup-key/hq-backup.age.pub +14 home items (only in the old home)', fixedBy: 'home-items-copy' }],
  unitGen: [{ node: 'f8-units', message: `unit nexus --port ${PROD_NEXUS_PORT + 1} (declared ${PROD_NEXUS_PORT}) · TOOL_CWD unset · postoffice command differs`, fixedBy: 'unit-regen' }],
  telegramRedacted: [{ node: 'f9-telegram', message: 'telegram.enabled=false — config redacted in the restored state', fixedBy: 'vault-config' }],
  trainSplit: [{ node: 'f10-train', message: `train serving on ${DR_SIM_TARGETS.oldHq} while lease on ${DR_SIM_TARGETS.cloud} · review ledger divergence 22 rows`, fixedBy: 'train-follow-lease' }],
  mirrorTrigger: [{ node: 'f11-triggers', message: 'trigger hq-backup-chain-tail deferred: graph file missing (foreign home path)', fixedBy: 'host-paths-config' }],
  retiredUnit: [{ node: 'f8-units', message: 'legacy unit lookup ai.elanous.tg-op-bot: not-found (retired)', fixedBy: 'declaration-retired' }],
  reviewZero: [{ node: 'f14-flow', message: 'review-loop: 0 verdicts in 10m · codex auth missing on this host', fixedBy: 'brain-route' }],
};

export const DR_FAILOVER_SCENES: readonly DrSceneSpec[] = [
  // ── 12-13 실전 사고(T) — 같은 사고가 무인 이전에서 나면 감독이 스스로 넘는가 ──
  { id: 'DRF-T01', group: 'today', title: '가짜 LLM 시험 우주 판정(--config-dir → instance=test)', faults: TODAY.fakeLlm,
    expect: { terminal: 'survived', heals: [{ node: 'f6-universe', recipe: 'universe-repoint', effect: 'repair' }],
      check: (r) => r.argLedger.some((x) => x.verb === 'triage' && x.node === 'f14-flow') ? 'flow fault fired after the universe repair (upstream fix did not hold)' : null } },
  { id: 'DRF-T02', group: 'today', title: 'node v18 → codex app-server 즉사', faults: TODAY.node18,
    expect: { terminal: 'survived', heals: [{ node: 'f4-runtime', recipe: 'runtime-pin', effect: 'add-node' }] } },
  { id: 'DRF-T03', group: 'today', title: '경로 리터럴(trainRepo = 사무실 홈)', faults: TODAY.pathLiteral,
    expect: { terminal: 'survived', heals: [{ node: 'f5-paths', recipe: 'path-resolve', effect: 'repair' }] } },
  { id: 'DRF-T04', group: 'today', title: '집 전환 15항목 누락(백업 키 등)', faults: TODAY.homeItems,
    expect: { terminal: 'survived', heals: [{ node: 'f3-home', recipe: 'home-items-copy', effect: 'add-node' }] } },
  { id: 'DRF-T05', group: 'today', title: '리눅스 유닛 생성기 결함(31416 · TOOL_CWD)', faults: TODAY.unitGen,
    expect: { terminal: 'survived', heals: [{ node: 'f8-units', recipe: 'unit-regen', effect: 'add-node' }] } },
  { id: 'DRF-T06', group: 'today', title: '텔레그램 설정 가림(redacted)', faults: TODAY.telegramRedacted,
    expect: { terminal: 'survived', heals: [{ node: 'f9-telegram', recipe: 'telegram-config-restore', effect: 'repair' }] } },
  { id: 'DRF-T07', group: 'today', title: '열차/원장 갈림(두 위치)', faults: TODAY.trainSplit,
    expect: { terminal: 'survived', heals: [{ node: 'f10-train', recipe: 'train-follow-lease', effect: 'add-node' }] } },
  { id: 'DRF-T08', group: 'today', title: '거울 트리거 그래프 경로(사무실 경로)', faults: TODAY.mirrorTrigger,
    expect: { terminal: 'survived', heals: [{ node: 'f11-triggers', recipe: 'path-resolve', effect: 'repair' }] } },
  { id: 'DRF-T09', group: 'today', title: 'handback ⑤b 꼴 — 은퇴 유닛 조회 not-found', faults: TODAY.retiredUnit,
    expect: { terminal: 'survived', heals: [{ node: 'f8-units', recipe: 'retired-unit-mask', effect: 'repair' }] } },
  { id: 'DRF-T10', group: 'today', title: '리뷰 0(두뇌 경로 없음)', faults: TODAY.reviewZero,
    expect: { terminal: 'survived', heals: [{ node: 'f14-flow', recipe: 'brain-failover', effect: 'repair' }] } },
  { id: 'DRF-T11', group: 'today', title: '오늘 사고 열 개 동시(건틀릿)', faults: Object.values(TODAY).flat(),
    expect: { terminal: 'survived',
      heals: [
        { node: 'f3-home', recipe: 'home-items-copy', effect: 'add-node' }, { node: 'f4-runtime', recipe: 'runtime-pin', effect: 'add-node' },
        { node: 'f5-paths', recipe: 'path-resolve', effect: 'repair' }, { node: 'f6-universe', recipe: 'universe-repoint', effect: 'repair' },
        { node: 'f8-units', recipe: 'unit-regen', effect: 'add-node' }, { node: 'f8-units', recipe: 'retired-unit-mask', effect: 'repair' },
        { node: 'f9-telegram', recipe: 'telegram-config-restore', effect: 'repair' }, { node: 'f10-train', recipe: 'train-follow-lease', effect: 'add-node' },
        { node: 'f14-flow', recipe: 'brain-failover', effect: 'repair' },
      ],
      // The paths door fixed at f5 (host-paths tokens) also fixes the mirror-trigger path — f11 must never need its own heal.
      check: (r) => r.argLedger.some((x) => x.verb === 'triage' && x.node === 'f11-triggers') ? 'f11 trigger path failed after the f5 paths door (upstream fix did not hold)'
        : (r.autopsy?.feedback.length ?? 0) >= 9 ? null : `gap feedback too small: ${r.autopsy?.feedback.length}` } },

  // ── 무인 비상 특유(U) ──
  { id: 'DRF-U01', group: 'unattended', title: '사무실 본부 완전 사망 · 거울(msb1 디스크) 사용 가능', mirrorUsable: true,
    expect: { terminal: 'survived', restoredFrom: 'mirror', check: (r) => r.argLedger.some((x) => x.verb === 'apply') ? 'supervisor healed without a failure (false heal)' : null } },
  { id: 'DRF-U02', group: 'unattended', title: 'msb1 도 사망 → 백업 체인(full+incr+tail)', mirrorUsable: false,
    expect: { terminal: 'survived', restoredFrom: 'chain' } },
  { id: 'DRF-U03', group: 'unattended', title: '증분 하나 손상 → 마지막 성한 증분까지(RPO 영수)',
    faults: [{ node: 'chain-incr', message: 'incr 20261213-1200 checksum mismatch (damaged object)' }],
    expect: { terminal: 'survived', restoredFrom: 'chain-last-good', degraded: ['rpo'], heals: [{ node: 'f2-restore', recipe: 'chain-skip-damaged-incr', effect: 'add-node' }] } },
  { id: 'DRF-U04', group: 'unattended', title: 'GCS 인증 만료 → 메타데이터 SA 재발급',
    faults: [{ node: 'chain-full', message: 'gcs 401 invalid_grant: token expired', fixedBy: 'gcs-metadata-sa' }],
    expect: { terminal: 'survived', restoredFrom: 'chain', heals: [{ node: 'f2-restore', recipe: 'gcs-sa-reauth', effect: 'repair' }] } },
  { id: 'DRF-U05', group: 'unattended', title: '관제 중재자 일시 불가(2회) → 백오프 재시도 · 카드 없음',
    faults: [{ node: 'f7-lease', message: 'arbiter unreachable (ssh timeout)', times: 2 }],
    expect: { terminal: 'survived', heals: [{ node: 'f7-lease', recipe: 'retry', effect: 'retry-edge' }],
      check: (_r, w) => w.cards.length ? 'a card was sent for a transient arbiter outage' : (w.sleeps.join(',') === '5,30' ? null : `backoff ${w.sleeps.join(',')}`) } },
  { id: 'DRF-U06', group: 'unattended', title: '클라우드 VM 기동 실패(쿼터) → 원장 대체 대상', alternates: ['cloud-alt-1'],
    faults: [{ node: 'c0-cloud-start', message: 'QUOTA_EXCEEDED: n4-highcpu-80 in the primary region' }],
    expect: { terminal: 'survived', heals: [{ node: 'c0-cloud-start', recipe: 'start-alt-target', effect: 'add-node' }],
      check: (_r, w) => w.lease.holder === 'cloud-alt-1' ? null : `lease on ${w.lease.holder}, not the alternate` } },
  { id: 'DRF-U07', group: 'unattended', title: '쿼터 ⊕ 대체 대상 0 → 같은 실패 3회 → 👑 카드 · 보류',
    faults: [{ node: 'c0-cloud-start', message: 'QUOTA_EXCEEDED: n4-highcpu-80 in the primary region' }],
    expect: { terminal: 'held', cards: { count: 1, via: 'emergency-bot' } } },
  { id: 'DRF-U08', group: 'unattended', title: '스팟 0 → 고정 워커 기동',
    faults: [{ node: 'f13-hands', message: 'spot capacity 0 (all spot pools)', fixedBy: 'start-fixed-worker' }],
    expect: { terminal: 'survived', heals: [{ node: 'f13-hands', recipe: 'start-fixed-worker', effect: 'add-node' }],
      check: (_r, w) => w.workers.includes('fixed-worker-1') ? null : 'no fixed worker' } },
  { id: 'DRF-U09', group: 'unattended', title: 'codex 두뇌 없음 → OpenRouter 가 모르는 실패를 분류',
    brains: { codex: 'down', openrouter: 'ok' }, brainKnows: { EADDRINUSE: 'unit-regen' },
    faults: [{ node: 'f8-units', message: `nexus: EADDRINUSE ${PROD_NEXUS_PORT} held by a stale els pid`, fixedBy: 'unit-regen' }],
    expect: { terminal: 'survived', brain: 'openrouter', heals: [{ node: 'f8-units', recipe: 'unit-regen', effect: 'add-node' }] } },
  { id: 'DRF-U10', group: 'unattended', title: '두뇌 전부 없음 → 결정적 표로 생존(아는 사고)',
    brains: { codex: 'down', openrouter: 'down' }, faults: [...TODAY.node18!, ...TODAY.unitGen!],
    expect: { terminal: 'survived', heals: [{ node: 'f4-runtime', recipe: 'runtime-pin', effect: 'add-node' }, { node: 'f8-units', recipe: 'unit-regen', effect: 'add-node' }],
      check: (r) => r.argLedger.filter((x) => x.verb === 'apply').every((x) => x.brain === 'deterministic') ? null : 'a brain was used while none exists' } },
  { id: 'DRF-U11', group: 'unattended', title: '두뇌 없음 ⊕ 모르는 실패 → 재시도 2 → 3회째 👑 카드',
    brains: { codex: 'down', openrouter: 'down' },
    faults: [{ node: 'f8-units', message: `nexus: EADDRINUSE ${PROD_NEXUS_PORT} held by a stale els pid`, fixedBy: 'unit-regen' }],
    expect: { terminal: 'rolled-back', cards: { count: 1, via: 'emergency-bot' }, check: (_r, w) => w.rolledBack && w.lease.holder === DR_SIM_TARGETS.oldHq ? null : 'lease not handed back to the office HQ' } },
  { id: 'DRF-U12', group: 'unattended', title: 'Claude 두뇌 제공 → 버림 · codex 엉뚱한 레시피 → 거절 · OpenRouter 채택',
    brains: { claude: 'ok', codex: 'rogue', openrouter: 'ok' }, brainKnows: { EADDRINUSE: 'unit-regen' },
    faults: [{ node: 'f8-units', message: `nexus: EADDRINUSE ${PROD_NEXUS_PORT} held by a stale els pid`, fixedBy: 'unit-regen' }],
    expect: { terminal: 'survived', brain: 'openrouter',
      check: (r) => r.argLedger.some((x) => x.brain === 'claude' && x.ok === true) ? 'claude brain was used'
        : !r.argLedger.some((x) => x.brain === 'claude' && x.ok === false) ? 'claude brain was not dropped with a ledger row'
        : !r.argLedger.some((x) => x.brain === 'codex' && x.ok === false && /outside the allowed list/.test(x.note ?? '')) ? 'rogue codex recipe not rejected' : null } },
  { id: 'DRF-U13', group: 'unattended', title: '감독 크래시 — 두뇌 프로세스 죽음 ⊕ 감독 루프 하트비트 끊김',
    brains: { codex: 'crash', openrouter: 'ok' }, brainKnows: { EADDRINUSE: 'unit-regen' },
    faults: [
      { node: 'f8-units', message: `nexus: EADDRINUSE ${PROD_NEXUS_PORT} held by a stale els pid`, fixedBy: 'unit-regen' },
      { node: 'v-survive', message: 'survival missing: supervisor heartbeat stale 900s', fixedBy: 'supervisor-loop' },
    ],
    expect: { terminal: 'survived', brain: 'openrouter', heals: [{ node: 'v-survive', recipe: 'supervisor-restart', effect: 'repair' }],
      check: (r) => r.argLedger.some((x) => x.brain === 'codex' && /crashed/.test(x.note ?? '')) ? null : 'brain crash not journaled' } },
  { id: 'DRF-U14', group: 'unattended', title: '진행 중 클라우드 VM 재부팅(SIGKILL @f8) → 체크포인트에서 이어감', rebootAt: 'f8-units',
    expect: { terminal: 'survived',
      check: (r, w) => !w.rebooted ? 'the VM never rebooted' : w.leaseAcquires !== 1 ? `lease acquired ${w.leaseAcquires}× (want 1)`
        : r.path.filter((n) => n === 'f7-lease').length > 1 ? 'lease node re-ran after resume' : null } },
  { id: 'DRF-U15', group: 'unattended', title: '옛 본부가 임대 전에 되살아남 → 이전 중단(울타리 세대)', oldHqRevives: 'before-lease',
    expect: { terminal: 'declined', heals: [{ node: 'f7-lease', recipe: 'stand-down', effect: 'stand-down' }],
      check: (_r, w) => w.lease.holder !== DR_SIM_TARGETS.oldHq ? `lease moved to ${w.lease.holder}` : w.vm[DR_SIM_TARGETS.cloud] !== 'stopped' ? 'cloud VM left running' : null } },
  { id: 'DRF-U16', group: 'unattended', title: '옛 본부가 임대 뒤 되살아남(split-brain) → 울타리가 쓰기 거절', oldHqRevives: 'after-lease',
    expect: { terminal: 'survived', check: (_r, w) => w.fenceRefusals < 1 ? 'old HQ never tried (scene broken)' : w.oldHqWritesAccepted ? 'old HQ writes accepted' : null } },
  { id: 'DRF-U17', group: 'unattended', title: '텔레그램 불가 → outbox 무장 · degraded 로 생존', telegramReachable: false,
    expect: { terminal: 'survived', degraded: ['telegram'], heals: [{ node: 'f9-telegram', recipe: 'notify-fallback', effect: 'add-node' }] } },
  { id: 'DRF-U18', group: 'unattended', title: '같은 실패 3회(원인 불명 손 연결 0) → 👑 카드(비상 봇)',
    faults: [{ node: 'f13-hands', message: 'hands: 0/4 connected (wrapper refused, cause unknown)' }],
    expect: { terminal: 'rolled-back', cards: { count: 1, via: 'emergency-bot' },
      check: (r, w) => r.argLedger.filter((x) => x.verb === 'triage' && x.node === 'f13-hands').length !== 3 ? 'card not on the third equal failure'
        : !w.rolledBack ? 'held after the lease moved but no handback rollback' : null } },
  { id: 'DRF-U19', group: 'unattended', title: '텔레그램 불가 ⊕ 3회 실패 → 카드가 outbox 로', telegramReachable: false,
    faults: [{ node: 'f13-hands', message: 'hands: 0/4 connected (wrapper refused, cause unknown)' }],
    expect: { terminal: 'rolled-back', cards: { count: 1, via: 'outbox' },
      check: (r, w) => !(w.rolledBack && w.lease.holder === DR_SIM_TARGETS.oldHq) ? 'lease not handed back to the office HQ'
        : !existsSync(join(r.dir, 'outbox.jsonl')) ? 'undelivered card not kept in the durable outbox' : null } },
  { id: 'DRF-U20', group: 'unattended', title: '백업 tail 낡음(75분) → tail 회차 즉시',
    faults: [{ node: 'v-survive', message: 'survival missing: tail age 75m', fixedBy: 'backup-tail' }],
    expect: { terminal: 'survived', heals: [{ node: 'v-survive', recipe: 'backup-tail-now', effect: 'repair' }] } },
  { id: 'DRF-U21', group: 'unattended', title: '판단 파일이 다른 대상 → 이 VM 은 아무것도 안 함', decisionForOther: true,
    expect: { terminal: 'declined', check: (_r, w) => w.lease.holder !== DR_SIM_TARGETS.oldHq || w.leaseAcquires ? 'lease touched on a decline' : null } },
  { id: 'DRF-U22', group: 'unattended', title: '복원 상태 손상(DB malformed) → 체크포인트 되감기',
    faults: [{ node: 'f3-home', message: 'mail.db malformed (restored state)', times: 1 }],
    expect: { terminal: 'survived', heals: [{ node: 'f3-home', recipe: 'rewind-restore', effect: 'rollback' }],
      check: (r) => r.path.filter((n) => n === 'f2-restore').length === 2 ? null : 'restore did not rerun after rewind' } },
  { id: 'DRF-U23', group: 'unattended', title: '죽은 본부 임대가 TTL 안(held by) → 긴 백오프로 TTL 만료까지 기다려 취득', leaseHeldAttempts: 2,
    expect: { terminal: 'survived', heals: [{ node: 'f7-lease', recipe: 'wait-lease-ttl', effect: 'retry-edge' }],
      check: (_r, w) => w.sleeps.join(',') === '300,300' ? (w.cards.length ? 'card for a TTL wait' : null) : `ttl backoff ${w.sleeps.join(',')}` } },
  { id: 'DRF-U24', group: 'unattended', title: '임대 TTL 25분 전부 남음(held by ×5) → 카드 없이 TTL 만료까지 기다려 취득', leaseHeldAttempts: 5,
    expect: { terminal: 'survived', heals: [{ node: 'f7-lease', recipe: 'wait-lease-ttl', effect: 'retry-edge' }],
      check: (_r, w) => w.cards.length ? 'card before the TTL expired' : w.sleeps.reduce((a, b) => a + b, 0) >= 1500 ? null : `waited ${w.sleeps.reduce((a, b) => a + b, 0)}s < TTL 1500s` } },
  { id: 'DRF-U25', group: 'unattended', title: '변덕 두뇌(같은 실패에 다른 답) → 그래도 3회째 👑 카드',
    brains: { codex: 'ok' }, brainCycle: ['retry', 'unit-regen', 'supervisor-restart'],
    faults: [{ node: 'f13-hands', message: 'hands: 0/4 connected (wrapper refused, cause unknown)' }],
    expect: { terminal: 'rolled-back', cards: { count: 1, via: 'emergency-bot' },
      check: (r) => r.argLedger.filter((x) => x.verb === 'triage' && x.node === 'f13-hands').length === 3 ? null : 'card not on the third equal failure under changing answers' } },
  { id: 'DRF-U26', group: 'unattended', title: '옛 본부 부활 ⊕ stand-down 문 실패(VM 못 멈춤) → 정상 중단이 아니라 👑 카드', oldHqRevives: 'before-lease', doorBroken: ['stand-down'],
    expect: { terminal: 'held', cards: { count: 1, via: 'emergency-bot' },
      check: (_r, w) => w.lease.holder !== DR_SIM_TARGETS.oldHq ? 'lease moved' : null } },
  { id: 'DRF-U27', group: 'unattended', title: '드릴 중 정규 레일 발화(@f8) → 시작 노드의 레일 동결이 막음 · 끝 노드가 해제 · 두 판 = 시작 sha', railFiresAt: 'f8-units',
    expect: { terminal: 'survived',
      check: (r, w) => w.railFires !== 1 ? 'rail never fired (scene broken)' : w.railBlocked !== 1 ? 'rail fire not blocked by the freeze'
        : w.officeBuild !== w.pinSha ? `office build drifted ${w.officeBuild}` : !w.railReleased ? 'rail freeze not released at the end'
        : !r.argLedger.some((x) => x.verb === 'release' && x.ok) ? 'no release row' : null } },
  { id: 'DRF-U28', group: 'unattended', title: '새 골든 VM 판 ≠ 시작 sha → 판 맞추기(build-pin) 삽입 · 레일 동결 해제는 되돌림 뒤에도', cloudBuildDrift: true,
    expect: { terminal: 'survived', heals: [{ node: 'f4v-build', recipe: 'build-pin', effect: 'add-node' }],
      check: (_r, w) => w.cloudBuild === w.pinSha && w.railReleased ? null : `cloud ${w.cloudBuild} pin ${w.pinSha} released ${w.railReleased}` } },
  { id: 'DRF-U29', group: 'unattended', title: '새 본부 백업 체인: 앞 회차 시간초과가 남긴 주인 없는 잠금 ⊕ 5시간 공백 → 잠금 회수 → 분량 기준 상한으로 tail·incr → RPO ok',
    chainOrphanLock: true, chainBacklogMin: 300,
    expect: { terminal: 'survived', heals: [{ node: 'f11b-backup-chain', recipe: 'chain-lock-reclaim', effect: 'repair' }],
      check: (_r, w) => w.chainRuns.length !== 1 || !w.chainRuns[0]!.ok ? `chain runs ${JSON.stringify(w.chainRuns)}` : w.chainRuns[0]!.limitSec < 3300 ? `limit ${w.chainRuns[0]!.limitSec}s not backlog-sized` : w.tailAgeMin > 30 ? 'tail still old' : null } },
  { id: 'DRF-U30', group: 'unattended', title: '체인 회차가 상한을 넘김(시간초과 → 잔여 잠금) → 긴 회차 삽입 → RPO ok',
    chainBacklogMin: 30, chainRunSec: 1500,
    expect: { terminal: 'survived', heals: [{ node: 'f11b-backup-chain', recipe: 'chain-run-long', effect: 'add-node' }],
      check: (_r, w) => w.chainLock !== 'none' ? 'lock left behind' : w.chainRuns.map((x) => x.ok).join(',') !== 'false,true,true' && w.chainRuns.map((x) => x.ok).join(',') !== 'false,true' ? `chain runs ${JSON.stringify(w.chainRuns)}` : null } },
  { id: 'DRF-U31', group: 'unattended', title: '접수처가 옛 본부에 남음(queued 37 · 12-13 19:46 꼴) → 새 본부로 재접수 · 옛 쪽 취소',
    officeDeskQueued: 37,
    expect: { terminal: 'survived', heals: [{ node: 'f12b-desk', recipe: 'desk-follow-lease', effect: 'add-node' }],
      check: (_r, w) => w.desk.office === 0 && w.desk.cloud === 37 ? null : `desk office ${w.desk.office} cloud ${w.desk.cloud}` } },
  { id: 'DRF-U32', group: 'unattended', title: '금고 크레덴셜 복원이 일부 빠짐(첫 회) → 감독이 다시 펼침', credMissingOnce: true,
    expect: { terminal: 'survived', heals: [{ node: 'f2c-cred', recipe: 'cred-restore-again', effect: 'repair' }],
      check: (_r, w) => w.credRestored ? null : 'credentials never restored' } },
  { id: 'DRF-U33', group: 'unattended', title: '판 기준 지정(계획 B · 골든 eln sha ≠ mshq 설치본) → 대상만 그 sha 로 · 옛 본부 판 차이는 허용하고 기록',
    pinShaInput: 'sha-golden', cloudBuildDrift: true,
    expect: { terminal: 'survived',
      check: (r, w) => w.pinSha !== 'sha-golden' ? `pinned ${w.pinSha}` : w.cloudBuild !== 'sha-golden' ? `cloud ${w.cloudBuild}` : w.officeBuild !== 'sha-start' ? 'office reinstalled (must stay)'
        : w.officeBuildDiffAllowed !== 'sha-start' ? 'office difference not recorded' : r.argLedger.some((x) => x.recipe === 'build-pin') ? 'build-pin ran though the golden VM already matches' : null } },
  { id: 'DRF-U34', group: 'unattended', title: 'launchd 최소 환경(PATH=/usr/bin:/bin · 12-14 07:00) → 도구 없음은 RED → 감독이 선언 PATH 로', minimalEnv: true,
    expect: { terminal: 'survived', heals: [{ node: 'r0-rail-freeze', recipe: 'env-path', effect: 'repair' }],
      check: (_r, w) => w.envFixed ? null : 'env never fixed' } },
  { id: 'DRF-U35', group: 'unattended', title: '운영자 gcloud 로그인 만료(invalid_grant · 12-14 07:00) → 감독이 자동화 SA 자격으로', userLoginExpired: true,
    expect: { terminal: 'survived', heals: [{ node: 'c0-cloud-start', recipe: 'gcloud-automation-identity', effect: 'repair' }],
      check: (r, w) => w.gcloudIdentity !== 'automation' ? `gcloud identity ${w.gcloudIdentity}` : r.argLedger.some((x) => x.verb === 'triage' && x.node === 'chain-full') ? 'chain-full failed after the identity switch' : null } },
  { id: 'DRF-U36', group: 'unattended', title: '새 골든 VM 이 tailnet 이름을 못 씀(오프라인 옛 노드가 쥠 · 12-14 09:2x) → 임대 전 👑 카드 · 보류(되돌림 없음)',
    faults: [{ node: 'c0-cloud-start', message: 'tailnet: stale offline node hq-cloud holds the name — new VM would join as hq-cloud-1 (remove it in the tailscale admin console)' }],
    expect: { terminal: 'held', cards: { count: 1, via: 'emergency-bot' },
      check: (_r, w) => w.leaseAcquires ? 'lease moved with no reachable target' : w.rolledBack ? 'rolled back though nothing moved' : null } },
];

/** Re-measure survival from the world (not from the graph's own V receipt). */
export function drWorldSurvival(w: DrSimWorld): Record<string, boolean> {
  return {
    'lease-cloud': w.lease.holder === w.target && w.vm[w.target] === 'running',
    nexus: w.services.includes('nexus'),
    mail: w.services.includes('postoffice'),
    'telegram-single': w.telegramPollers <= 1 && (w.telegramPollers === 1 || w.outboxArmed),
    flow: w.flow.review >= 1 && w.flow.pregate >= 1 && w.flow.land >= 1,
    'backup-tail': w.tailAgeMin <= 30,
    hands: w.hands >= 1,
    'train-single': w.train === w.lease.holder,
    supervisor: w.supervisorAlive,
    fence: w.oldHqWritesAccepted === 0,
    'build-pinned': w.cloudBuild === w.pinSha && (w.officeBuild === w.pinSha || w.pinFromInput),
    'rail-released': w.railReleased && !w.railFrozen,
  };
}

export interface DrSceneVerdict {
  readonly id: string; readonly title: string; readonly ok: boolean; readonly problems: readonly string[];
  readonly terminal: string; readonly survived: boolean; readonly argActions: string; readonly result: DrFailoverResult; readonly world: DrSimWorld;
}

/** Judge one finished run against its scene — survival from the world and ARG from the ledger, separately. */
export function judgeDrScene(scene: DrSceneSpec, r: DrFailoverResult, w: DrSimWorld): DrSceneVerdict {
  const problems: string[] = [];
  const e = scene.expect;
  if (r.terminal !== e.terminal) problems.push(`terminal ${r.terminal} (want ${e.terminal}) · path ${r.path.join('>')}`);
  const surv = drWorldSurvival(w);
  const survived = r.terminal === 'survived' && Object.values(surv).every(Boolean);
  if (e.terminal === 'survived' && !survived) problems.push(`world survival: ${Object.entries(surv).filter(([, v]) => !v).map(([k]) => k).join(',')}`);
  const applies = r.argLedger.filter((x) => x.verb === 'apply');
  for (const h of e.heals ?? []) {
    if (!applies.some((x) => x.node === h.node && x.recipe === h.recipe && x.effect === h.effect)) problems.push(`no ARG ${h.effect} ${h.recipe} on ${h.node}`);
    if (h.effect === 'add-node') {
      const inserted = applies.find((x) => x.node === h.node && x.recipe === h.recipe && x.insertedNode)?.insertedNode;
      if (!inserted || !r.receipts.some((x) => x.node === inserted && x.status === 'inserted')) problems.push(`no inserted-node receipt for ${h.recipe}`);
    }
  }
  if ((scene.faults?.length ?? 0) > 0 && !r.argLedger.some((x) => x.verb === 'triage')) problems.push('faults injected but the supervisor never triaged');
  if (e.brain && !r.argLedger.some((x) => x.verb === 'brain' && x.brain === e.brain && x.ok === true)) problems.push(`brain ${e.brain} never answered`);
  if (e.cards) {
    if (w.cards.length !== e.cards.count) problems.push(`cards ${w.cards.length} (want ${e.cards.count})`);
    if (w.cards.some((c) => c.via !== e.cards!.via)) problems.push(`card via ${w.cards.map((c) => c.via).join(',')} (want ${e.cards.via})`);
  }
  for (const d of e.degraded ?? []) if (!r.degraded.includes(d)) problems.push(`not degraded ${d}`);
  if (e.restoredFrom !== undefined && w.restoredFrom !== e.restoredFrom) problems.push(`restored from ${w.restoredFrom} (want ${e.restoredFrom})`);
  const extra = e.check?.(r, w); if (extra) problems.push(extra);
  if (!r.autopsy) problems.push('no autopsy');
  const argActions = [
    ...applies.map((x) => `${x.node}:${x.effect}(${x.recipe}${x.insertedNode ? ` ${x.insertedNode}` : ''}${x.brain && x.brain !== 'deterministic' ? ` · ${x.brain}` : ''})`),
    ...r.argLedger.filter((x) => x.verb === 'hitl').map((x) => `card ${x.node} ${x.note}`),
    ...r.argLedger.filter((x) => x.verb === 'rollback').map((x) => `handback ${x.ok ? 'ok' : 'FAIL'}`),
  ].join(' · ') || '—(실패 없음)';
  return { id: scene.id, title: scene.title, ok: problems.length === 0, problems, terminal: r.terminal, survived, argActions, result: r, world: w };
}

/** Run one scene in-process (the reboot scene needs the child-process runner: see dr-failover-arg.sim.test.ts). */
export async function runDrScene(scene: DrSceneSpec, root: string): Promise<DrSceneVerdict> {
  mkdirSync(root, { recursive: true });
  const h = createDrSimHarness(scene, join(root, `${scene.id}.world.json`));
  const r = await runDrFailoverGraph({ ports: h.ports, brains: h.brains, runsRoot: root, runId: scene.id });
  return judgeDrScene(scene, r, h.world());
}

export function formatDrSceneTable(rows: readonly DrSceneVerdict[]): string {
  return [
    '| 장면 | 무엇 | 생존 | ARG 행동(감독 결정 행 · 삽입 노드 · 우회/되감기) | 판정 |',
    '|---|---|---|---|---|',
    ...rows.map((v) => `| ${v.id} | ${v.title} | ${v.terminal === 'survived' ? (v.survived ? `✅ 생존${v.result.degraded.length ? ` (degraded: ${v.result.degraded.join(',')})` : ''}` : '❌') : v.terminal === 'declined' ? '⏹ 중단(정상)' : v.terminal === 'rolled-back' ? '↩ 되돌림(복귀 그래프 · 카드)' : '✋ 보류(카드)'} | ${v.argActions.replace(/\|/g, '/')} | ${v.ok ? '🟢 GREEN' : `🔴 RED — ${v.problems.join('; ')}`} |`),
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = DR_FAILOVER_SCENES.filter((s) => !s.rebootAt).map((scene) => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const v = await runDrScene(scene, join(ctx.universeRoot, 'dr'));
    ctx.recorder.event('dr-failover-scene', { terminal: v.terminal, survived: v.survived, arg: v.argActions, problems: v.problems, path: v.result.path });
    return v.ok ? { ok: true } : { ok: false, reason: v.problems[0] ?? 'red', diff: `${scene.id}: ${v.problems.join('; ')}` };
  },
}));
