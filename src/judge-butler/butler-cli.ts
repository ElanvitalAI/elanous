// `eln loop butler tick|status` · `eln loop demote|promote judge-butler` — the judge-butler's doors (registered under `eln loop`).
import { stageLabel } from '../org/stage-label.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bindPlannedScenes } from '../kit/requirement-judge/contract-evidence.js';
import { sceneRef } from '../kit/goal-contract/settled.js';
import { listChecklist, devVersion } from '../release-loop/checklist.js';
import { homeTestInstanceRoot } from '../instance/resolve.js';
import { defaultInstallRoot, readInstallRecord } from '../cli/self-update.js';
import { loadSimWorldPack } from '../ux-sim/sim-world/pack-loader.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { installedRunReceiptHolds, writeProofRecord, type InstalledRunReceipt } from '../kit/cell-proof/index.js';
import { defaultHqRoot } from '../op-world/op-world.js';
import type { Command } from 'commander';
import { BUTLER_ID, BUTLER_LEVELS, butlerHome, fileMemory, type ButlerLevel } from './memory.js';
import { filterInWindow, HOUR_MS } from '../kit/kpi/index.js';
import { greensInWindow, butlerGreensLastHour } from '../loop-agent/v3/kind-runners.js';

const out = (v: unknown, json: boolean, text: string) => console.log(json ? JSON.stringify(v) : text);
const stateRoot = () => (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
const byOf = (by?: string) => { const who = (by ?? process.env.ELANOUS_TRACK ?? '').trim(); if (!who) throw new Error('who? --by <JUD|OP|CLAUDE-OP|CEO>'); return who; };

/** Loop agents v2 with a level: judge-butler (L0 JUD) · guardian (L0 RES). */
function agentMemory(id: string) {
  const name = id.replace(/^loop:/u, '');
  if (name === BUTLER_ID) return { name, mem: fileMemory(stateRoot()) };
  if (name === 'guardian') {
    const g = require('../guardian-agent/body.js') as typeof import('../guardian-agent/body.js');
    return { name, mem: fileMemory(stateRoot(), { agent: g.GUARDIAN_ID, supervisor: g.GUARDIAN_SUPERVISOR, demoters: g.GUARDIAN_DEMOTERS }) };
  }
  throw new Error(`unknown loop agent ${id} — judge-butler | guardian`);
}

export function registerButlerCommands(loop: Command): void {
  const b = loop.command('butler').description(`${stageLabel('JUDGE-BUTLER')} (judge-butler) — first loop agent v2: greens from evidence · HOLD ledger · judge ✋ · voice (mail to JUDGE-BUTLER / loop:judge-butler)`);
  b.command('farm-receipt').description('Attach a farm receipt from stdin to covered cells and merged PRs; replay parked receipts after metadata refresh')
    .action(async () => {
      try {
        const { liveFarmIntake } = await import('../kit/office-farm-receipt/index.js');
        console.log(JSON.stringify(await liveFarmIntake(stateRoot(), process.cwd(), await Bun.stdin.text())));
      } catch { console.error('Farm receipt intake failed; check receipt schema, identity, and intake lock'); process.exitCode = 1; }
    });
  b.command('installed-run').description('Run every contract scene from an installed build in a private test universe and seal an installed-build receipt')
    .requiredOption('--cell <id>')
    .option('--install-root <dir>', 'installed package root', defaultInstallRoot())
    .option('--seeds <numbers>', 'two deterministic seeds', '1,2')
    .action(async (o: { cell: string; installRoot: string; seeds: string }) => {
      const fail = (reason: InstalledRunReceipt['result'] | string, detail: string): never => { throw new Error(`${reason}: ${detail}`); };
      try {
        if (!/^[A-Z0-9][A-Z0-9-]*$/u.test(o.cell)) fail('invalid-cell', 'cell id must be uppercase');
        const board = listChecklist(devVersion());
        const item = board.items.find(row => row.id === o.cell);
        if (!item?.contract) throw new Error('missing-contract: the cell has no contract');
        const contract = bindPlannedScenes(item.contract, o.cell);
        const scenes = [...new Set([...contract.core, ...contract.edges, ...(contract.universe ?? [])].map(row => sceneRef(row.proof)).filter((x): x is string => !!x))];
        if (!scenes.length) fail('missing-scene', 'the contract names no scene');
        const install = readInstallRecord(o.installRoot);
        const buildCommit = typeof install?.commit === 'string' ? install.commit : '';
        const versionDir = typeof install?.versionDir === 'string' ? install.versionDir : '';
        const sourceRoot = versionDir ? join(o.installRoot, versionDir, 'node_modules/elanous') : '';
        if (!/^[0-9a-f]{40}$/u.test(buildCommit) || !sourceRoot || !existsSync(sourceRoot)) fail('missing-build', 'install.json or versions/<build> is missing');
        const seeds = o.seeds.split(',').map(Number);
        if (seeds.length !== 2 || seeds.some(seed => !Number.isSafeInteger(seed))) fail('invalid-seeds', 'exactly two integer seeds are required');
        const runRoot = join(homeTestInstanceRoot(), 'installed-runs', `${o.cell}-${Date.now()}`);
        const logPath = join(runRoot, 'run.log');
        const lines: string[] = [`cell=${o.cell}`, `build=${buildCommit}`, `scenes=${scenes.join(',')}`];
        let passed = true;
        mkdirSync(runRoot, { recursive: true });
        for (const seed of seeds) for (const ref of scenes) {
          const [world, scene] = ref.split('/');
          const packRoot = join(sourceRoot, 'src/ux-sim/worlds');
          try {
            const result = await runSimWorlds({ worldId: world as never, only: scene, seed, engine: 'both', stateRoot: runRoot, runId: `${scene}-${seed}`, sourceRoot, packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), expectBaseFile: null, isolate: 'sandbox' });
            lines.push(`${ref} seed=${seed} ok=${result.ok}`); passed &&= result.ok;
          } catch (error) { lines.push(`${ref} seed=${seed} error=${error instanceof Error ? error.message : String(error)}`); passed = false; }
        }
        writeFileSync(logPath, `${lines.join('\\n')}\\n`);
        const sceneHashes: Record<string, string> = {};
        for (const ref of scenes) { const [world, scene] = ref.split('/'); const pack = loadSimWorldPack(world as never, join(process.cwd(), 'src/ux-sim/worlds')); const row = pack.scenarios.find(x => x.id === scene); if (!row) fail('missing-scene', `${ref} is not in the installed build`); const module = resolve(process.cwd(), row!.module); sceneHashes[row!.module] = createHash('sha256').update(readFileSync(module)).digest('hex'); }
        const receipt: InstalledRunReceipt = { v: 1, kind: 'installed-run', cell: o.cell, buildCommit, scenes: sceneHashes, seeds, result: passed ? 'pass' : 'fail', at: new Date().toISOString(), logSha256: createHash('sha256').update(readFileSync(logPath)).digest('hex'), log: logPath };
        writeProofRecord(stateRoot(), receipt);
        console.log(JSON.stringify({ ...receipt, stateRoot: runRoot, receipt: join(stateRoot(), 'undo-records', 'cell-proofs.jsonl') }));
        if (!passed) process.exitCode = 1;
      } catch (e) { console.error(`installed-run: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  b.command('finding-proof').description('Prove one core finding: a cell scene passes on main and turns red when only its fix lines (a patch on stdin) are undone')
    .requiredOption('--release <version>').requiredOption('--cell <id>').requiredOption('--pr <number>').requiredOption('--landed <commit>')
    .requiredOption('--finding <number>', 'position among the fixed core findings of the landed review, from 1 (among the open ones with --repair)').requiredOption('--scene <world/id>')
    .option('--repair <number>', 'the later pull request that fixed an open finding').option('--repair-landed <commit>', 'the landed commit of that repair')
    .option('--maker <brain>', 'a brain that wrote the repair, as the mission record names it (repeatable); another brain is asked whether the finding is gone', (value: string, all: string[]) => [...all, value], [] as string[])
    .option('--maker-conversation <id>', 'a repair maker mission or session id (repeatable)', (value: string, all: string[]) => [...all, value], [] as string[])
    .action(async (o: { release: string; cell: string; pr: string; landed: string; finding: string; scene: string; repair?: string; repairLanded?: string; maker: string[]; makerConversation: string[] }) => {
      try {
        if (!o.repair !== !o.repairLanded || !o.repair !== !o.maker.length) throw new Error('--repair, --repair-landed and --maker go together');
        const { liveFindingProof } = await import('../kit/requirement-judge/finding-proof-live.js');
        const result = await liveFindingProof(stateRoot(), { version: o.release, cell: o.cell, pr: Number(o.pr), landed: o.landed, finding: Number(o.finding), scene: o.scene, undo: await Bun.stdin.text(),
          ...(o.repair && o.repairLanded ? { repair: { pr: Number(o.repair), landed: o.repairLanded, makers: o.maker, conversations: o.makerConversation } } : {}) });
        console.log(JSON.stringify(result));
        if ('refused' in result) process.exitCode = 1;
      } catch (e) { console.error(`finding-proof: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  b.command('device-receipt').description('Record one run on a real device or a server, failures included, and print the evidence line for its cell')
    .requiredOption('--cell <id>').requiredOption('--kind <kind>', 'mac, windows or server').requiredOption('--device <id>', 'the device the run was on')
    .requiredOption('--build <version>', 'the installed build that ran').requiredOption('--log <file>', 'the log of the run; a copy is kept with the receipt')
    .option('--failed', 'the run failed; the count of runs in a row starts again')
    .action(async (o: { cell: string; kind: string; device: string; build: string; log: string; failed?: boolean }) => {
      try {
        const { writeDeviceReceipt } = await import('../kit/requirement-judge/live-proof.js');
        console.log(writeDeviceReceipt({ ...o, passed: !o.failed, at: new Date() }));
      } catch (e) { console.error(`device-receipt: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  b.command('tick').description('One wake: observe → judge vs done-when → act → verify → report, then voice turns for waiting mail — alias of `eln loop agent judge-butler tick` (the shared v3 door · JUDGE-BUTLER-V3-LISTED)')
    .option('--json').action(async (o: { json?: boolean }) => {
      try {
        const { KIND_RUNNERS } = await import('../loop-agent/v3/kind-runners.js');
        const r = await KIND_RUNNERS['judge-butler.tick']!({ stateRoot: stateRoot() });
        out(r.summary, !!o.json, r.text);
      } catch (e) { console.error(`judge-butler tick: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  b.command('facts').description('Read the pull request facts the last tick asked for (the tick starts this by itself)').option('--undo', 'remeasure stale undo records').action(async (options: { undo?: boolean }) => {
    try { console.log(JSON.stringify(options.undo ? await (await import('../kit/undo-records/remeasure-live.js')).liveRemeasure(stateRoot()) : await (await import('../kit/pr-facts/live-reader.js')).liveFactsReader(stateRoot()))); }
    catch (e) { console.error(`judge-butler facts: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
  });
  b.command('voice').description('els channel voice adapter (PR #40331): one JSON line {loop,from,channel,text,refs,messageId} on stdin → one JSON line {text,evidence[],actions[]} on stdout · register: els channel voice judge-butler -- eln loop butler voice')
    .action(async () => {
      let reply: { text: string; evidence: readonly string[]; actions: readonly string[] };
      try {
        const line = (await Bun.stdin.text()).split('\n').map(l => l.trim()).find(Boolean) ?? '';
        const { parseLoopVoiceInput, toVoiceMessage, toLoopVoiceReply } = await import('./voice-channel.js');
        const input = parseLoopVoiceInput(line);
        const { liveContext, configuredVoiceLlm } = await import('./live.js');
        const { voiceOnce } = await import('./agent.js');
        const { loadCards } = await import('./cards.js');
        const ctx = await liveContext(new Date(), {}, 1);
        try { reply = toLoopVoiceReply(await voiceOnce({ view: ctx.view, ports: ctx.ports, llm: configuredVoiceLlm(), cards: loadCards() }, toVoiceMessage(input, new Date()))); }
        finally { ctx.close(); }
      } catch (e) { reply = { text: `[${stageLabel('JUDGE-BUTLER')}] Voice failed — ${e instanceof Error ? e.message : String(e)} · JUD 에 직접`, evidence: [], actions: [] }; process.exitCode = 1; }
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    });
  b.command('status').description('Level · KPI (greens/h · frozen hands · voice turns/h) · last tick · recent cases').option('--json').action(async (o: { json?: boolean }) => {
    const mem = fileMemory(stateRoot());
    const s = mem.readState(); const lvl = mem.level(); const now = Date.now();
    const cases = mem.cases(1000);
    const hour = filterInWindow(cases, c => c.at, now, HOUR_MS); // kit/kpi: by event time · a future-dated case never counts
    const k = { level: lvl, lastTickAt: s.lastTickAt,
      // KPI-FLOW-NOT-STOCK-GREENS: greens/h = yellow→green transitions in the checklist history (the SAME definition
      // the throughput controller reads) — one number on every surface; signed-cell stock stays its own signal below.
      greensLastHour: butlerGreensLastHour((await import('./live.js')).butlerTarget({ hqRoot: defaultHqRoot() }).version, now),
      signEventsLastHour: hour.filter(c => c.kind === 'sign').length, greensStockDistinct: greensInWindow(cases, s.reversed, now, HOUR_MS),
      frozenHands: Object.keys(s.frozenLast).length,
      voiceTurnsLastHour: s.voiceTurns.filter(t => now - t < 3_600_000).length, escalationsLastHour: hour.filter(c => /escalate/u.test(c.kind)).length, lessons: mem.lessons().length,
      e4LastHour: { tried: hour.filter(c => c.kind === 'e4-run').length, ok: hour.filter(c => c.kind === 'e4-run' && /rc 0\b/u.test(c.why)).length, fail: hour.filter(c => c.kind === 'e4-run' && !/rc 0\b/u.test(c.why)).length },
      e4LastTick: (() => { try { return (JSON.parse(readFileSync(join(butlerHome(stateRoot()), 'last-tick.json'), 'utf8')) as { e4?: unknown }).e4 ?? null; } catch { return null; } })() };
    out({ ...k, recent: cases.slice(-10) }, !!o.json, [`${stageLabel('JUDGE-BUTLER')} · level ${lvl.level} (by ${lvl.by} ${lvl.at}) · last tick ${s.lastTickAt ?? '—'}`,
      `greens/h ${k.greensLastHour} (yellow→green 전이 · sign events ${k.signEventsLastHour} · stock ${k.greensStockDistinct}) · frozen hands ${k.frozenHands} · voice ${k.voiceTurnsLastHour}/h · → JUD ${k.escalationsLastHour}/h · lessons ${k.lessons}`,
      `e4-run last hour tried ${k.e4LastHour.tried} · ok ${k.e4LastHour.ok} · fail ${k.e4LastHour.fail}${k.e4LastTick ? ` · last tick ${JSON.stringify(k.e4LastTick)}` : ''}`,
      ...cases.slice(-10).map(c => `  ${c.at.slice(5, 16)} ${c.kind} ${c.subject} — ${c.why.slice(0, 110)}`)].join('\n'));
  });
  b.command('weekly-board').description('JUDGE-LOAD-EFFECT-MEASURE (M7): weekly comparison of judge wait median (≤30m), hold→close median (≤4h), rounds, and landings/h (read-only)')
    .option('--json', 'machine-readable JSON')
    .option('--state-dir <dir>', 'override state root (read-only)')
    .option('--now <iso>', 'override reference timestamp (ISO-8601)')
    .action(async (o: { json?: boolean; stateDir?: string; now?: string }) => {
      const { formatJudgeWeeklyBoardLines, readJudgeWeeklyComparison } = await import('../kit/judge-weekly/weekly-board.js');
      const { eventMs } = await import('../kit/kpi/index.js');
      let nowMs: number | undefined;
      if (o.now !== undefined) {
        const parsed = eventMs(o.now);
        if (parsed === null) { console.error('weekly-board: invalid --now timestamp'); process.exitCode = 2; return; }
        nowMs = parsed;
      }
      const report = readJudgeWeeklyComparison(o.stateDir ?? stateRoot(), nowMs !== undefined ? { now: nowMs } : {});
      out(report, !!o.json, formatJudgeWeeklyBoardLines(report).join('\n'));
    });
  b.command('kingdom-day').description('JUD-LOOP-KINGDOM: run 1-day synthetic test-universe execution with JUD tabs = 0 (20 green · 3 security-4 · 5 E4 · 1 HOLD)')
    .option('--universe <name>', 'execution universe (test only)', 'test')
    .option('--days <n>', 'synthetic days', '1')
    .option('--green <n>', 'green candidate count', '20')
    .option('--security <n>', 'security-4 count', '3')
    .option('--e4 <n>', 'E4 count', '5')
    .option('--hold <n>', 'HOLD count', '1')
    .option('--seed <n>', 'seed', '1')
    .option('--engine <engine>', 'legacy | graph', 'legacy')
    .option('--state-dir <dir>', 'test universe output directory')
    .option('--json', 'machine-readable JSON')
    .action(async (o: {
      universe: string; days: string; green: string; security: string; e4: string; hold: string;
      seed: string; engine: string; stateDir?: string; json?: boolean;
    }) => {
      if (o.universe !== 'test') { console.error('kingdom-day: only --universe test is permitted'); process.exitCode = 2; return; }
      const { mkdtempSync } = await import('node:fs');
      const { tmpdir } = await import('node:os');
      const { runJudKingdomDay } = await import('../kit/jud-kingdom-day/index.js');
      const dir = o.stateDir ?? mkdtempSync(join(tmpdir(), 'jud-kingdom-day-'));
      const receipt = await runJudKingdomDay({
        stateRoot: dir,
        seed: Number(o.seed),
        engine: o.engine === 'graph' ? 'graph' : 'legacy',
        days: Number(o.days),
        greenCount: Number(o.green),
        securityCount: Number(o.security),
        e4Count: Number(o.e4),
        holdCount: Number(o.hold),
      });
      out(receipt, !!o.json, `jud-kingdom-day (${receipt.engine} s${receipt.seed}): tabs=${receipt.judTabsActive} tabMail=${receipt.judTabMailCount} green=${receipt.counts.greenSigned}/${receipt.counts.greenTarget} sec=${receipt.counts.securityReviewed}/${receipt.counts.securityTarget} e4=${receipt.counts.e4Executed}/${receipt.counts.e4Target} hold=${receipt.counts.holdRespected}/${receipt.counts.holdTarget} shadow=${receipt.shadowAgreement.agreementPct}%`);
    });
  b.command('reserve <name>').description('Reserve a cell or hand on judging.yaml restrictions without a PR (OP seat only)')
    .requiredOption('--why <text>', 'why this name is reserved')
    .requiredOption('--until <time>', '22:00 · 2h · 90m · ISO')
    .option('--by <seat>', 'seat acting as OP (default ELANOUS_TRACK)')
    .option('--id <id>', 'optional restriction id')
    .option('--json')
    .action(async (name: string, o: { why: string; until: string; by?: string; id?: string; json?: boolean }) => {
      try {
        const { reserveRestriction } = await import('../kit/restriction-policy/restrictions.js');
        const entry = reserveRestriction({ policyPath: join(policiesDir(), 'judging.yaml'), stateRoot: stateRoot(), name, by: byOf(o.by), why: o.why, until: o.until, ...(o.id ? { id: o.id } : {}) });
        out(entry, !!o.json, `reserved ${entry.scope} (${entry.id}) by ${entry.issuer} until ${entry.expires}: ${entry.reason}`);
      } catch (e) { console.error(`butler reserve: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  b.command('release <nameOrId>').description('Release a runtime reservation from judging.yaml restrictions (OP seat only)')
    .option('--by <seat>', 'seat acting as OP (default ELANOUS_TRACK)')
    .option('--json')
    .action(async (nameOrId: string, o: { by?: string; json?: boolean }) => {
      try {
        const { releaseRestriction } = await import('../kit/restriction-policy/restrictions.js');
        const removed = releaseRestriction({ stateRoot: stateRoot(), nameOrId, by: byOf(o.by) });
        out({ removed }, !!o.json, removed.length ? `released ${removed.map(r => `${r.scope} (${r.id})`).join(', ')}` : `no matching runtime reservation for ${nameOrId}`);
      } catch (e) { console.error(`butler release: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  b.command('reserved').description('Show the restrictions list (who reserved each name, why, and until when)')
    .option('--json')
    .action(async (o: { json?: boolean }) => {
      try {
        const { listRestrictions } = await import('../kit/restriction-policy/restrictions.js');
        const policyPath = join(policiesDir(), 'judging.yaml');
        const rows = listRestrictions(policyPath, { stateRoot: stateRoot() });
        out(rows, !!o.json, rows.length ? rows.map(r => `${r.id}  ${r.scope}  by ${r.issuer}  until ${r.expires}  [${r.active ? 'active' : 'expired'}]  «${r.reason}»`).join('\n') : 'no restrictions');
      } catch (e) { console.error(`butler reserved: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  b.command('read <cell>').description('Write down that a seat acting as OP read this cell: a warning or a taking-back older than the reading no longer waits (OP seat only)')
    .requiredOption('--why <text>', 'what was read and what it showed')
    .option('--by <seat>', 'seat acting as OP (default ELANOUS_TRACK)').option('--version <v>', 'the board (default: the board the judge works on)')
    .action(async (cell: string, o: { why: string; by?: string; version?: string }) => {
      try {
        const { isOpFaceSeat } = await import('../seat/director-seat.js'), { OP_READING_MARK } = await import('../release-loop/feature-store.js');
        const seat = byOf(o.by), why = o.why.replace(/\s+/gu, ' ').trim();
        if (!isOpFaceSeat(seat)) throw new Error(`only a seat that acts as OP may write a reading (got ${seat || 'empty'})`);
        if (!why) throw new Error('--why is required');
        const version = o.version ?? (await import('./live.js')).butlerTarget({ hqRoot: defaultHqRoot() }).version;
        const { appendEvidenceLine } = await import('../release-loop/checklist.js');
        if (!version || !appendEvidenceLine(version, cell, `${OP_READING_MARK}${new Date().toISOString()} · ${seat} · ${why}`, seat)) throw new Error(`${cell} is not on ${version ?? 'a board'}, or it changed while writing`);
        console.log(`reading written: ${cell} on ${version}`);
      } catch (e) { console.error(`butler read: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  loop.command('demote <id>').description(`Demote a loop agent: L1 = rules only (no voice) · shadow = plan, write nothing · off = kill switch`)
    .requiredOption('--to <level>', 'L1 | shadow | off').option('--by <seat>', 'JUD | OP | CLAUDE-OP | CEO (default ELANOUS_TRACK)').option('--reason <text>', 'why', 'demoted')
    .action((id: string, o: { to: string; by?: string; reason: string }) => {
      try {
        const a = agentMemory(id);
        if (!(BUTLER_LEVELS as readonly string[]).includes(o.to) || o.to === 'live') throw new Error('--to L1 | shadow | off (promote for live)');
        a.mem.setLevel(o.to as ButlerLevel, byOf(o.by), o.reason);
        console.log(`${a.name} → ${o.to}`);
      } catch (e) { console.error(`loop demote: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  loop.command('promote <id>').description('Back to live (body + voice)').option('--by <seat>').option('--reason <text>', 'why', 'promoted')
    .action((id: string, o: { by?: string; reason: string }) => {
      try { const a = agentMemory(id); a.mem.setLevel('live', byOf(o.by), o.reason); console.log(`${a.name} → live`); }
      catch (e) { console.error(`loop promote: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
