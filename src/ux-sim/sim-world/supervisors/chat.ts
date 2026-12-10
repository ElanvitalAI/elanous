// SIM-WORLD supervisors · ELS-LOOP-AGENT-CHAT (대표 11-27 21:4x «els 의 대화 라인을 루프 에이전트를 위해 업데이트 · 말을 통해서
// 정책 조정하고 물어보고 · 기억도 업데이트하고 도메인 팩도 바꾸고»). One scene on the REAL channel hub ⊕ the REAL chat
// layer (src/loop-agent/chat-intents.ts) ⊕ a COPY of the pre-demotion run-supervisor fixture and the real llm-accounts pack:
//   SUP-CHAT-LINE — a person in ws:supervisors:
//     ① «@run-supervisor 오늘 뭐 했어?» → one answer threaded under it (and ws:agent-run-supervisor without a mention)
//     ② «@run-supervisor 왜 실패했어?» → the journal's reason, and «원인 미기록 1건» for the old row without one
//     ③ «정책: stale_record_min 90 → 60» → diff card (lint ✓) → a hand pane's «승인» is refused → OP acks the card →
//        the live overlay <state>/loop-agents/run-supervisor/agent.overlay.yaml holds 60 · the shipped agent.yaml is
//        untouched · lint (shipped ⊕ overlay · parity on shipped) ok · trigger register --update once · journal chat-policy
//     ④ «기억해: … → …» → card → «승인» (no id: the channel's pending card) → one knowhow row · journal chat-remember
//     ⑤ «팩: providers.grok.weekly_cap_percent 70 → 60» → card → «승인 P-…» → overlay written · pack lint ok
//     ⑥ the same approval again → «이미 applied», nothing written twice.
// Only the outside is faked: the clock, the trigger re-register, and the ordinary voice (a journal brief, no LLM).
// Expectations are independent literals (rule 11).
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { createChannelHub, type ChannelCaller, type ChannelMessage, type LoopVoiceAdapter } from '../../../els/channel-log.js';
import { lintPack, mergeRaw } from '../../../kit/resource-facts/llm-accounts.js';
import { handleChat, type ChatDeps } from '../../../loop-agent/chat-intents.js';
import { appendJournal, journalBrief, readJournal } from '../../../loop-agent/journal.js';
import { appendJsonl, fileAgentMemory } from '../../../loop-agent/memory.js';
import { agentOverlayPath } from '../../../loop-agent/v3/agent-overlay.js';
import { lintSupervisor } from '../../../loop-agent/v3/supervisor.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { genGoalYaml } from '../../../loop-agent/v3/card-gen.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = join(import.meta.dir, '..', '..', '..', '..');
const T0 = Date.parse('2026-11-27T12:40:00Z'); // 21:40 KST
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const person: ChannelCaller = { role: 'operator', human: true };
const opPane: ChannelCaller = { role: 'op', pane: 'p-op', seat: 'OP' };
const handPane: ChannelCaller = { role: 'hand', pane: 'p7', seat: 'HAND-P7', workspaces: ['supervisors'] };

async function scene(ctx: SimWorldScenarioContext, seed: number): Promise<SimWorldScenarioOutcome> {
  const u = join(ctx.universeRoot, `chat-s${seed}`);
  const root = join(u, 'graphs', 'loop-agents'); mkdirSync(root, { recursive: true });
  cpSync(join(import.meta.dir, 'fixtures', 'run-supervisor'), join(root, 'run-supervisor'), { recursive: true });
  const fixtureDir = join(root, 'run-supervisor');
  const compiled = lintAgentDir(fixtureDir, { overlayPath: false }).compiled;
  const goal = compiled && genGoalYaml(compiled);
  if (!goal) throw new Error('run-supervisor fixture cannot generate goal.yaml');
  writeFileSync(join(fixtureDir, 'goal.yaml'), goal);
  const triggersDir = join(REPO, 'graphs', 'triggers');
  const packPath = join(u, 'llm-accounts.yaml');
  const pack = parseYaml(readFileSync(join(REPO, 'graphs', 'policies', 'llm', 'accounts.yaml'), 'utf8'));
  delete pack.claude; delete pack.agy; // these belong to the wider routing pack, not the accounts view
  pack.providers.grok.weekly_cap_percent = 70; // scenario baseline, isolated from the live policy
  writeFileSync(packPath, stringifyYaml(pack));
  const overlayPath = join(u, 'state', 'resource-facts', 'llm-accounts.yaml');
  const mem = fileAgentMemory(join(u, 'state'), 'run-supervisor', 'TC');
  const agentOverlay = agentOverlayPath(join(u, 'state'), 'run-supervisor');
  let t = T0;
  const now = (): number => (t += 61_000); // one minute per step: the per-sender rate never bites
  // the journal of today: one failure written now (reason recorded) and one old row without a reason
  appendJournal(mem.root, [{ v: 1, at: new Date(T0 - 3_600_000).toISOString(), agent: 'run-supervisor', status: 'failed', action: 'end-zombie-pregate', target: 'pregate:5f3b9d39cc3b-full',
    what: '5f3b9d39cc3b-full: pid 77987 명령줄이 pregate 런처가 아니다 — 손대지 않는다', why: 'pid 77987 @test-host 11435분 (상한 90)', before: null, after: null, evidence: [], undo: null, source: 'tick', by: 'RUN-SUPERVISOR' }]);
  appendJsonl(join(mem.root, 'journal', '2026-11-27.jsonl'), { v: 1, at: new Date(T0 - 1_800_000).toISOString(), agent: 'run-supervisor', status: 'failed', action: 'relaunch-pregate', target: 'pregate:ae837862f8b7-full', what: '', why: '', before: null, after: null, evidence: [], undo: null, source: 'tick', by: 'RUN-SUPERVISOR' });
  const registered: string[] = [];
  let pidN = seed * 16;
  const deps = (): ChatDeps => ({
    agent: 'run-supervisor', agentOverlay, mem, approvers: new Set(['TC', 'OP', 'CLAUDE-OP', 'CEO']), supervisor: 'TC', agentDir: join(root, 'run-supervisor'), triggersDir,
    packPath, overlayPath, afterPolicyWrite: (a) => { registered.push(a); return { ok: true, line: 'registered' }; }, now: new Date(t), newPid: () => `P-${(pidN++).toString(16).padStart(6, '0')}`,
  });
  const voice: LoopVoiceAdapter = async (i) => handleChat(i, deps()) ?? { text: journalBrief(mem.root, 'run-supervisor', new Date(t)).text, evidence: ['journal:run-supervisor'] };
  const hub = createChannelHub({ dir: join(u, 'els', 'channels'), now, loopVoice: (l) => (l === 'run-supervisor' ? voice : undefined) });
  const CH = 'ws:supervisors';
  const post = async (who: ChannelCaller, body: string, channel = CH): Promise<string> => {
    const r = await hub.apply({ action: 'post', channel, body }, who);
    if (r.exitCode !== 0) throw new Error(`post refused: ${r.message}`);
    await hub.idle();
    return (JSON.parse(r.message) as { id: string }).id;
  };
  const answerTo = async (id: string, channel = CH): Promise<ChannelMessage | undefined> =>
    (JSON.parse((await hub.apply({ action: 'read', channel, after: 0, limit: 200 }, opPane)).message) as { messages: ChannelMessage[] }).messages.find(m => m.replyTo === id);
  const pidOf = (m: ChannelMessage | undefined): string => m?.refs?.find(r => r.startsWith('proposal:'))?.slice('proposal:'.length) ?? '';
  const agentYaml = (): string => readFileSync(join(root, 'run-supervisor', 'agent.yaml'), 'utf8');
  const before = agentYaml();
  try {
    // ① a mention → one threaded answer · the agent's own channel needs no mention
    const q1 = await post(person, '@run-supervisor 오늘 뭐 했어?');
    const a1 = await answerTo(q1);
    if (a1?.from.seat !== 'loop:run-supervisor' || !a1.body.includes('교정 2건')) return fail('mention', `seed ${seed}: answer ${JSON.stringify(a1)}`);
    const q1b = await post(person, '부검 말고 너 — 실패 몇 건?', 'ws:agent-run-supervisor');
    const a1b = await answerTo(q1b, 'ws:agent-run-supervisor');
    if (a1b?.from.seat !== 'loop:run-supervisor') return fail('agent-channel', `seed ${seed}: ws:agent-run-supervisor answer ${JSON.stringify(a1b)}`);
    // ② why it failed — from the journal, honest about the row without a reason
    const a2 = await answerTo(await post(person, '@run-supervisor 왜 실패했어?'));
    if (!a2?.body.includes('pid 77987 명령줄이 pregate 런처가 아니다') || !a2.body.includes('원인 미기록 1건')) return fail('why', `seed ${seed}: «${a2?.body}»`);
    // ③ policy: card → refused approval → ack approval → file · lint · register · journal
    const card3 = await answerTo(await post(person, '@run-supervisor 정책: stale_record_min 90 → 60'));
    const p3 = pidOf(card3);
    if (!p3 || !card3!.body.includes('- policies.stale_record_min: 90 [agent.yaml]') || !card3!.body.includes('+ policies.stale_record_min: 60 [overlay]') || !card3!.body.includes('lint ✓')) return fail('policy-card', `seed ${seed}: «${card3?.body}»`);
    if (agentYaml() !== before) return fail('policy-early', `seed ${seed}: agent.yaml changed before approval`);
    const no = await answerTo(await post(handPane, `@run-supervisor 승인 ${p3}`));
    if (!no?.body.includes('L0·HQ 가 아니다') || agentYaml() !== before) return fail('policy-gate', `seed ${seed}: hand approval «${no?.body}»`);
    const ack = await hub.apply({ action: 'ack', channel: CH, id: card3!.id }, opPane);
    await hub.idle();
    const approvalId = (JSON.parse(ack.message) as { approval?: string }).approval ?? '';
    const done3 = await answerTo(approvalId);
    const overlayText = existsSync(agentOverlay) ? readFileSync(agentOverlay, 'utf8') : '';
    if (!done3?.body.includes(`${p3} 적용`) || agentYaml() !== before || !overlayText.includes('policies:\n  stale_record_min: 60\n')) return fail('policy-apply', `seed ${seed}: «${done3?.body}» · shipped changed ${agentYaml() !== before} · overlay «${overlayText}»`);
    const lint = lintSupervisor('run-supervisor', root, { parity: true, overlayPath: agentOverlay });
    if (!lint.ok || lint.compiled?.policies.stale_record_min !== 60 || lint.overlay?.keys.join() !== 'stale_record_min') return fail('policy-lint', `seed ${seed}: ${lint.errors.join(' · ')} · overlay ${JSON.stringify(lint.overlay)}`);
    if (JSON.stringify(registered) !== '["run-supervisor"]') return fail('policy-register', `seed ${seed}: register calls ${JSON.stringify(registered)}`);
    // ④ remember → knowhow row
    const card4 = await answerTo(await post(person, '@run-supervisor 기억해: test-host pregate 가 90분 넘으면 → pid 명령줄부터 본다'));
    if (!pidOf(card4) || !card4!.body.includes('knowhow')) return fail('remember-card', `seed ${seed}: «${card4?.body}»`);
    const done4 = await answerTo(await post(person, '@run-supervisor 승인'));
    const kh = mem.knowhow().items.filter(i => i.text.includes('test-host pregate 가 90분 넘으면'));
    if (!done4?.body.includes('knowhow K-') || kh.length !== 1 || !kh[0]!.text.includes('처방(힐링): pid 명령줄부터 본다')) return fail('remember-apply', `seed ${seed}: «${done4?.body}» · rows ${kh.length}`);
    // ⑤ domain pack → overlay
    const card5 = await answerTo(await post(person, '@run-supervisor 팩: providers.grok.weekly_cap_percent 70 → 60'));
    const p5 = pidOf(card5);
    if (!p5 || !card5!.body.includes('+ providers.grok.weekly_cap_percent: 60')) return fail('pack-card', `seed ${seed}: «${card5?.body}»`);
    if (existsSync(overlayPath)) return fail('pack-early', `seed ${seed}: overlay written before approval`);
    const done5 = await answerTo(await post(person, `@run-supervisor 승인 ${p5}`));
    const merged = mergeRaw(parseYaml(readFileSync(packPath, 'utf8')), parseYaml(readFileSync(overlayPath, 'utf8'))) as { providers: { grok: { weekly_cap_percent: number } } };
    if (!done5?.body.includes(`${p5} 적용`) || merged.providers.grok.weekly_cap_percent !== 60 || lintPack(merged).errors.length) return fail('pack-apply', `seed ${seed}: «${done5?.body}» · ${JSON.stringify(merged.providers.grok)}`);
    // ⑥ approving twice changes nothing
    const again = await answerTo(await post(opPane, `@run-supervisor 승인 ${p3}`));
    if (!again?.body.includes('이미 applied') || JSON.stringify(registered) !== '["run-supervisor"]') return fail('idempotent', `seed ${seed}: «${again?.body}»`);
    // audit: one journal row per applied change, each with the diff hash
    const audit = readJournal(mem.root, T0, t + 60_000).filter(r => r.action.startsWith('chat-'));
    ctx.recorder.event('sup:chat-line', { seed, audit: audit.map(r => `${r.action}:${r.by}`), pids: [p3, p5] });
    if (JSON.stringify(audit.map(r => [r.action, r.by])) !== '[["chat-policy","OP"],["chat-remember","OPERATOR"],["chat-pack","OPERATOR"]]' || audit.some(r => !r.evidence.some(e => e.startsWith('diff:'))))
      return fail('audit', `seed ${seed}: ${JSON.stringify(audit.map(r => [r.action, r.by, r.evidence]))}`);
    return { ok: true };
  } finally { hub.dispose(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-CHAT-LINE',
  title: 'els chat line: @mention → threaded answer · 왜 실패 from the journal · 정책/기억해/팩 → proposal card → approve → written · linted · audited',
  async run(ctx) {
    for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2]) {
      const r = await scene(ctx, seed);
      if (!r.ok) return r;
    }
    return { ok: true };
  },
}];
