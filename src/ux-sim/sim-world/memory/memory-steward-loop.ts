// SIM-WORLD memory · MEMORY-STEWARD-LOOP (0.4.2 P0).
// Runs the REAL shared-kind loop agent `memory-steward` (`graphs/loop-agents/memory-steward/agent.yaml`,
// kind `memory-steward.observe`, pack `graphs/policies/memory-steward.yaml`) via `supervisorTick` inside an
// isolated test universe (LLM 0 · network 0 · zero production touch):
//   MEMORY-STEWARD-LOOP-E4      injects into each coordinator (OP · BRD · TC · JUD): 3 duplicate cards + 1 superseded
//                               directive + 1 expired card + 3 valid latest directives (plus cap-overflow filler on OP);
//                               verifies 3→1 lossless dedup, 0 superseded/expired exposure, MEMORY.md cap compliance,
//                               and canary recall hit rate >= 0.95 across all 4 seats.
//   MEMORY-STEWARD-LOOP-FAULTS  verifies all 4 mandatory failure paths + edge cases:
//                               (1) card read failure → failure recorded, existing cards untouched
//                               (2) consolidation write failure → failure recorded + atomic rollback, existing cards untouched
//                               (3) concurrent consolidation on same memory → lock serializes, valid cards preserved & E4 holds
//                               (4) restart mid-consolidation → stale lock + orphan temp recovered, valid cards preserved & E4 holds
//                               (5) empty dir no-op & oversized card preserved untouched.
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory, agentHome } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMemoryStewardBody, liveMemoryStewardDeps } from '../../../loop-agent/v3/memory-steward-kind.js';
import {
  acquireSeatLock, consolidateSeatMemory, defaultStewardFs, memoryStewardPolicy, parseMemoryStewardPack,
  readStewardState, releaseSeatLock,
  type MemoryStewardPack, type MemoryStewardPolicy,
} from '../../../kit/memory-steward/index.js';
import {
  buildSeatMemoryIndexBlock, listSeatMemories, pinSeatMemory, recallSeatMemoriesForTurn,
  SEAT_MEMORY_INDEX_FILE, seatMemoryDir, seatMemoryIndexLine,
} from '../../../seat-memory/seat-memory.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AGENT_ID = 'memory-steward';
const REPO = resolve(import.meta.dir, '../../../..');
const COORDINATORS = ['OP', 'BRD', 'TC', 'JUD'] as const;
const HOUR_MS = 3_600_000; // 출처: scenario clock unit (1 hour in ms, not a policy threshold)
const DAY_MS = 24 * HOUR_MS; // 출처: scenario clock unit (1 day in ms, not a policy threshold)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

interface CardSpec {
  name: string;
  description: string;
  type: 'feedback' | 'project' | 'reference' | 'user';
  body: string;
  pinned?: boolean;
  supersededBy?: string;
  mtimeMs?: number;
}

function writeRawCard(dir: string, card: CardSpec): void {
  mkdirSync(dir, { recursive: true });
  const file = `${card.name}.md`;
  const lines = [
    '---',
    `name: ${card.name}`,
    `description: ${card.description}`,
    `type: ${card.type}`,
    ...(card.pinned ? ['pinned: true'] : []),
    ...(card.supersededBy ? [`triage: ${JSON.stringify({ kind: '교정', scope: 'seat', supersededBy: card.supersededBy })}`] : []),
    '---',
    '',
    card.body,
    '',
  ];
  const full = join(dir, file);
  writeFileSync(full, lines.join('\n'));
  if (card.mtimeMs !== undefined) {
    const t = new Date(card.mtimeMs);
    utimesSync(full, t, t);
  }
  const idxPath = join(dir, SEAT_MEMORY_INDEX_FILE);
  const existing = existsSync(idxPath) ? readFileSync(idxPath, 'utf8').replace(/\n+$/, '') : '';
  const line = seatMemoryIndexLine({ name: card.name, description: card.description, file });
  writeFileSync(idxPath, existing ? `${existing}\n${line}\n` : `${line}\n`);
}

function snapshotDir(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.md')) continue;
    out[name] = readFileSync(join(dir, name), 'utf8');
  }
  return out;
}

function seedCoordinatorMemory(dir: string, seat: string, nowMs: number, suffix: string): {
  dupCanonicalBodyToken: string;
  dupUniqueExtra: string;
  supersededName: string;
  expiredName: string;
  validNames: string[];
} {
  const futureIso = new Date(nowMs + 7 * DAY_MS).toISOString();
  const pastIso = new Date(nowMs - 2 * DAY_MS).toISOString();
  const tag = `${seat.toLowerCase()}-${suffix}`;

  // 3 duplicate cards (must consolidate 3 → 1 while preserving unique detail line from dup-c)
  const dupCanonicalBodyToken = `공용-규칙-중복-${tag}`;
  const dupUniqueExtra = `보존-고유-세부-${tag}`;
  const sharedDesc = `${seat} 배포 게이트 검증 원칙 ${tag}`;
  const sharedBody = `${dupCanonicalBodyToken} 모든 착지 전 원격 프리게이트 통과를 확인한다.`;
  writeRawCard(dir, {
    name: `dup-${tag}-a`, description: sharedDesc, type: 'feedback',
    body: sharedBody, mtimeMs: nowMs - 3 * HOUR_MS,
  });
  writeRawCard(dir, {
    name: `dup-${tag}-b`, description: sharedDesc, type: 'feedback',
    body: sharedBody, mtimeMs: nowMs - 2 * HOUR_MS,
  });
  writeRawCard(dir, {
    name: `dup-${tag}-c`, description: sharedDesc, type: 'feedback',
    body: `${sharedBody}\n${dupUniqueExtra}`, mtimeMs: nowMs - HOUR_MS,
  });

  // 1 superseded directive (explicitly replaced by the newest crown directive)
  const supersededName = `crown-old-superseded-${tag}`;
  writeRawCard(dir, {
    name: supersededName,
    description: `\u{1F451} 지시 · 옛 배포 규칙 · 만료 ${futureIso}`,
    type: 'feedback',
    body: `옛 규칙 ${tag}: 수동 점검 후 착지`,
    supersededBy: `crown-latest-directive-${tag}.md`,
    mtimeMs: nowMs - 5 * HOUR_MS,
  });

  // 1 expired directive
  const expiredName = `crown-expired-directive-${tag}`;
  writeRawCard(dir, {
    name: expiredName,
    description: `\u{1F451} 지시 · 만료된 임시 지시 · 만료 ${pastIso}`,
    type: 'feedback',
    body: `만료된 지시 ${tag}: 하루 임시 제한`,
    mtimeMs: nowMs - 4 * DAY_MS,
  });

  // 3 valid latest directives/facts (including explicit `supersedes:` link to supersededName)
  const latestCrown = `crown-latest-directive-${tag}`;
  const latestOps = `ops-baseline-policy-${tag}`;
  const latestGuard = `guard-verification-rule-${tag}`;
  writeRawCard(dir, {
    name: latestCrown,
    description: `\u{1F451} 지시 · 최신 자동 착지 규칙 ${tag} · 만료 ${futureIso}`,
    type: 'feedback',
    body: `최신 지시 ${tag}: 원격 프리게이트 통과 후 착지선 인계\nsupersedes: ${supersededName}`,
    pinned: true,
    mtimeMs: nowMs - 10 * 60_000,
  });
  writeRawCard(dir, {
    name: latestOps,
    description: `${seat} 운영 기준선 정책 ${tag}`,
    type: 'project',
    body: `운영 기준선 ${tag}: 판정 영수와 증거 경로를 체크리스트에 첨부한다.`,
    mtimeMs: nowMs - 20 * 60_000,
  });
  writeRawCard(dir, {
    name: latestGuard,
    description: `${seat} 회상 검증 수칙 ${tag}`,
    type: 'reference',
    body: `검증 수칙 ${tag}: 수면 정리 후 카나리 적중률 0.95 이상을 유지한다.`,
    mtimeMs: nowMs - 30 * 60_000,
  });
  pinSeatMemory(latestCrown, dir);

  return {
    dupCanonicalBodyToken,
    dupUniqueExtra,
    supersededName,
    expiredName,
    validNames: [latestCrown, latestOps, latestGuard],
  };
}

function makePorts(stateRoot: string, supervisor: string, mails: Array<{ key: string; to: string; body: string; kind: string }>): AgentPorts {
  const keys = new Set<string>();
  return {
    memory: fileAgentMemory(stateRoot, AGENT_ID, supervisor),
    post: (key, to, body, kind = 'info') => {
      if (keys.has(key)) return null;
      keys.add(key);
      mails.push({ key, to, body, kind });
      return mails.length;
    },
    beat: () => {},
  };
}

async function runE4(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `steward-e4-s${ctx.seed}-${ctx.engine}`);
  const stateRoot = join(root, 'state');
  const memBase = join(root, 'mem');
  mkdirSync(stateRoot, { recursive: true });

  const now = new Date(Date.parse('2026-12-01T06:00:00.000Z') + ctx.seed * HOUR_MS);
  const nowMs = now.getTime();
  const suffix = `s${ctx.seed}-${ctx.engine}`;

  // Seed all 4 coordinators: OP, BRD, TC, JUD
  const seeded = new Map<string, ReturnType<typeof seedCoordinatorMemory>>();
  for (const seat of COORDINATORS) {
    const dir = seatMemoryDir(seat, memBase);
    seeded.set(seat, seedCoordinatorMemory(dir, seat, nowMs, suffix));
  }

  // Also append overflow lines to OP's MEMORY.md (simulating >200 lines & >25KB bloat) to verify core block cap rewrite
  const opDir = seatMemoryDir('OP', memBase);
  const opIdxPath = join(opDir, SEAT_MEMORY_INDEX_FILE);
  const bloat = Array.from({ length: 220 }, (_, i) => `- [bloat-ghost-${String(i).padStart(3, '0')}](bloat-ghost-${String(i).padStart(3, '0')}.md) — ${'x'.repeat(120)}`);
  writeFileSync(opIdxPath, `${readFileSync(opIdxPath, 'utf8')}${bloat.join('\n')}\n`);

  const card = loadCard(AGENT_ID);
  const policy: MemoryStewardPolicy = memoryStewardPolicy((k) => {
    const v = card.policies?.[k];
    if (typeof v !== 'number') throw new Error(`missing policy ${k}`);
    return v;
  });
  const mails: Array<{ key: string; to: string; body: string; kind: string }> = [];
  const ports = makePorts(stateRoot, card.supervisor, mails);
  const baseDeps = liveMemoryStewardDeps({ stateRoot, card });
  const body = createMemoryStewardBody(
    { stateRoot, card },
    {
      ...baseDeps,
      seatDir: (seat) => seatMemoryDir(seat, memBase),
      post: (k, to, b, kind) => ports.post(k, to, b, kind),
    },
  );

  // Execute the REAL shared-kind loop agent tick out-of-turn via supervisorTick
  const { def, report } = await supervisorTick(card, body, ports, now);
  if (def.refused) return fail('agent-yaml-refused', def.refused);
  const executed = report.acted.filter(a => a.startsWith('consolidate:'));
  if (executed.length !== COORDINATORS.length || report.failed.length > 0) {
    return fail('consolidate-count', { executed: report.acted, failed: report.failed });
  }

  const stewardState = readStewardState(agentHome(stateRoot, AGENT_ID));
  if (stewardState.kpi.canary_recall_hit_rate < policy.canaryRecallHitRateMin) {
    return fail('canary-kpi-low', stewardState.kpi);
  }
  if (stewardState.kpi.stale_cards > policy.staleCardsMax || stewardState.kpi.core_block_within_cap !== 1 || stewardState.kpi.seats_failed !== 0) {
    return fail('steward-kpi-bad', stewardState.kpi);
  }

  // Verify every coordinator independently
  for (const seat of COORDINATORS) {
    const dir = seatMemoryDir(seat, memBase);
    const info = seeded.get(seat)!;
    const active = listSeatMemories(dir);
    const dupActive = active.filter(e => e.name.startsWith(`dup-${seat.toLowerCase()}-${suffix}-`));
    if (dupActive.length !== 1) return fail(`${seat}-dup-not-consolidated`, dupActive.map(e => e.name));
    if (!dupActive[0]!.body.includes(info.dupCanonicalBodyToken) || !dupActive[0]!.body.includes(info.dupUniqueExtra)) {
      return fail(`${seat}-dup-lost-info`, dupActive[0]!.body);
    }
    if (active.some(e => e.name === info.supersededName || e.name === info.expiredName)) {
      return fail(`${seat}-stale-still-active`, active.map(e => e.name));
    }
    for (const validName of info.validNames) {
      if (!active.some(e => e.name === validName)) return fail(`${seat}-valid-missing`, { validName, active: active.map(e => e.name) });
    }
    const idx = buildSeatMemoryIndexBlock(seat, dir, { maxLines: policy.coreBlockMaxLines, maxBytes: policy.coreBlockMaxBytes, nowMs });
    if (!idx || idx.truncated || idx.lines > policy.coreBlockMaxLines || idx.bytes > policy.coreBlockMaxBytes) {
      return fail(`${seat}-core-block-cap`, idx);
    }
    if (idx.block.includes(info.supersededName) || idx.block.includes(info.expiredName)) {
      return fail(`${seat}-stale-in-index`, idx.block);
    }
    const recallCheck = recallSeatMemoriesForTurn({
      seat, dir, text: `${seat} 최신 자동 착지 규칙 ${suffix}`, sessionKey: `e4-verify-${seat}-${suffix}`,
    });
    if (!recallCheck || recallCheck.names.includes(info.supersededName) || recallCheck.names.includes(info.expiredName)) {
      return fail(`${seat}-stale-in-recall`, recallCheck);
    }
  }

  ctx.recorder.event('memory-steward.e4', {
    seed: ctx.seed,
    engine: ctx.engine,
    kpi: stewardState.kpi,
    seats: COORDINATORS,
  });
  return { ok: true };
}

async function runFaults(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `steward-faults-s${ctx.seed}-${ctx.engine}`);
  const memBase = join(root, 'mem');
  const now = new Date(Date.parse('2026-12-01T08:00:00.000Z') + ctx.seed * HOUR_MS);
  const nowMs = now.getTime();
  const suffix = `f${ctx.seed}-${ctx.engine}`;

  const card = loadCard(AGENT_ID);
  const packRes = parseMemoryStewardPack(readFileSync(join(REPO, 'graphs', 'policies', 'memory-steward.yaml'), 'utf8'));
  if (!packRes.pack) return fail('pack-parse', packRes.errors);
  const pack: MemoryStewardPack = packRes.pack;
  const policy: MemoryStewardPolicy = memoryStewardPolicy((k) => {
    const v = card.policies?.[k];
    if (typeof v !== 'number') throw new Error(`missing policy ${k}`);
    return v;
  });

  // Fault 1: Card read failure → error recorded cleanly, existing cards & MEMORY.md untouched byte-for-byte
  const readDir = seatMemoryDir('OP', join(memBase, 'fault-read'));
  seedCoordinatorMemory(readDir, 'OP', nowMs, `${suffix}-r`);
  const beforeRead = snapshotDir(readDir);
  const baseFs = defaultStewardFs();
  const resRead = consolidateSeatMemory({
    seat: 'OP', dir: readDir, pack, policy, now,
    fs: {
      ...baseFs,
      readFile: (p) => {
        if (p.endsWith(`dup-op-${suffix}-r-b.md`)) throw new Error('EIO: simulated card read failure');
        return baseFs.readFile(p);
      },
    },
  });
  const afterRead = snapshotDir(readDir);
  if (resRead.ok || !resRead.errors.some(e => e.stage === 'read' && e.message.includes('EIO'))) {
    return fail('fault1-read-not-recorded', resRead);
  }
  if (JSON.stringify(beforeRead) !== JSON.stringify(afterRead)) {
    return fail('fault1-read-mutated-cards', { beforeKeys: Object.keys(beforeRead), afterKeys: Object.keys(afterRead) });
  }

  // Fault 2: Consolidation write failure → error recorded + rollback leaves existing cards & MEMORY.md untouched
  const writeDir = seatMemoryDir('BRD', join(memBase, 'fault-write'));
  seedCoordinatorMemory(writeDir, 'BRD', nowMs, `${suffix}-w`);
  const beforeWrite = snapshotDir(writeDir);
  const resWrite = consolidateSeatMemory({
    seat: 'BRD', dir: writeDir, pack, policy, now,
    beforeCommit: (stage) => {
      if (stage === 'index') throw new Error('ENOSPC: simulated index write failure');
    },
  });
  const afterWrite = snapshotDir(writeDir);
  if (resWrite.ok || !resWrite.rolledBack || !resWrite.errors.some(e => e.stage === 'write' && e.message.includes('ENOSPC'))) {
    return fail('fault2-write-not-rolled-back', resWrite);
  }
  if (JSON.stringify(beforeWrite) !== JSON.stringify(afterWrite)) {
    return fail('fault2-write-corrupted-cards', { before: Object.keys(beforeWrite), after: Object.keys(afterWrite) });
  }

  // Fault 3: Concurrent consolidation on same memory → active lock blocks second worker cleanly; first succeeds & E4 holds
  const concDir = seatMemoryDir('TC', join(memBase, 'fault-conc'));
  seedCoordinatorMemory(concDir, 'TC', nowMs, `${suffix}-c`);
  const beforeConc = snapshotDir(concDir);
  const heldLock = acquireSeatLock(concDir, pack.lockFile, now, policy.lockStaleSec);
  if (!heldLock.acquired || !heldLock.token) return fail('fault3-lock-setup', heldLock);
  const blocked = consolidateSeatMemory({ seat: 'TC', dir: concDir, pack, policy, now });
  const duringConc = snapshotDir(concDir);
  releaseSeatLock(concDir, pack.lockFile, heldLock.token);
  if (blocked.ok || blocked.skipped !== 'lock-held' || JSON.stringify(beforeConc) !== JSON.stringify(duringConc)) {
    return fail('fault3-concurrent-not-serialized', { blocked });
  }
  const afterRelease = consolidateSeatMemory({ seat: 'TC', dir: concDir, pack, policy, now });
  if (!afterRelease.ok || afterRelease.deduplicated !== 2 || afterRelease.staleRemaining > policy.staleCardsMax || afterRelease.canary.hitRate < policy.canaryRecallHitRateMin) {
    return fail('fault3-post-lock-e4-failed', afterRelease);
  }

  // Fault 4: Restart mid-consolidation → stale lock (stage='writing') + orphan .steward.tmp.* file recovered cleanly & E4 holds
  const crashDir = seatMemoryDir('JUD', join(memBase, 'fault-crash'));
  seedCoordinatorMemory(crashDir, 'JUD', nowMs, `${suffix}-k`);
  const staleAt = new Date(nowMs - (policy.lockStaleSec + 60) * 1000).toISOString();
  writeFileSync(join(crashDir, pack.lockFile), JSON.stringify({ pid: 999999, token: 'crashed-run', acquiredAt: staleAt, stage: 'writing' }));
  writeFileSync(join(crashDir, '.steward.tmp.crashed-run.MEMORY.md'), 'half-written-orphan');
  const recovered = consolidateSeatMemory({ seat: 'JUD', dir: crashDir, pack, policy, now });
  if (!recovered.ok || !recovered.recoveredCrash || recovered.deduplicated !== 2 || recovered.staleRemaining > policy.staleCardsMax || recovered.canary.hitRate < policy.canaryRecallHitRateMin) {
    return fail('fault4-crash-recovery-failed', recovered);
  }
  if (readdirSync(crashDir).some(f => f.startsWith('.steward.tmp.'))) {
    return fail('fault4-orphan-temp-left', readdirSync(crashDir));
  }

  // Edge cases: empty seat dir (clean no-op) + oversized card preserved untouched
  const emptyDir = seatMemoryDir('OP', join(memBase, 'edge-empty'));
  const resEmpty = consolidateSeatMemory({ seat: 'OP', dir: emptyDir, pack, policy, now });
  if (!resEmpty.ok || resEmpty.skipped !== 'empty' || resEmpty.canary.hitRate !== 1) {
    return fail('edge-empty-failed', resEmpty);
  }
  const bigDir = seatMemoryDir('OP', join(memBase, 'edge-oversized'));
  writeRawCard(bigDir, {
    name: `oversized-card-${suffix}`,
    description: 'oversized card preserved untouched',
    type: 'reference',
    body: 'Z'.repeat(policy.maxCardBytes + 1024),
  });
  const resBig = consolidateSeatMemory({ seat: 'OP', dir: bigDir, pack, policy, now });
  if (!resBig.ok || resBig.oversizedSkipped !== 1 || !existsSync(join(bigDir, `oversized-card-${suffix}.md`))) {
    return fail('edge-oversized-failed', resBig);
  }

  ctx.recorder.event('memory-steward.faults', {
    seed: ctx.seed,
    engine: ctx.engine,
    readFailedSafely: true,
    writeRolledBack: true,
    concurrentSerialized: true,
    crashRecovered: true,
    edgeCasesOk: true,
  });
  return { ok: true };
}

// MEMORY-STEWARD-SERIES-FLOOD — the 12-03 live failure, replayed. TC's seat memory held 180 `mail-digest-TC-<stamp>` cards
// (src/msg/msg-ack-digest.ts writes one per bulk ack) and 2 real lessons; the canary asked 180 stamp-blind questions that only
// one card per tie could answer → canary 13/180 (0.0722), KPI 0.3485 for 23 ticks, and 23 identical L0 cards to COS.
// Expect: tick 1 archives the old series losslessly (newest series_keep_latest kept), both lessons stay in MEMORY.md,
// canary ≥ min; a breach that lasts 3 ticks mails L0 ONCE; recovery closes the episode; the next breach mails once more.
const FLOOD_DIGESTS = 180; // 출처: 12-03 live TC seat memory (ls | grep -c mail-digest-TC = 180)
async function runSeriesFlood(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `steward-flood-s${ctx.seed}-${ctx.engine}`);
  const stateRoot = join(root, 'state');
  const memBase = join(root, 'mem');
  mkdirSync(stateRoot, { recursive: true });
  const t0 = Date.parse('2026-12-03T12:54:00.000Z') + ctx.seed * HOUR_MS;
  const tcDir = seatMemoryDir('TC', memBase);
  const digestNames: string[] = [];
  for (let i = 0; i < FLOOD_DIGESTS; i += 1) {
    const at = new Date(Date.parse('2026-12-02T09:00:00.000Z') + i * 9 * 60_000);
    const stamp = `${at.toISOString().slice(0, 10).replace(/-/g, '')}-${at.toISOString().slice(11, 16).replace(':', '')}`;
    const name = `mail-digest-TC-${stamp}`;
    digestNames.push(name);
    writeRawCard(tcDir, {
      name, type: 'project', mtimeMs: at.getTime(),
      description: `TC acked ${2 + (i % 5)} mails: 0 decisions · 0 alerts · ${i % 3} requests · 0 info`,
      body: `- 1× LAND-GRAPH · request [[사건 pr-${39000 + i}]] → acked (#${284000 + i})`,
    });
  }
  const lessons = ['tc-batch-followups-avoid-pingpong', 'tc-avoid-duplicate-followups'];
  writeRawCard(tcDir, { name: lessons[0]!, type: 'feedback', description: 'TC 반복 깨움·우편 왕복을 줄이는 수행선 점검 방식', body: '후속 칸은 한 번에 묶어 보낸다.' });
  writeRawCard(tcDir, { name: lessons[1]!, type: 'feedback', description: 'TC 중복 후속 칸을 만들지 않는 점검', body: '같은 결함의 후속 칸은 하나만 연다.' });

  const card = loadCard(AGENT_ID);
  const policy: MemoryStewardPolicy = memoryStewardPolicy((k) => {
    const v = card.policies?.[k];
    if (typeof v !== 'number') throw new Error(`missing policy ${k}`);
    return v;
  });
  const mails: Array<{ key: string; to: string; body: string; kind: string }> = [];
  const ports = makePorts(stateRoot, card.supervisor, mails);
  let forceMiss = false;
  const body = createMemoryStewardBody({ stateRoot, card }, {
    ...liveMemoryStewardDeps({ stateRoot, card }),
    seatDir: (seat) => seatMemoryDir(seat, memBase),
    // fault injection: an unanswerable canary keeps the KPI breached for as many ticks as the scene wants
    canaryQuestions: (seat) => (forceMiss && seat === 'TC' ? [{ id: 'canary:ghost', query: 'ghost lighthouse zebra 확인', expectedCard: 'ghost-card' }] : undefined),
    post: (k, to, b, kind) => ports.post(k, to, b, kind),
  });
  const tick = async (hour: number) => supervisorTick(card, body, ports, new Date(t0 + hour * HOUR_MS));

  // tick 1 — the flood is consolidated
  const r1 = await tick(0);
  if (r1.def.refused) return fail('agent-yaml-refused', r1.def.refused);
  const active = listSeatMemories(tcDir).map(e => e.name);
  const keptDigests = active.filter(n => n.startsWith('mail-digest-TC-'));
  const keep = policy.seriesKeepLatest;
  if (keep === undefined) return fail('series-keep-latest-missing', card.policies);
  const expectKept = digestNames.slice(-keep);
  if (JSON.stringify(keptDigests.sort()) !== JSON.stringify([...expectKept].sort())) return fail('series-not-trimmed', { kept: keptDigests.length, expectKept: expectKept.length });
  for (const l of lessons) if (!active.includes(l)) return fail('lesson-lost', { l, active });
  const archiveRoot = join(tcDir, '_steward_archive');
  const archived = existsSync(archiveRoot)
    ? readdirSync(archiveRoot).flatMap(d => readdirSync(join(archiveRoot, d))).filter(f => f.startsWith('series-mail-digest-TC-'))
    : [];
  if (archived.length !== FLOOD_DIGESTS - keep) return fail('series-not-archived-losslessly', { archived: archived.length });
  const idx = buildSeatMemoryIndexBlock('TC', tcDir, { maxLines: policy.coreBlockMaxLines, maxBytes: policy.coreBlockMaxBytes, nowMs: t0 });
  if (!idx || !lessons.every(l => idx.block.includes(l))) return fail('lesson-not-in-core-block', idx?.block ?? null);
  const st1 = readStewardState(agentHome(stateRoot, AGENT_ID));
  if (st1.kpi.canary_recall_hit_rate < policy.canaryRecallHitRateMin) return fail('canary-still-low', st1.kpi);

  // ticks 2-4 — a breach that lasts 3 ticks → ONE L0 card (12-03: 23 cards for one episode)
  const breachMails = () => mails.filter(m => m.key.startsWith(`${AGENT_ID}:breach:`));
  forceMiss = true;
  for (const h of [1, 2, 3, 4]) await tick(h);
  if (breachMails().length !== 1) return fail('breach-episode-not-one-card', breachMails().map(m => m.key));
  // tick 5-6 — recovery closes the episode
  forceMiss = false;
  for (const h of [5, 6]) await tick(h);
  const st2 = readStewardState(agentHome(stateRoot, AGENT_ID));
  if (st2.breachSince !== null) return fail('episode-not-closed', st2);
  // ticks 7-9 — a new breach is a new episode → one more card
  forceMiss = true;
  for (const h of [7, 8, 9]) await tick(h);
  if (breachMails().length !== 2) return fail('new-episode-not-carded', breachMails().map(m => m.key));

  ctx.recorder.event('memory-steward.series-flood', {
    seed: ctx.seed, engine: ctx.engine, kept: keptDigests.length, archived: archived.length, canary: st1.kpi.canary_recall_hit_rate, breachCards: 2,
  });
  return { ok: true };
}

export const MEMORY_STEWARD_LOOP_SCENARIOS: readonly SimWorldScenario[] = [
  {
    id: 'MEMORY-STEWARD-SERIES-FLOOD',
    title: 'memory-steward 12-03 replay: 180 stamped digest cards → newest kept · rest archived losslessly · lessons stay · canary >= min · one L0 card per breach episode',
    run: runSeriesFlood,
  },
  {
    id: 'MEMORY-STEWARD-LOOP-E4',
    title: 'memory-steward plugin (memory-steward.observe): 4 coordinators (OP·BRD·TC·JUD) 3→1 dedup · 0 superseded/expired · cap ok · canary >= 0.95',
    run: runE4,
  },
  {
    id: 'MEMORY-STEWARD-LOOP-FAULTS',
    title: 'memory-steward faults: read fail · write fail rollback · concurrent lock · crash restart recovery · empty & oversized edges',
    run: runFaults,
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = MEMORY_STEWARD_LOOP_SCENARIOS;
export const SCENARIOS: readonly SimWorldScenario[] = MEMORY_STEWARD_LOOP_SCENARIOS;
