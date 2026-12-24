// `eln loop agent list` · `eln loop agent <id> card|status|tick|voice|memory|knowhow|lesson|level|policy` — the generic doors of
// every LOOP-AGENT v2 agent (내부 문서 `LOOP-AGENT`). memory/knowhow/lesson also work for the bespoke agents
// (judge-butler) because they share the home <stateRoot>/loop-agents/<id>/.
import { loopDirectoryId, organLabel } from './organ-id.js';
import { stageLabel } from '../org/stage-label.js';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { applyPolicyChange, CARD_ID_RE, cardsRoot, kpiLine, listCards, loadCard, policySeats, HQ_POLICY_SEATS, type AgentCard } from './card.js';
import { AGENT_LEVELS, addLesson, agentHome, decideLesson, fileAgentMemory, grepMemory, recall, type AgentLevel } from './memory.js';
import { BESPOKE_AGENTS, hasBody, loadBody, VOICE_DOORS } from './registry.js';
import { livePorts, liveStateRoot, refreshHome } from './live.js';
import { listedOf } from './tick-cli.js';
import { levelOf } from './runtime.js';
import { readStatusTick, statusKpiLine, statusStaleTickMin } from './status-kpi-line.js';
import { formatKstStamp } from '../tui/widgets/scenes/loop-agent-view.js';

interface AgentOpts { all?: boolean; today?: boolean; since?: string; json?: boolean; by?: string; grep?: string; reason?: string; title?: string; situation?: string; prescription?: string; measure?: string; kind?: string; text?: string; dryRun?: boolean }

const print = (v: unknown, json: boolean | undefined, text: string): void => console.log(json ? JSON.stringify(v) : text);
const byOf = (by?: string): string => { const who = (by ?? process.env.ELANOUS_TRACK ?? '').trim().toUpperCase(); if (!who) throw new Error('who? --by <L0 seat|OP|CLAUDE-OP|CEO>'); return who; };

function cardOrNull(id: string): AgentCard | null { try { return loadCard(id); } catch { return null; } }
function supervisorOf(id: string, card: AgentCard | null): string { return card?.supervisor ?? (id === 'judge-butler' ? 'JUD' : 'OP'); }
function mayDecide(id: string, card: AgentCard | null, by: string): boolean { return card ? policySeats(card).has(by) : new Set([supervisorOf(id, null), ...HQ_POLICY_SEATS]).has(by); }

/** ELS-LOOP-AGENT-CHAT: the live wiring of the chat layer (repo agent.yaml · the llm-accounts pack ⊕ live overlay). */
function liveChatDeps(id: string, card: AgentCard | null, stateRoot: string, now: Date): import('./chat-intents.js').ChatDeps {
  const root = cardsRoot(); const dir = join(root, id); const supervisor = supervisorOf(id, card);
  const { packPath, overlayPath } = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
  return {
    agent: id, mem: fileAgentMemory(stateRoot, id, supervisor), supervisor, now,
    approvers: card ? policySeats(card) : new Set([supervisor, ...HQ_POLICY_SEATS]),
    agentDir: existsSync(join(dir, 'agent.yaml')) ? dir : null, triggersDir: join(root, '..', 'triggers'),
    agentOverlay: (require('./v3/agent-overlay.js') as typeof import('./v3/agent-overlay.js')).agentOverlayPath(stateRoot, id),
    packPath: packPath(), overlayPath: overlayPath(),
    afterPolicyWrite: () => {
      const { selfCommand } = require('../els/channel-cli.js') as typeof import('../els/channel-cli.js');
      const [cmd, ...pre] = selfCommand();
      const r = spawnSync(cmd!, [...pre, 'loop', 'trigger', 'register', '--update'], { encoding: 'utf8', timeout: 60_000 });
      return { ok: r.status === 0, line: (r.status === 0 ? r.stdout : `${r.stderr || r.error?.message || `exit ${r.status}`}`).trim().split('\n').pop() ?? '' };
    },
  };
}

/** AGENT-POLICY-OVERLAY: every v3 policy of an agent with its layer (null = no agent.yaml). */
function agentPolicyLayers(id: string): { overlay: string | null; rows: Array<{ key: string; value: number; shipped: number | null; layer: 'agent.yaml' | 'overlay' }>; warnings: string[] } | null {
  const { lintAgentDir } = require('./v3/agent-yaml.js') as typeof import('./v3/agent-yaml.js');
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const { shippedPolicy } = require('./v3/agent-overlay.js') as typeof import('./v3/agent-overlay.js');
  const root = cardsRoot(); const dir = join(root, id);
  if (!existsSync(join(dir, 'agent.yaml'))) return null;
  const r = lintAgentDir(dir, { triggersDir: join(root, '..', 'triggers') });
  const text = readFileSync(join(dir, 'agent.yaml'), 'utf8');
  const keys = new Set(r.overlay?.keys ?? []);
  return { overlay: r.overlay?.path ?? null, warnings: r.warnings.filter(w => w.startsWith('overlay')),
    rows: Object.entries(r.compiled?.policies ?? {}).map(([key, value]) => ({ key, value, shipped: shippedPolicy(text, key), layer: keys.has(key) ? 'overlay' as const : 'agent.yaml' as const })) };
}

/** A bespoke agent's own voice door (judge-butler · guardian): the same one JSON line in, the last reply line out. */
function voiceDoor(argv: readonly string[], input: import('./channel.js').LoopVoiceInput): { text: string; evidence: readonly string[]; actions: readonly string[] } {
  const { selfCommand } = require('../els/channel-cli.js') as typeof import('../els/channel-cli.js');
  const { parseVoiceReply } = require('../els/loop-voice.js') as typeof import('../els/loop-voice.js');
  const [cmd, ...pre] = selfCommand();
  const r = spawnSync(cmd!, [...pre, ...argv], { input: `${JSON.stringify(input)}\n`, encoding: 'utf8', timeout: 100_000, maxBuffer: 4 * 1024 * 1024 });
  const reply = parseVoiceReply(r.stdout ?? '');
  if (!reply) throw new Error(`${argv.join(' ')}: ${r.error?.message ?? (r.stderr || `exit ${r.status} · no reply line`).trim().split('\n').pop()}`);
  return { text: reply.text, evidence: reply.evidence ?? [], actions: reply.actions ?? [] };
}

/** Read-only recall across every agent home (for `eln self recall` and `eln loop agent list --grep`). */
export function loopAgentRecall(query: string, limit = 8, stateRoot = liveStateRoot(), repoCards: string | null = (() => { try { return (require('./card.js') as typeof import('./card.js')).cardsRoot(); } catch { return null; } })()): Array<{ agent: string; where: string; at: string; text: string; score: number }> {
  const dir = join(stateRoot, 'loop-agents');
  const homes = existsSync(dir) ? readdirSync(dir).filter(id => CARD_ID_RE.test(id)) : [];
  const out: Array<{ agent: string; where: string; at: string; text: string; score: number }> = [];
  for (const id of homes) {
    try { for (const h of grepMemory(fileAgentMemory(stateRoot, id, 'OP'), query, limit)) out.push({ agent: id, ...h }); } catch { /* skip a broken home */ }
  }
  // LOOP-TAB-PARITY ⑥: an agent the repo declares but that has no seeded home yet — its repo knowhow pack (K-ids) is searched too
  if (repoCards && existsSync(repoCards)) {
    const { grepKnowhowText } = require('./memory.js') as typeof import('./memory.js');
    for (const id of readdirSync(repoCards).filter(x => CARD_ID_RE.test(x) && !homes.includes(x))) {
      try { const f = join(repoCards, id, 'knowhow.md'); if (existsSync(f)) for (const h of grepKnowhowText(id, (require('node:fs') as typeof import('node:fs')).readFileSync(f, 'utf8'), query, limit)) out.push({ agent: id, ...h }); } catch { /* skip */ }
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** `eln loop agent <id> retro` window when the agent.yaml names none (the retro hook's own default cadence). */
const DEFAULT_RETRO_H = 6; // 출처: 대표 11-27 «회고» 기본 6시간 (LOOP-AGENT-V3-SMART-2 policy retro_every_h 기본값)

async function agentVerb(id: string, verb: string, args: string[], o: AgentOpts): Promise<void> {
  id = loopDirectoryId(id);
  if (!CARD_ID_RE.test(id)) throw new Error(`bad loop agent id ${id}`);
  const stateRoot = liveStateRoot();
  const card = cardOrNull(id);
  const mem = fileAgentMemory(stateRoot, id, supervisorOf(id, card));
  const now = new Date();
  const needCard = (): AgentCard => { if (!card) throw new Error(`${id}: no v2 card graphs/loop-agents/${id}/goal.yaml${BESPOKE_AGENTS[id] ? ` — bespoke agent: ${BESPOKE_AGENTS[id]}` : ''}`); return card; };
  switch (verb) {
    case 'card': {
      const c = needCard(); refreshHome(mem, id, c);
      print(c, o.json, `${join(agentHome(stateRoot, id), 'card.md')}\n${(await import('./live.js')).renderCardMd(c)}`); return;
    }
    case 'status': {
      const c = card; const s = mem.readState(); const lvl = c ? levelOf(c, mem) : mem.level(); const pol = mem.policy();
      const lessons = mem.lessons(); const kh = mem.knowhow();
      // JUDGE-BUTLER-V3-LISTED: an agent.yaml without a v2 card (judge-butler · land-steward · guardian) reads its KPIs from its tick file (kpis[].from)
      const v3 = c ? null : await listedOf(id, stateRoot);
      // TM-STATUS-FLOW-BREACH-LINE: a v3 flow verdict (last-tick.json) leads the line · «위반 시작» only under a breach in force
      const kl = statusKpiLine({ cardLine: c ? kpiLine(c.kpi, s.lastKpi) : v3?.kpi ?? null, lastKpi: s.lastKpi, kpiOk: s.kpiOk ?? v3?.kpiOk ?? null, breachSince: s.breachSince,
        lastTickAt: s.lastTickAt ?? v3?.lastTickAt ?? null, history: s.kpiHistory.map(h => h.v), tick: readStatusTick(agentHome(stateRoot, id)), nowMs: now.getTime(), staleTickMin: statusStaleTickMin() });
      const k = { id, level: lvl, lastTickAt: s.lastTickAt ?? v3?.lastTickAt ?? null, ticks: s.ticks, kpi: s.lastKpi, kpiOk: kl.kpiOk, breachSince: kl.breachSince, kpiLine: kl.kpiLine, ...(v3 ? { kpis: v3.kpis, runtime: 'v3', supervisor: v3.supervisor, node: v3.body } : {}),
        lessons: { active: lessons.filter(l => l.status === 'active').length, candidate: lessons.filter(l => l.status === 'candidate').length }, knowhow: { items: kh.items.length, version: kh.meta.version }, policy: pol, body: hasBody(id), bespoke: BESPOKE_AGENTS[id] ?? null };
      const recent = mem.cases(10);
      // LOOP-VOICE-MODEL: the voice chain (agent.yaml voice.model ⊕ uses.yaml loop-voice) and the model the last voice turn used
      const rl = await import('./role-llm.js');
      const { DEFAULT_LLM } = await import('../kit/resource-facts/defaults.js');
      const vpick = rl.agentVoiceSteps(id, c?.voice.model ?? null, rl.loopVoicePolicy());
      const vnamed = rl.voiceRouteChain(null, vpick.steps, DEFAULT_LLM.routes);
      const vchain = rl.loopVoicePolicy().declaredChainOnly?.includes(id.toLowerCase()) ? rl.subscriptionSteps(vnamed, DEFAULT_LLM.routes) : vnamed;
      const lastVoice = mem.cases(200).filter(r => r.kind === 'voice').pop() as { extra?: { model?: unknown } } | undefined;
      const voiceLine = `voice ${vpick.override ? `agent.yaml ${vpick.override}` : 'policy'}${vpick.grade ? ` · grade ${vpick.grade}` : ''} · chain ${vchain.map(v => `${v.id}(${v.model})`).join(' → ') || 'role default'} · last used ${typeof lastVoice?.extra?.model === 'string' ? lastVoice.extra.model : '—'}`;
      print({ ...k, voice: { override: vpick.override, grade: vpick.grade, chain: vchain.map(v => v.id), lastUsed: typeof lastVoice?.extra?.model === 'string' ? lastVoice.extra.model : null }, recent }, o.json, [`${stageLabel(id, c?.name ?? v3?.name ?? id)} (${id}) · level ${lvl.level} (by ${lvl.by} ${lvl.at}) · last tick ${k.lastTickAt ?? '—'} · ticks ${s.ticks} · body ${hasBody(id) ? 'yes' : v3 ? `v3 ${v3.body} · L0 ${stageLabel(v3.supervisor)}` : BESPOKE_AGENTS[id] ? `bespoke (${BESPOKE_AGENTS[id]})` : 'none'}`,
        kl.line,
        ...(id === 'guardian' ? (await import('../kit/elan-ledger/knob.js')).frozenKnobLines(stateRoot, 'GUARDIAN', now) : []),
        voiceLine,
        `lessons active ${k.lessons.active} · candidate ${k.lessons.candidate} · knowhow ${k.knowhow.items} items v${k.knowhow.version}${pol.focus ? ` · focus «${pol.focus}»` : ''}${Object.keys(pol.values).length ? ` · policy ${JSON.stringify(pol.values)}` : ''}${pol.disabled.length ? ` · disabled ${pol.disabled.join(',')}` : ''}`,
        ...recent.map(r => `  ${formatKstStamp(r.at)} ${r.kind} ${r.subject} — ${r.why.slice(0, 110)}`)].join('\n'));
      return;
    }
    case 'tick': {
      // ORGAN-TARGET-FROM-PHASE-LEDGER r1d: the command body is runCoordinatorTickCli (src/loop-agent/tick-cli.ts · live ports by
      // default) — the scene runs the same function on a temp stateRoot with stub outside ports.
      await (await import('./tick-cli.js')).runCoordinatorTickCli({ id, json: o.json }, { stateRoot, now, loadCard: () => card });
      return;
    }
    case 'voice': {
      let reply: { text: string; evidence: readonly string[]; actions: readonly string[] };
      try {
        const ch = await import('./channel.js');
        // `--text "<말>"` = a person at the terminal (CEO 11-27 live test: the door read stdin only → empty stdin → «JSON Parse
        // error: Unexpected EOF»). Without --text the els channel adapter pipes one #40331 JSON line on stdin.
        let input: import('./channel.js').LoopVoiceInput;
        if (o.text?.trim()) input = { loop: id, from: { role: 'seat', seat: (o.by ?? process.env.ELANOUS_TRACK ?? 'CLI').trim().toUpperCase() || 'CLI' }, channel: 'cli', text: o.text.trim(), refs: [], messageId: `cli-${now.getTime()}` };
        else {
          const line = (process.stdin.isTTY ? '' : await Bun.stdin.text()).split('\n').map(l => l.trim()).find(Boolean) ?? '';
          if (!line) throw new Error('nothing to answer — --text "<말>" or one JSON line on stdin {loop, from, channel, text, refs, messageId}');
          input = ch.parseLoopVoiceInput(line, id);
        }
        if (!card && !VOICE_DOORS[id] && !existsSync(agentHome(stateRoot, id)) && !existsSync(join(cardsRoot(), id))) throw new Error(`no loop agent ${id} (eln loop agent list)`);
        // ELS-LOOP-AGENT-CHAT: 기억해 · 정책 · 팩 · 승인/거절 · 왜 실패 — the same deterministic layer for every loop agent.
        const chat = await import('./chat-intents.js');
        const handled = chat.handleChat(input, liveChatDeps(id, card, stateRoot, now));
        if (handled) reply = handled;
        else if (card && hasBody(id)) {
          const { voiceAgent } = await import('./runtime.js');
          const ports = livePorts(card, { stateRoot });
          const def = (await import('./v3/supervisor.js')).supervisorDef(card);
          try { reply = ch.toLoopVoiceReply(await voiceAgent({ card: def.card, body: await loadBody(id, { stateRoot, card: def.card }), ports, now, ...(def.policies ? { policies: def.policies } : {}), ...(def.soul ? { soul: def.soul } : {}) }, ch.toVoiceMessage(input, now))); }
          finally { ports.close(); }
        } else if (VOICE_DOORS[id]) {
          // the door's own voice does not read the correction journal — hand it today's brief as context (data, not an order)
          const { journalBrief } = await import('./journal.js');
          const brief = journalBrief(mem.root, id, now).text.slice(0, 1_500);
          reply = voiceDoor(VOICE_DOORS[id]!, { ...input, text: `${input.text}\n\n[참고 · 오늘 교정 일지 — 사실 자료]\n${brief}` });
        }
        else {
          // no body and no door (land-steward …): facts only — the card, today's journal, what it knows.
          const { journalBrief } = await import('./journal.js');
          const brief = journalBrief(mem.root, id, now).text;
          const rc = recall(mem, input.text, now, { mark: false });
          reply = { text: [`[${card?.name ?? id}] ${card?.goal ?? ''}`.trim(), brief, ...(rc.knowhow.length ? [`아는 것: ${rc.knowhow.slice(0, 2).map(k => k.split('\n')[0]!.replace(/^##\s+/u, '')).join(' · ')}`] : []),
            `(몸 없는 루프 — 사실만 답한다 · 판단은 L0 ${supervisorOf(id, card)} · 바꾸려면 «정책:» «팩:» «기억해:»)`].join('\n'), evidence: [`journal:${id}`], actions: [] };
        }
      } catch (e) { reply = { text: `[${id}] 목소리 실패 — ${e instanceof Error ? e.message : String(e)} · L0 ${supervisorOf(id, card)} 에 직접`, evidence: [], actions: [] }; process.exitCode = 1; }
      process.stdout.write(`${JSON.stringify(reply)}\n`);
      return;
    }
    case 'retro': {
      // LOOP-AGENT-V3-SMART-2 «회고» on demand: `eln loop agent <id> retro [--since 6h]` — journal ⊕ KPI window → one entry (any agent
      // with a memory home · the window = agent.yaml retro_every_h, else 6 h) · `retro ls` = the latest entries.
      const { lintAgentDir } = await import('./v3/agent-yaml.js');
      const { readRetros, retroLine } = await import('./v3/smart.js');
      if (args[0] === 'ls') { const rs = readRetros(mem.root, 5); print(rs, o.json, rs.map(retroLine).join('\n') || `${id}: 회고 없음 — eln loop agent ${id} retro`); return; }
      const lint = lintAgentDir(join((await import('./card.js')).cardsRoot(), id));
      const comp = lint.compiled;
      const pol = comp?.policies.retro_every_h;
      const windowH = o.since && /^\d+h$/u.test(o.since) ? Number(o.since.slice(0, -1)) : typeof pol === 'number' && pol > 0 ? pol : DEFAULT_RETRO_H;
      const k = card?.kpi ?? (comp?.kpis[0] ? { name: comp.kpis[0].name, target: comp.kpis[0].target, dir: comp.kpis[0].dir, unit: comp.kpis[0].unit } : { name: 'kpi', target: 0, dir: 'at_most' as const, unit: '' });
      const { writeRetro } = await import('./runtime.js');
      const e = writeRetro({ memory: mem, card: { id, kpi: k, address: card?.address ?? id.toUpperCase(), supervisor: supervisorOf(id, card) }, actions: comp?.actions ?? [], now, windowH });
      print(e, o.json, retroLine(e)); return;
    }
    case 'inbox': {
      // LOOP-TAB-PARITY step 2 + COS-INBOX-BACKLOG: inspect own inbox, dispose backlog (`dispose [--dry-run]`), or undo a fold/disposition run.
      const p = await import('./own-inbox-pass.js');
      const oi = await import('./own-inbox.js');
      const { openLiveStore } = await import('./live.js');
      const a = p.ownInboxAgent(id, { address: card?.address ?? id.toUpperCase(), l0: supervisorOf(id, card) });
      const undoFile = join(agentHome(stateRoot, id), 'inbox-fold.jsonl');
      const disposeLedgerFile = join(agentHome(stateRoot, id), 'backlog-disposition.jsonl');
      const store = openLiveStore();
      try {
        if (args[0] === 'dispose') {
          const rep = oi.disposeInboxBacklog({
            address: a.address,
            aliases: a.aliases,
            store,
            now,
            dryRun: o.dryRun === true,
            ledgerFile: disposeLedgerFile,
            undoCommand: (run) => `eln loop agent ${id} inbox undo ${run}`,
          });
          if (!rep.ok || !rep.entry) throw new Error(rep.error ?? 'disposition failed');
          const e = rep.entry;
          print(rep, o.json, `${organLabel(a.address)}${e.dryRun ? ' [dry-run]' : ''} 처분 ${e.run} · 미읽음 ${e.beforeUnread}→${e.afterUnread} (상한 ${e.unreadCap}) · 처분 ${e.disposed.total} (정보성 ${e.disposed.infoAuto} · 목소리접힘 ${e.disposed.voiceFolded} · 만료 ${e.disposed.expired} · 같은꼴접기 ${e.disposed.foldedDuplicates} · 상한초과 ${e.disposed.capOverflow}) · 남김 ${e.kept.total} (요청 ${e.kept.requests} · ✋ ${e.kept.openHands} · 왕관 ${e.kept.crown}) · 삭제 0${e.undoCommand ? ` · 되돌리기: ${e.undoCommand}` : ''}`);
          return;
        }
        if (args[0] === 'undo') {
          const dispRuns = oi.readDispositionLedger(disposeLedgerFile);
          const foldRunList = p.foldRuns(undoFile);
          const run = args[1] ?? dispRuns.at(-1)?.run ?? foldRunList.at(-1)?.run;
          if (!run) throw new Error(`${id}: no fold or disposition run to undo (${undoFile})`);
          const du = oi.undoInboxDisposition(store, run);
          if (du.receipts > 0 || du.acks > 0) {
            print({ run, kind: 'disposition', ...du }, o.json, `${id} disposition ${run} 되돌림 · 영수 ${du.receipts}행 · ack ${du.acks}행 삭제`);
            return;
          }
          const r = p.undoBacklogFold(store, run);
          print({ run, kind: 'fold', ...r }, o.json, `${id} fold ${run} 되돌림 · 영수 ${r.receipts}행 · ack ${r.acks}행 삭제 · 보낸 정리 우편 ${r.notes.length}통은 남음(${r.notes.map(n => `#${n}`).join(' ') || '없음'})`);
          return;
        }
        const pending = oi.pendingOwnMail(store, a.address, now.getTime(), 40);
        const backlog = p.backlogRows(store, [a.address, ...a.aliases], now.getTime(), 100_000);
        const unreadTotal = oi.unackedInboxCount(store, [a.address, ...a.aliases]);
        const runs = p.foldRuns(undoFile);
        const dispRuns = oi.readDispositionLedger(disposeLedgerFile);
        const v = { agent: id, address: a.address, aliases: a.aliases, l0: a.l0, space: a.space, unreadTotal, pending: pending.map(m => m.id), backlog: { total: backlog.length, info: backlog.filter(b => !b.question && !b.answered).length, answered: backlog.filter(b => b.answered).length, questions: backlog.filter(b => b.question && !b.answered).length }, runs, dispositions: dispRuns.slice(-5).map(r => ({ run: r.run, at: r.at, beforeUnread: r.beforeUnread, afterUnread: r.afterUnread, disposed: r.disposed.total })) };
        print(v, o.json, [`${organLabel(a.address)}${a.aliases.length ? ` (옛 ${a.aliases.join(',')})` : ''} · L0 ${a.l0} · 공간 ${a.space} · 총 미읽음 ${unreadTotal} · 답할 우편 ${pending.length}${pending.length ? ` (${pending.slice(0, 8).map(id2 => `#${id2}`).join(' ')})` : ''}`,
          `창 밖 미읽음 ${v.backlog.total} = 정보성 ${v.backlog.info} · 답한 것 ${v.backlog.answered} · 질문 ${v.backlog.questions} — 다음 틱이 ≤${p.OWN_FOLD_MAX_PER_TICK} 접는다`,
          ...dispRuns.slice(-5).map(r => `  dispose ${r.run} ${r.at.slice(0, 16)} ${r.beforeUnread}→${r.afterUnread} (처분 ${r.disposed.total}) — 되돌리기: eln loop agent ${id} inbox undo ${r.run}`),
          ...runs.slice(-5).map(r => `  fold ${r.run} ${r.at.slice(0, 16)} seen ${r.seen} — 되돌리기: eln loop agent ${id} inbox undo ${r.run}`)].join('\n'));
      } finally { store.close(); }
      return;
    }
    case 'memory': {
      refreshHome(mem, id, card);
      if (o.grep) { const hits = grepMemory(mem, o.grep, 20); print(hits, o.json, hits.map(h => `${h.where}\t${h.at.slice(0, 16)}\t${h.text}`).join('\n') || `«${o.grep}» 없음`); return; }
      const r = recall(mem, args.join(' ') || `${card?.goal ?? ''} ${card?.subject ?? ''}`, now, { mark: false });
      print(r, o.json, `${r.text || '(기억 없음)'}\n— recall ${r.chars} chars · knowhow ${r.knowhow.length} · lessons ${r.lessons.length} · cases ${r.cases}`);
      return;
    }
    case 'knowhow': {
      refreshHome(mem, id, card);
      const sub = args[0] ?? 'ls';
      const kh = mem.knowhow();
      if (sub === 'ls') { print({ meta: kh.meta, items: kh.items.map(i => ({ head: i.text.split('\n')[0], kind: i.kind, status: i.status })) }, o.json, [`knowhow v${kh.meta.version} · ${kh.items.length} items (${join(agentHome(stateRoot, id), 'knowhow')})`, ...kh.items.map(i => `  [${i.kind}·${i.status || '?'}] ${i.text.split('\n')[0]!.replace(/^##\s+/u, '')}`)].join('\n')); return; }
      if (sub === 'show') { const want = String(args[1] ?? '').toUpperCase(); const it = kh.items.find(i => i.text.toUpperCase().startsWith(`## ${want}`)); if (!it) throw new Error(`${want}: 없는 항목`); print(it, o.json, it.text); return; }
      if (sub === 'add') {
        const by = byOf(o.by);
        if (!mayDecide(id, card, by)) throw new Error(`${by} 는 ${id} 의 L0·HQ 가 아니다`);
        if (!o.title || !o.situation || !o.prescription) throw new Error('knowhow add needs --title --situation --prescription [--measure --kind]');
        const kid = mem.addKnowhow({ title: o.title, situation: o.situation, prescription: o.prescription, ...(o.measure ? { measure: o.measure } : {}), ...(o.kind ? { kind: o.kind } : {}) }, by, now);
        mem.appendCase({ at: now.toISOString(), kind: 'knowhow', subject: kid, why: o.title, decidedBy: by, supervisedBy: supervisorOf(id, card) });
        console.log(`${kid} 추가 (v${mem.knowhow().meta.version})`); return;
      }
      throw new Error('knowhow ls | show <K-id> | add');
    }
    case 'lesson': {
      const sub = args[0] ?? 'ls';
      if (sub === 'ls') { const rows = mem.lessons(); print(rows, o.json, rows.map(l => `${l.id}\t${l.status}\t${l.from}\thits ${l.hits}\t${l.text.slice(0, 120)}`).join('\n') || '교훈 없음'); return; }
      const by = byOf(o.by);
      if (!mayDecide(id, card, by)) throw new Error(`${by} 는 ${id} 의 L0·HQ 가 아니다`);
      if (sub === 'approve' || sub === 'reject') {
        const l = decideLesson(mem, String(args[1] ?? ''), sub === 'approve', by, now, { retainApproved: id === 'steward-mail' });
        if (!l) throw new Error(`${args[1]}: 후보 교훈 아님`);
        mem.appendCase({ at: now.toISOString(), kind: 'lesson', subject: l.id, why: `${l.status} by ${by}`, decidedBy: by, supervisedBy: supervisorOf(id, card) });
        console.log(`${l.id} → ${l.status}`); return;
      }
      if (sub === 'add') { if (!o.text) throw new Error('--text'); const l = addLesson(mem, o.text, 'cli', by, now); mem.appendCase({ at: now.toISOString(), kind: 'lesson', subject: l.id, why: l.text, decidedBy: by, supervisedBy: supervisorOf(id, card) }); console.log(`${l.id} 기록`); return; }
      throw new Error('lesson ls | approve <L-id> | reject <L-id> | add --text');
    }
    case 'level': {
      const to = String(args[0] ?? '');
      if (!(AGENT_LEVELS as readonly string[]).includes(to)) throw new Error(`level ${AGENT_LEVELS.join('|')}`);
      if (id === 'judge-butler') throw new Error('judge-butler: eln loop demote|promote judge-butler');
      const by = byOf(o.by);
      if (!mayDecide(id, card, by)) throw new Error(`${by} 는 ${id} 의 L0·HQ 가 아니다`);
      // CORE-ELAN-DUTY-SLA-RECOVERY promotion gate: going live needs the homeostasis contract (duties ⊕ SLA ⊕ ladder) — an agent
      // already live is never demoted by this (the gate report only warns about it · eln loop homeostasis gate).
      if (to === 'live' && mem.level().level !== 'live') {
        const { promotionGate } = await import('../kit/homeostasis/gate.js');
        const g = promotionGate(id);
        if (!g.ok) throw new Error(`${id}: 승격 거부 — ${g.why} (eln loop homeostasis gate ${id})`);
      }
      mem.setLevel(to as AgentLevel, by, o.reason ?? 'cli', now); console.log(`${id} → ${to}`); return;
    }
    case 'policy': {
      if (!args.length) {
        // v2 conversation knobs ⊕ (AGENT-POLICY-OVERLAY) the v3 policies with their layer: [agent.yaml] shipped · [overlay] live
        const v3 = agentPolicyLayers(id);
        print({ ...mem.policy(), ...(v3 ? { agentYaml: v3 } : {}) }, o.json, [JSON.stringify(mem.policy()),
          ...(v3 ? [`agent.yaml policies${v3.overlay ? ` ⊕ overlay ${v3.overlay}` : ''}:`, ...v3.rows.map(r => `  ${r.key} = ${r.value} [${r.layer}]${r.layer === 'overlay' ? ` (설치본 ${r.shipped})` : ''}`), ...v3.warnings.map(w => `  ⚠ ${w}`)] : [])].join('\n'));
        return;
      }
      const c = needCard();
      const by = byOf(o.by);
      if (!policySeats(c).has(by)) throw new Error(`${by} 는 ${id} 의 L0·HQ 가 아니다`);
      const raw = args.slice(1).join(' ');
      const value: unknown = /^-?\d+(\.\d+)?$/u.test(raw) ? Number(raw) : args[0] === 'rights.disable' || args[0] === 'rights.enable' ? raw.split(',') : raw;
      const r = applyPolicyChange(c, mem.policy(), args[0]!, value);
      if (!r.ok) throw new Error(r.why);
      mem.writePolicy(r.policy);
      mem.appendCase({ at: now.toISOString(), kind: 'policy', subject: args[0]!, why: `${JSON.stringify(value)} · ${o.reason ?? 'cli'}`, decidedBy: by, supervisedBy: c.supervisor });
      console.log(`${id} policy ${args[0]} = ${JSON.stringify(value)}`); return;
    }
    case 'overlay': {
      // AGENT-POLICY-OVERLAY: show (the file) · diff (shipped → live, what a repo PR would carry) · rm <key> (the undo)
      const sub = args[0] ?? 'show';
      const { agentOverlayPath, overlayTextWith, readAgentOverlay, writeAgentOverlay } = await import('./v3/agent-overlay.js');
      const path = agentOverlayPath(stateRoot, id);
      const v3 = agentPolicyLayers(id);
      if (sub === 'show') { const { readFileSync } = await import('node:fs'); print({ path, overlay: readAgentOverlay(path) }, o.json, existsSync(path) ? `${path}\n${readFileSync(path, 'utf8')}` : `${path}\n(오버레이 없음 — 설치본 agent.yaml 만)`); return; }
      if (sub === 'diff') {
        const rows = (v3?.rows ?? []).filter(r => r.layer === 'overlay');
        print(rows, o.json, rows.length ? [`graphs/loop-agents/${id}/agent.yaml policies — 설치본 → 라이브 오버레이 (${path})`, ...rows.map(r => `-  ${r.key}: ${r.shipped}\n+  ${r.key}: ${r.value}`)].join('\n') : '(차이 없음)');
        return;
      }
      if (sub === 'rm') {
        const key = String(args[1] ?? '');
        const by = byOf(o.by);
        if (!mayDecide(id, card, by)) throw new Error(`${by} 는 ${id} 의 L0·HQ 가 아니다`);
        const cur = readAgentOverlay(path);
        if (!(key in cur.policies)) throw new Error(`${key}: 오버레이에 없다`);
        writeAgentOverlay(path, overlayTextWith(path, key, undefined));
        const { appendJournal } = await import('./journal.js');
        const row = v3?.rows.find(r => r.key === key);
        appendJournal(mem.root, [{ v: 1, at: now.toISOString(), agent: id, status: 'acted', action: 'overlay-rm', target: `policies.${key}`, what: `오버레이에서 ${key} 제거 → 설치본 ${row?.shipped ?? '?'} [agent.yaml]`, why: o.reason ?? 'cli', before: String(cur.policies[key]), after: String(row?.shipped ?? ''), evidence: [`file:${path}`], undo: `정책: ${key} ${row?.shipped ?? '?'} → ${cur.policies[key]}`, source: 'voice', by }]);
        mem.appendCase({ at: now.toISOString(), kind: 'policy', subject: `overlay-rm:${key}`, why: `${cur.policies[key]} → shipped · ${o.reason ?? 'cli'}`, decidedBy: by, supervisedBy: supervisorOf(id, card) });
        console.log(`${id} overlay: ${key} 제거 → 설치본 ${row?.shipped ?? '?'} (eln loop trigger register --update 로 반영)`); return;
      }
      throw new Error('overlay show | diff | rm <key>');
    }
    case 'proposal': {
      const c = needCard();
      const {
        decideEvolutionProposal,
        fileEvolutionProposalStore,
        measureActiveProposals,
        PROPOSAL_INBOX_VERBS,
      } = await import('./v3/evolution-patterns.js');
      const store = fileEvolutionProposalStore(agentHome(stateRoot, id));
      const sub = args[0] ?? 'ls';
      if (sub === 'ls') {
        const rows = store.list();
        print(
          rows,
          o.json,
          rows
            .map(
              (p) =>
                `${p.id}\t${p.status}\tverify:${p.verification.status}\t${p.overlay.key}=${JSON.stringify(p.overlay.value)}\t${p.title.slice(0, 80)}`,
            )
            .join('\n') || '진화 제안 카드 없음',
        );
        return;
      }
      if (sub === 'measure') {
        const st = mem.readState();
        const kpis: Record<string, number | null> = { [c.kpi.name]: st.lastKpi };
        const res = measureActiveProposals(store, mem, c, kpis, now);
        print(
          res,
          o.json,
          `proposal measure: evaluated=${res.evaluated} kept=${res.kept.length} rolledBack=${res.rolledBack.length} pending=${res.pending.length}`,
        );
        return;
      }
      if ((PROPOSAL_INBOX_VERBS as readonly string[]).includes(sub)) {
        const pid = String(args[1] ?? '');
        if (!pid) throw new Error(`proposal ${sub} <EP-id>`);
        const by = byOf(o.by);
        if (!policySeats(c).has(by)) throw new Error(`${by} 는 ${id} 의 L0·HQ 가 아니다`);
        let res;
        if (sub === 'approve') {
          res = decideEvolutionProposal(store, mem, c, pid, { verb: 'approve', by, ...(o.reason ? { note: o.reason } : {}) }, now);
        } else if (sub === 'ignore') {
          res = decideEvolutionProposal(store, mem, c, pid, { verb: 'ignore', by, ...(o.reason ? { note: o.reason } : {}) }, now);
        } else if (sub === 'reply') {
          if (!o.text) throw new Error('proposal reply <EP-id> --text <message>');
          res = decideEvolutionProposal(store, mem, c, pid, { verb: 'reply', by, replyText: o.text }, now);
        } else {
          const key = args[2];
          const rawVal = args.slice(3).join(' ');
          const value: unknown = /^-?\d+(\.\d+)?$/u.test(rawVal) ? Number(rawVal) : rawVal;
          res = decideEvolutionProposal(
            store,
            mem,
            c,
            pid,
            {
              verb: 'edit',
              by,
              ...(key ? { overlay: { key, value } } : {}),
              ...(o.reason ? { note: o.reason } : {}),
            },
            now,
          );
        }
        if (!res.ok) throw new Error(res.why);
        print(res.proposal, o.json, `${res.proposal.id} → ${res.proposal.status}`);
        return;
      }
      throw new Error('proposal ls | measure | approve|edit|reply|ignore <EP-id>');
    }
    default: throw new Error(`unknown verb ${verb} — card|status|tick|voice|memory|knowhow|lesson|level|policy|overlay|proposal`);
  }
}

/** `eln loop agent journal <id> [--since] [--json]` · `eln loop agent journal --all --today` (SUPERVISOR-CORRECTION-JOURNAL). */
async function journalCmd(target: string | undefined, o: AgentOpts): Promise<void> {
  const j = await import('./journal.js');
  const policy = j.readJournalPolicy(); const stateRoot = liveStateRoot(); const now = new Date();
  const sinceMs = j.parseSince(o.today ? 'today' : o.since, now, policy.tz);
  if (o.all || !target) {
    const sums = j.journalAgents(stateRoot).map(a => j.summarize(a, j.readJournal(agentHome(stateRoot, a), sinceMs, now.getTime(), policy), policy.top));
    const kpi = j.journalKpi(sums, now.getTime() - sinceMs, policy);
    const tot = { acted: sums.reduce((n, s) => n + s.acted, 0), failed: sums.reduce((n, s) => n + s.failed, 0), refused: sums.reduce((n, s) => n + s.refused, 0) };
    print({ since: new Date(sinceMs).toISOString(), until: now.toISOString(), total: tot, kpi, agents: sums }, o.json,
      [`감독 교정 일지 · ${new Date(sinceMs).toISOString().slice(0, 16)}Z~ · 행동 ${tot.acted} · 실패 ${tot.failed} · 거절 ${tot.refused} · ${kpi.line}`,
        'agent\t행동\t실패\t거절\ttop', ...sums.map(s => `${stageLabel(s.agent)}\t${s.acted}\t${s.failed}\t${s.refused}\t${j.topLine(s) || '-'}`),
        ...(sums.length ? [] : ['(일지 없음 — 아직 교정한 감독이 없다)'])].join('\n'));
    return;
  }
  if (!CARD_ID_RE.test(target)) throw new Error(`bad loop agent id ${target}`);
  const rows = j.readJournal(agentHome(stateRoot, target), sinceMs, now.getTime(), policy);
  const sum = j.summarize(target, rows, policy.top);
  print({ agent: target, since: new Date(sinceMs).toISOString(), summary: sum, rows }, o.json,
    [`${stageLabel(target)} 교정 일지 · ${new Date(sinceMs).toISOString().slice(0, 16)}Z~ · ${j.countsLine(sum)}${sum.top.length ? ` — ${j.topLine(sum)}` : ''}`,
      ...rows.map(r => `  ${r.at.slice(5, 16)} ${r.status}\t${r.action}:${r.target} — ${r.what.slice(0, 110)}${r.before || r.after ? ` · ${r.before ?? '?'} → ${r.after ?? '?'}` : ''}${r.undo ? ` · undo: ${r.undo.slice(0, 80)}` : ''}${r.evidence.length ? ` · ${r.evidence.slice(0, 3).join(' ')}` : ''}`),
      ...(rows.length ? [] : ['  (이 창에 교정 없음)'])].join('\n'));
}

/** TICK-ENDS-WITH-ITS-REPORT: a finished command leaves no idle brain worker. The pool keeps one ten minutes for a next turn, and a live
 *  child keeps this process up: 12-22 DSP wrote its report after five minutes and was then killed at ten, counted as failed. */
async function releaseBrains(): Promise<void> {
  try { await (await import('../llm/acp-llm/route.js')).disposeAcpBrainPools(); } catch { /* the exit hook reaps what is left */ }
}

export function registerAgentCommands(loop: Command): void {
  // LOOP-AGENT-DEMOTE: the one door of every demoted graph body (graphs/triggers/<graph>.yaml body: · src/loop-agent/v3/graph-body.ts)
  loop.command('body <graph> [verb]')
    .description('Demoted loop graph body (LOOP-AGENT-DEMOTE · no identity): `tick` runs observe → act → judge → finish under the graph body: numbers · `show` prints the body and its owner supervisor')
    .option('--json')
    .action(async (graph: string, verb: string | undefined, o: { json?: boolean }) => {
      try {
        const gbm = await import('./v3/graph-body.js');
        if ((verb ?? 'show') === 'show') {
          const gb = gbm.readGraphBody(graph);
          print({ graphId: gb.graphId, kind: gb.kind, owner: gb.owner, id: gb.card.id, supervisor: gb.card.supervisor, kpi: gb.card.kpi, policies: gb.card.policies ?? {} }, o.json,
            `${gb.graphId} · body ${gb.kind} · supervised by loop:${gb.owner.agent}@${gb.owner.version} · escalation seat ${gb.card.supervisor} · KPI ${gb.card.kpi.name} ${gb.card.kpi.dir} ${gb.card.kpi.target}`);
          return;
        }
        if (verb !== 'tick') throw new Error(`unknown verb ${verb} — show|tick`);
        const { report: r } = await gbm.graphBodyTick(graph);
        print(r, o.json, `${graph} ${r.level} · ${r.kpiLine} · 대상 ${r.subjects} · 행동 ${r.acted.length}/${r.planned}${r.failed.length ? ` · 실패 ${r.failed.join(',')}` : ''}${r.breach ? ` · breach ${r.breach}` : ''}${r.escalated ? ' · → owner' : ''}${r.error ? ` · error ${r.error}` : ''}`);
        if (r.error) process.exitCode = 1;
      } catch (e) { console.error(`loop body: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; } finally { await releaseBrains(); }
    });
  loop.command('scale-pass <agent>')
    .description('Lease and run the waiting capsules of one agent (its tick starts this by itself when agent.yaml has scale_outside_tick: 1)')
    .action(async (agent: string) => {
      try {
        const { liveStateRoot } = await import('./live.js');
        const { agentHome } = await import('./memory.js');
        const { runScalePass } = await import('./v3/scale-outside.js');
        const { liveScaleDispatch, scaleLine } = await import('./v3/scale-dispatch.js');
        const root = liveStateRoot();
        const r = await runScalePass(agentHome(root, agent), async () => { const d = await liveScaleDispatch(agent, root); return { leased: d.leased, line: scaleLine(d.status) }; });
        console.log(JSON.stringify(r));
        if ('error' in r && r.error) process.exitCode = 1;
      } catch (e) { console.error(`loop scale-pass: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; } finally { await releaseBrains(); }
    });
  loop.command('agent <id> [verb] [args...]')
    .description('LOOP-AGENT v2 (generic): `list` · `lint [<id>]` (v3 agent.yaml) · `gen [<id>]` (goal.yaml ← agent.yaml) · `room` (voices ⊕ ws:supervisors) · `journal <id> [--since 2h|ISO|today] | journal --all --today` (교정 일지 · rollup ⊕ KPI) · `<id> card|status|tick|voice|inbox [undo <run>]|retro [ls] [--since 6h]|memory [--grep q]|knowhow ls|show|add|lesson ls|approve|reject|add|level <l>|policy [key value]|overlay show|diff|rm <key>|proposal ls|measure|approve|edit|reply|ignore`')
    .option('--json').option('--all').option('--today').option('--since <when>').option('--by <seat>').option('--grep <q>').option('--reason <text>')
    .option('--title <t>').option('--situation <t>').option('--prescription <t>').option('--measure <cmd>').option('--kind <k>').option('--text <t>').option('--dry-run')
    .action(async (id: string, verb: string | undefined, args: string[], o: AgentOpts) => {
      try {
        if (id === 'room') {
          // SUPERVISOR-REVIVE 3/3: register every v2 voice (@loop:<id>) and let each introduce itself in ws:supervisors.
          const { openRoom, liveRoomDeps } = await import('./room.js');
          const r = await openRoom(liveRoomDeps());
          print(r, o.json, `ws:supervisors — voices ${r.registered.length} (${r.registered.join(', ')})${r.skipped.length ? ` · no body ${r.skipped.join(',')}` : ''} · intro ${r.spoken.length}${r.refused.length ? ` · refused ${r.refused.join(',')} (els server down?)` : ''} · open the room: els channel open ws:supervisors`);
          return;
        }
        if (id === 'lint') {
          // LOOP-AGENT-V3-YAML: `eln loop agent lint [<id>]` — agent.yaml schema · requires vs this install · portability · the
          // trigger shim (YAML-SUPERVISORS-RUNTIME: the wake lives only in agent.yaml) · goal.yaml = what agent.yaml generates.
          const { lintSupervisor } = await import('./v3/supervisor.js');
          const root = (await import('./card.js')).cardsRoot();
          const ids = verb ? [verb] : readdirSync(root).filter(n => existsSync(join(root, n, 'agent.yaml'))).sort();
          const rows = ids.map(a => { const r = lintSupervisor(a, root, { parity: true }); return { id: a, present: r.present, ok: r.ok, errors: r.errors, warnings: r.warnings, overlay: r.overlay ?? null }; });
          print(rows, o.json, rows.map(r => !r.present ? `${organLabel(r.id)}\t— no agent.yaml (v2 card only)` : [`${organLabel(r.id)}\t${r.ok ? 'ok' : 'REFUSED'}${r.overlay ? ` [overlay ${r.overlay.keys.join(',')}]` : ''}`, ...r.errors.map(e => `  ✘ ${e}`), ...r.warnings.map(w => `  ⚠ ${w}`)].join('\n')).join('\n') || 'no agent.yaml under graphs/loop-agents');
          if (rows.some(r => r.present && !r.ok) || (verb && !rows[0]?.present)) process.exitCode = 1;
          return;
        }
        if (id === 'gen') {
          // YAML-SUPERVISORS-RUNTIME: `eln loop agent gen [<id>]` — rewrite goal.yaml (the v2 fallback card) from agent.yaml.
          const { lintAgentDir } = await import('./v3/agent-yaml.js');
          const { genGoalYaml } = await import('./v3/card-gen.js');
          const { writeFileSync } = await import('node:fs');
          const root = (await import('./card.js')).cardsRoot();
          const ids = verb ? [verb] : readdirSync(root).filter(n => existsSync(join(root, n, 'agent.yaml'))).sort();
          const rows = ids.map(a => {
            const r = lintAgentDir(join(root, a), { triggersDir: join(root, '..', 'triggers'), overlayPath: false }); // goal.yaml = the shipped file
            if (!r.ok || !r.compiled) return { id: a, wrote: false, why: `agent.yaml refused: ${r.errors.slice(0, 2).join(' · ')}` };
            const text = genGoalYaml(r.compiled);
            if (text === null) return { id: a, wrote: false, why: 'no card: block (not a v2-shell supervisor)' };
            writeFileSync(join(root, a, 'goal.yaml'), text);
            return { id: a, wrote: true, why: 'goal.yaml generated' };
          });
          print(rows, o.json, rows.map(r => `${organLabel(r.id)}\t${r.wrote ? 'wrote' : 'skip'} — ${r.why}`).join('\n'));
          if (rows.some(r => !r.wrote && r.why.startsWith('agent.yaml refused'))) process.exitCode = 1;
          return;
        }
        if (id === 'journal') { await journalCmd(verb, o); return; }
        if (id === 'list') {
          const { cards, errors } = listCards();
          const rows = cards.map(c => { const m = fileAgentMemory(liveStateRoot(), c.id, c.supervisor); const s = m.readState(); return { id: c.id, name: c.name, address: c.address, supervisor: c.supervisor, kpi: kpiLine(c.kpi, s.lastKpi), level: levelOf(c, m).level, lastTickAt: s.lastTickAt, body: hasBody(c.id) }; });
          // JUDGE-BUTLER-V3-LISTED: every agent.yaml without a v2 card is a listed v3 agent (L0 by duty · level · last tick · KPI from kpis[].from)
          const { listedAgents } = await import('./v3/listed.js');
          const v3 = listedAgents({ cardsRoot: (await import('./card.js')).cardsRoot(), stateRoot: liveStateRoot(), skip: new Set(cards.map(c => c.id)) });
          const bespoke = Object.fromEntries(Object.entries(BESPOKE_AGENTS).filter(([k]) => !v3.agents.some(a => a.id === k)));
          print({ agents: [...rows, ...v3.agents], bespoke, errors: [...errors, ...v3.errors] }, o.json, ['id\tname\tL0\tlevel\tbody\tlast tick\tKPI', ...rows.map(r => `${r.id}\t${stageLabel(r.id, r.name)}\t${stageLabel(r.supervisor)}\t${r.level}\t${r.body ? 'yes' : BESPOKE_AGENTS[r.id] ? 'bespoke' : 'none'}\t${r.lastTickAt ?? '—'}\t${r.kpi}`),
            ...v3.agents.map(a => `${a.id}\t${stageLabel(a.id, a.name)}\t${stageLabel(a.supervisor)}\t${a.level}\tv3 ${a.body}\t${a.lastTickAt ?? '—'}\t${a.kpi}`),
            ...Object.entries(bespoke).map(([k, v]) => `${k}\t(bespoke)\t-\t-\t${v}`), ...[...errors, ...v3.errors].map(e => `⚠️ ${e}`)].join('\n'));
          return;
        }
        await agentVerb(id, verb ?? 'status', args, o);
      } catch (e) { console.error(`loop agent: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; } finally { await releaseBrains(); }
    });
}
