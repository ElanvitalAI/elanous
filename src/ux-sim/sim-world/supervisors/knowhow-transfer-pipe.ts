// KNOWHOW-TRANSFER-PIPE — proof scene for KNOWHOW-TRANSFER-PIPE (#53141 + repo knowhow pipe promises).
// Exercises the shipped entries with synthetic Claude-memory rule inputs and events inside ctx.universeRoot,
// without modifying product code.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { harvestFleet, planHarvest } from '../../../kit/knowhow/harvest.js';
import { parseKnowhowDoc as parseAllKnowhowCards, seatKnowhowCards } from '../../../kit/knowhow/index.js';
import { handleChat, listProposals, type ChatDeps, type ChatInput } from '../../../loop-agent/chat-intents.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, triggerScope } from '../../../loops/trigger-registry.js';
import { parseKnowhowDoc as parseResidentKnowhowPack } from '../../../loops/orchestrator/knowhow-pack.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const NOW = new Date('2026-12-06T03:00:00Z');

export interface KnowhowTransferPipeOptions {
  /** Test-only injection for Contract E1: inject an unproven/no-measure card to force a mid-scene C3 KPI failure. */
  readonly injectUnprovenCard?: boolean;
}

function makeChatDeps(memRoot: string, seed: number): ChatDeps {
  const mem = fileAgentMemory(memRoot, 'run-supervisor', 'OP');
  const packPath = join(memRoot, 'llm-accounts.yaml');
  const overlayPath = join(memRoot, 'llm-accounts.overlay.yaml');
  const agentOverlay = join(memRoot, 'agent.overlay.yaml');
  const triggersDir = join(memRoot, 'triggers');
  mkdirSync(triggersDir, { recursive: true });
  writeFileSync(packPath, 'providers: {}\n');
  let seq = 0;
  return {
    agent: 'run-supervisor',
    mem,
    approvers: new Set(['OP']),
    supervisor: 'OP',
    agentDir: null,
    agentOverlay,
    triggersDir,
    packPath,
    overlayPath,
    afterPolicyWrite: () => ({ ok: true, line: 'ok' }),
    now: NOW,
    newPid: () => `P-${seed.toString(16).padStart(2, '0')}${(++seq).toString(16).padStart(4, '0')}`,
  };
}

function formatKnowhowLs(items: ReturnType<ChatDeps['mem']['knowhow']>['items']): string[] {
  return items.map(i => `  [${i.kind}·${i.status || '?'}] ${i.text.split('\n')[0]!.replace(/^##\s+/u, '')}`);
}

export async function runKnowhowTransferPipe(
  ctx: Parameters<SimWorldScenario['run']>[0],
  opts: KnowhowTransferPipeOptions = {},
): ReturnType<SimWorldScenario['run']> {
  const workRoot = join(ctx.universeRoot, `knowhow-transfer-pipe-s${ctx.seed}`);
  const memRoot = join(workRoot, 'agent-mem');
  const missingMemRoot = join(workRoot, 'agent-mem-missing');
  const trigDir = join(workRoot, 'triggers-db');
  mkdirSync(memRoot, { recursive: true });
  mkdirSync(missingMemRoot, { recursive: true });
  mkdirSync(trigDir, { recursive: true });

  const db = openTriggerRegistry(trigDir);
  try {
    const failures: string[] = [];

    // U1 + C1a (#53141): synthetic Claude-memory rule line + measurement command
    // -> active owner knowhow.md card with measurement command, visible in knowhow ls.
    const deps = makeChatDeps(memRoot, ctx.seed);
    const measureCmd1 = 'ps -o etime=,command= -p <pid>';
    const ruleMsg1: ChatInput = {
      text: `기억해: seed-${ctx.seed} pregate > 90m -> inspect pid command line first\n재는 명령: ${measureCmd1}`,
      from: { role: 'op', pane: 'p-op' },
      channel: 'ws:supervisors',
      messageId: `cm-s${ctx.seed}-1`,
    };
    const proposed1 = handleChat(ruleMsg1, deps);
    const approved1 = handleChat({
      text: '승인',
      from: { role: 'op', pane: 'p-op' },
      channel: 'ws:supervisors',
      messageId: `cm-s${ctx.seed}-2`,
    }, deps);

    // C1b: unbundle distinct Claude-memory rules (mirroring K-OP-164 bundled rules) into separate active cards.
    const measureCmd2 = 'eln land status';
    const proposed2 = handleChat({
      text: `기억해: seed-${ctx.seed} 같은 핫파일 PR 은 직렬 착지 -> 병렬 착지 금지\n재는 명령: ${measureCmd2}`,
      from: { role: 'op', pane: 'p-op' },
      channel: 'ws:supervisors',
      messageId: `cm-s${ctx.seed}-3`,
    }, deps);
    const approved2 = handleChat({
      text: '승인',
      from: { role: 'op', pane: 'p-op' },
      channel: 'ws:supervisors',
      messageId: `cm-s${ctx.seed}-4`,
    }, deps);

    const measureCmd3 = 'git rev-parse HEAD';
    const proposed3 = handleChat({
      text: `기억해: seed-${ctx.seed} 착지 줄에 오른 PR 에 push 금지 -> 새 head 면 멈추고 한 줄\nmeasure: ${measureCmd3}`,
      from: { role: 'op', pane: 'p-op' },
      channel: 'ws:supervisors',
      messageId: `cm-s${ctx.seed}-5`,
    }, deps);
    const approved3 = handleChat({
      text: '승인',
      from: { role: 'op', pane: 'p-op' },
      channel: 'ws:supervisors',
      messageId: `cm-s${ctx.seed}-6`,
    }, deps);

    const kh = deps.mem.knowhow();
    const listed = kh.items;
    const lsLines = formatKnowhowLs(listed);
    const learnedPath = join(deps.mem.root, 'knowhow', 'learned.md');
    const learnedText = existsSync(learnedPath) ? readFileSync(learnedPath, 'utf8') : '';

    const c1aOk = Boolean(proposed1?.text.includes(`+   재는 명령: ${measureCmd1}`))
      && Boolean(approved1?.actions.includes('apply:remember'))
      && listed.some(i => i.status === 'active' && i.text.includes(`- 재는 명령: ${measureCmd1}`))
      && learnedText.includes(`- 재는 명령: ${measureCmd1}`)
      && learnedText.includes('상태: active')
      && lsLines.some(l => l.includes('·active]') && l.includes(`seed-${ctx.seed} pregate > 90m`));
    if (!c1aOk) {
      failures.push('C1a(src/loop-agent/chat-intents.ts:195-256: rule+measure did not produce active knowhow card in learned.md and knowhow ls)');
    }

    const c1bOk = Boolean(proposed2?.text.includes(`+   재는 명령: ${measureCmd2}`))
      && Boolean(approved2?.actions.includes('apply:remember'))
      && Boolean(proposed3?.text.includes(`+   재는 명령: ${measureCmd3}`))
      && Boolean(approved3?.actions.includes('apply:remember'))
      && listed.length === 3
      && listed.every(i => i.status === 'active')
      && listed.some(i => i.text.includes(`- 재는 명령: ${measureCmd2}`))
      && listed.some(i => i.text.includes(`- 재는 명령: ${measureCmd3}`));
    if (!c1bOk) {
      failures.push('C1b(src/loop-agent/chat-intents.ts:195-256: K-OP-164 rule lines did not unbundle into separate active cards with measurement commands)');
    }

    // C3: resident pack filtered-card KPI for unproven / missing-measure cards meets target 0.
    // Runs on the synthetic owner learned.md produced by C1 (and optional E1 failure-injection card).
    const c3Doc = opts.injectUnprovenCard
      ? `${learnedText}\n## K-RUN-SUPERVISOR-999 Unproven injected card (2026-12-06)\n- 상황: injected failure\n- 처방(힐링): test cleanup\n- 재는 명령: (없음)\n- 검증: 2026-12-06 못잼\n- 출처: sim · 상태: unproven\n`
      : learnedText;
    const allOwnerCards = parseAllKnowhowCards(c3Doc, { allSeats: true }).cards;
    const residentOwnerCards = parseResidentKnowhowPack(c3Doc);
    const ownerFilteredCount = allOwnerCards.length - residentOwnerCards.length;

    // Negative KPI probe: verify an unproven / no-measure bundled card IS counted as filtered (> 0).
    const bundledBadDoc = [
      '## K-OP-999 Synthetic bundled unproven card (2026-12-06)',
      '- 상황: bundled rules without measurement',
      '- 처방(힐링): unbundle into owner cards',
      '- 재는 명령: (없음 — 규칙 목록)',
      '- 검증: 2026-12-06 못잼',
      '- 출처: Claude OP · 상태: unproven',
    ].join('\n');
    const badAll = parseAllKnowhowCards(bundledBadDoc, { allSeats: true }).cards;
    const badActive = parseResidentKnowhowPack(bundledBadDoc);
    const kpiDetectsUnproven = badAll.length === 1 && badActive.length === 0;

    // C2: repeated, verified-true host learned.md cards harvested into repo knowhow with live HQ trigger & ledger row.
    const decl = readTriggerDecl('graphs/triggers/knowhow-harvest.yaml', REPO);
    const reg = registerTrigger(db, decl);
    const cronParts = decl.cron ? decl.cron.trim().split(/\s+/u) : [];
    const validCadence = cronParts.length === 5 && reg.row.stage === 'live' && triggerScope(decl) === 'hq';
    const prs: Array<ReturnType<typeof planHarvest>> = [];
    const harvestRes = harvestFleet(
      { 'run-supervisor': '' },
      ['alpha', 'beta', 'gamma'],
      (host) => {
        if (host === 'gamma') throw new Error('unreachable');
        return { 'run-supervisor': learnedText };
      },
      (plan) => { prs.push(plan); return 'sim-pr'; },
      101,
      NOW,
    );
    const plan = prs[0];
    const harvestedPack = plan?.packs['run-supervisor'] ?? '';
    const harvestedCards = plan ? seatKnowhowCards(harvestedPack, 'RUN-SUPERVISOR') : [];
    const secondRun = plan
      ? harvestFleet(plan.packs, ['alpha', 'beta'], () => ({ 'run-supervisor': learnedText }), () => 'dup-pr', 101, NOW)
      : null;
    const c2Ok = validCadence
      && harvestRes.pr === 'sim-pr'
      && harvestRes.cards === 3
      && harvestRes.readHosts === 2
      && harvestRes.unavailable.length === 1
      && harvestRes.unavailable[0] === 'gamma'
      && plan?.rows.length === 3
      && plan.rows.every(r => r.sources.length === 2)
      && harvestedCards.length === 3
      && harvestedCards.every(c => c.status === 'active')
      && secondRun?.pr === null
      && secondRun?.cards === 0;
    if (!c2Ok) {
      failures.push('C2(src/kit/knowhow/harvest.ts:15-85: repeated verified host cards did not harvest into active repo cards with trigger and ledger rows)');
    }

    const allHarvested = parseAllKnowhowCards(harvestedPack, { allSeats: true }).cards;
    const residentHarvested = parseResidentKnowhowPack(harvestedPack);
    const harvestedFilteredCount = allHarvested.length - residentHarvested.length;
    const c3Ok = allOwnerCards.length === 3
      && ownerFilteredCount === 0
      && allHarvested.length === 3
      && harvestedFilteredCount === 0
      && kpiDetectsUnproven;
    if (!c3Ok) {
      failures.push(`C3(src/loops/orchestrator/knowhow-pack.ts:104-118: ownerFiltered=${ownerFilteredCount}, harvestedFiltered=${harvestedFilteredCount}, kpiDetectsUnproven=${kpiDetectsUnproven})`);
    }

    // E1: missing measurement command is not rejected; it creates a pinned pending proposal requesting a measurement command from the owner.
    const missingDeps = makeChatDeps(missingMemRoot, ctx.seed);
    const missingReply = handleChat({
      text: `기억해: seed-${ctx.seed} stale lock -> inspect owner pid`,
      from: { role: 'op', pane: 'p-op' },
      channel: 'ws:supervisors',
      messageId: `cm-s${ctx.seed}-7`,
    }, missingDeps);
    const proposals = listProposals(missingDeps.mem);
    const notRejected = Boolean(missingReply)
      && !missingReply!.actions.includes('propose-refused:remember')
      && proposals.length === 1
      && proposals[0]!.status === 'pending';
    const hasMeasureRequest = Boolean(missingReply?.text.includes('참고: «재는 명령: <명령>»'));
    const ruleRequiredReply = handleChat({
      text: '기억해: measure: ps -ef',
      from: { role: 'op', pane: 'p-op' },
      channel: 'ws:supervisors',
      messageId: `cm-s${ctx.seed}-8`,
    }, missingDeps);
    const ruleRequiredOk = Boolean(ruleRequiredReply?.text.includes('Please provide a rule as well as a measurement command'))
      && listProposals(missingDeps.mem).length === 1;
    const e1Ok = notRejected && hasMeasureRequest && ruleRequiredOk;
    if (!e1Ok) {
      failures.push('E1(src/loop-agent/chat-intents.ts:195-208: missing measure did not produce a pending proposal with measurement request)');
    }

    ctx.recorder.event('knowhow.transfer.pipe', {
      seed: ctx.seed,
      c1aOk,
      c1bOk,
      c2Ok,
      c3Ok,
      e1Ok,
      ownerFilteredCount,
      harvestedFilteredCount,
      cron: decl.cron,
      failures,
    });

    if (failures.length > 0) {
      const reason = failures.join(' | ');
      return simWorldFailure(reason, reason);
    }
    return { ok: true };
  } finally {
    db.close();
    rmSync(workRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KNOWHOW-TRANSFER-PIPE',
    title: 'KNOWHOW-TRANSFER-PIPE proof scene',
    async run(ctx) {
      return runKnowhowTransferPipe(ctx);
    },
  },
];
