// TURN-GIVES-UP-NO-WORK (CEO field report 11-28 21:5x) — «현재 폴더에서 memory … 계약문서로 markdown 으로 저장해주세요» in a fresh folder:
// the first turn answered with 0 tools («확인하지 못해 작성하지 못했습니다»), its delegation row was ✗, and auto-continue
// fired in one folder (A — the reply happened to end on a pledge phrase) but not the other (B). Four literal scenes:
//   ROUTE-REENTER   — the provisional research pass ends when the structured route says local-only; the turn re-enters as the
//                     ordinary turn (Glob/Write in the pool) and saves the file. Real runCoreTurn · fake model · fake research.
//   DELEGATION-INLINE — a delegation that throws comes back as one structured failed result (fallback inline); the same turn writes.
//   CONTINUE-ROWS   — no plan, no pledge wording, a failed Agent row and no state change → one continuation (rows only).
//   FANOUT-NOT-VERIFY — a fan-out sibling whose prompt says «확인» is not a verify chain; a spawn named as a check still is.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePlanWire } from '../../../code-edit/plan-wire.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import type { LLMProvider } from '../../../llm/types.js';
import type { LLMToolSpec } from '../../../llm/tool-spec.js';
import { CONTINUE_REASON, continueBanner } from '../../../tui/chat/continue-banner.js';
import {
  createGoalContinue,
  FILE_WRITE_FAILED_CONTINUE_PROMPT,
  missingPlanArtifacts,
  turnHasUnresolvedFileWrite,
} from '../../../tui/input/goal-continue.js';
import { AgentSpawnGuard, guardedAgentSpawn } from '../../../skills/tools/agent-spawn-guard.js';
import type { SimWorldScenario } from '../types.js';

/** The CEO's line, verbatim shape (11-28 21:43 run B). */
const CEO_PROMPT = '현재 폴더에서 memory 및 기억 장치에 관련된 내용을 찾아서  계약문서로 markdown 으로 저장해주세요\n\n'
  + '  언제 어떠한 것들을 메모리로 기억하는지, 어떤 방식으로 기록하는지? 파일 메모리? 파일로 저장하는 체크 포인트 순간은?\n\n'
  + '  저장 형식은?\n\n  그리고 recall 은 어떻게 하는지? 메모리 저장 위계는 어떻게 하는지 상세하게 분석해주세요.';
/** Run B's final reply tail (logged by tui.goal-continue skipped · not-pledge). */
const B_TAIL = '구현 내용을 확인하기 전에는 이 항목들을 사실로 단정할 수 없습니다.';
const SAVED = 'Saved MEMORY-CONTRACT.md';

const spec = (name: string): LLMToolSpec => ({ name, description: `${name} (sim)`, parameters: { type: 'object', properties: {} } });
const toolNames = (opts: unknown): string[] => {
  const tools = (opts as { tools?: Array<{ name?: unknown }> } | undefined)?.tools ?? [];
  return tools.map(tool => String(tool.name));
};
const signalOf = (opts: unknown): AbortSignal | undefined => (opts as { signal?: AbortSignal } | undefined)?.signal;
/** The structured fields of the latest tool result the model sees (a tool_result block whose content is a JSON object). */
function lastToolResult(messages: ReadonlyArray<{ role: string; content?: unknown }>): Record<string, unknown> | null {
  for (const message of [...messages].reverse()) {
    const blocks = Array.isArray(message.content) ? message.content as Array<{ type?: unknown; content?: unknown }> : [];
    const block = [...blocks].reverse().find(item => item?.type === 'tool_result');
    if (!block) continue;
    if (typeof block.content !== 'string') return null;
    try { const parsed = JSON.parse(block.content) as unknown; return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null; } catch { return null; }
  }
  return null;
}

const routeReenter: SimWorldScenario = {
  id: 'TURN-GIVEUP-ROUTE-REENTER',
  title: 'a local-only research route ends the provisional pass and the ordinary turn saves the file',
  async run(ctx) {
    const pools: string[][] = [];
    const dispatched: string[] = [];
    let call = 0;
    const provider: LLMProvider = {
      name: 'turn-giveup-fake', defaultModel: 'turn-giveup-fake', available: () => true,
      async *chat() { yield 'unused'; },
      async *streamChat(_messages, opts) {
        const pool = toolNames(opts);
        pools.push(pool);
        call += 1;
        if (!pool.includes('Glob')) {
          // The provisional research pass: a real model needs seconds; this one waits for its cancellation (or 3s).
          const signal = signalOf(opts);
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, 3_000);
            signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          if (signal?.aborted) return;
          yield { type: 'tool_call' as const, id: `rp-${call}`, name: 'Agent', args: { name: 'memory survey', reason: 'long', prompt: 'survey memory' } };
          return;
        }
        if (!dispatched.includes('Write')) {
          yield { type: 'tool_call' as const, id: `w-${call}`, name: 'Write', args: { file_path: 'MEMORY-CONTRACT.md', content: '# Memory contract' } };
          return;
        }
        yield { type: 'text' as const, delta: SAVED };
      },
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const result = await runCoreTurn({
        sessionId: `turn-giveup-route-${ctx.seed}-${ctx.engine}`, messages: [{ role: 'user', content: CEO_PROMPT }], userText: CEO_PROMPT,
        tools: ['WebSearch', 'Read', 'Glob', 'Grep', 'Write', 'Agent', 'update_plan'].map(spec), initialProvider: provider, signal: controller.signal,
        dispatchTool: async (name) => { dispatched.push(name); return name === 'Write' ? { ok: true, path: 'MEMORY-CONTRACT.md' } : { ok: true }; },
        stableToolSet: true,
      }, {
        stallSeat: null,
        runResearch: async (_request, _signal, _admit, _routing, hooks) => {
          await Promise.resolve();
          hooks?.onRoute?.({ needsFreshFacts: false, needsCitations: false, localOnly: true, reason: 'files in this folder' });
          return { ok: false, output: '', sourceUrls: [] };
        },
      });
      const ordinaryPool = pools.find(pool => pool.includes('Glob')) ?? [];
      const observed = {
        finalText: result.finalText,
        dispatched: dispatched.join(','),
        ordinaryPoolHasWrite: ordinaryPool.includes('Write'),
        agentDispatched: dispatched.includes('Agent'),
      };
      ctx.recorder.event('turn-giveup-route-reenter', observed);
      const ok = observed.finalText.startsWith('Saved MEMORY-CONTRACT.md') && observed.dispatched === 'Write'
        && observed.ordinaryPoolHasWrite && !observed.agentDispatched;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  },
};

const delegationInline: SimWorldScenario = {
  id: 'TURN-GIVEUP-DELEGATION-INLINE',
  title: 'a delegation that does not start returns status failed · fallback inline, and the same turn writes the file',
  async run(ctx) {
    const dispatched: string[] = [];
    const seen: Array<Record<string, unknown> | null> = [];
    let call = 0;
    const provider: LLMProvider = {
      name: 'turn-giveup-inline-fake', defaultModel: 'turn-giveup-inline-fake', available: () => true,
      async *chat() { yield 'unused'; },
      async *streamChat(messages) {
        call += 1;
        if (call === 1) {
          yield { type: 'tool_call' as const, id: 'a-1', name: 'Agent', args: { name: 'memory survey', reason: 'long', prompt: 'survey memory' } };
          return;
        }
        const last = lastToolResult(messages);
        seen.push(last);
        if (call === 2 && last?.status === 'failed' && last?.fallback === 'inline') {
          yield { type: 'tool_call' as const, id: 'w-2', name: 'Write', args: { file_path: 'MEMORY-CONTRACT.md', content: '# Memory contract' } };
          return;
        }
        yield { type: 'text' as const, delta: call === 2 ? 'Could not delegate.' : SAVED };
      },
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const result = await runCoreTurn({
        sessionId: `turn-giveup-inline-${ctx.seed}-${ctx.engine}`, messages: [{ role: 'user', content: 'Save the memory contract as MEMORY-CONTRACT.md.' }],
        tools: ['Glob', 'Write', 'Agent'].map(spec), initialProvider: provider, signal: controller.signal, stableToolSet: true,
        dispatchTool: async (name) => {
          dispatched.push(name);
          if (name === 'Agent') throw new Error('NOT SPAWNED — 3 agents are already running for this seat (limit 3)');
          return { ok: true, path: 'MEMORY-CONTRACT.md' };
        },
      }, { stallSeat: null });
      const failed = seen[0];
      const observed = {
        finalText: result.finalText,
        dispatched: dispatched.join(','),
        status: failed?.status ?? null, delegation: failed?.delegation ?? null, fallback: failed?.fallback ?? null, reason: failed?.reason ?? null,
      };
      ctx.recorder.event('turn-giveup-delegation-inline', observed);
      const ok = observed.finalText.startsWith('Saved MEMORY-CONTRACT.md') && observed.dispatched === 'Agent,Write'
        && observed.status === 'failed' && observed.delegation === 'failed' && observed.fallback === 'inline' && observed.reason === 'spawn-threw';
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  },
};

const continueRows: SimWorldScenario = {
  id: 'TURN-GIVEUP-CONTINUE-ROWS',
  title: 'a failed delegation with no state change continues once — decided by rows, not by the reply wording',
  async run(ctx) {
    const opened: string[] = [];
    const make = () => createGoalContinue({
      startTurnIfIdle: (input) => { opened.push(input); return { opened: true, turnId: `auto-${opened.length}` }; },
      isEnabled: () => true, planNudge: true, defer: () => {}, log: () => {},
    });
    const failedAgent = { role: 'tool', toolName: 'Agent', toolResult: { error: 'Research tool budget reached. Answer with the evidence collected so far.' } };
    // ① run B: the reply ends on «… 단정할 수 없습니다.» (no pledge) — the rows decide.
    const b = make();
    b.noteTurnEnded({ lines: [B_TAIL], rows: [failedAgent] });
    const bOpened = b.check();
    const bPrompt = opened.at(-1) ?? '';
    // ② the same failed delegation, but the turn then wrote the file → nothing to continue.
    const done = make();
    done.noteTurnEnded({ lines: [B_TAIL], rows: [failedAgent, { role: 'tool', toolName: 'Write', toolArgs: { file_path: 'MEMORY-CONTRACT.md' }, toolResult: { ok: true } }] });
    const doneOpened = done.check();
    // ③ a plain answer with no tool rows → nothing to continue.
    const plain = make();
    plain.noteTurnEnded({ lines: ['2 더하기 2 는 4 입니다.'], rows: [] });
    const plainOpened = plain.check();
    const observed = {
      b: bOpened.opened, bReason: bOpened.reason, bPromptLiteral: bPrompt.startsWith('[delegation] The delegated agent in the last turn did not start, and nothing was saved or changed since. '),
      done: doneOpened.opened, doneReason: doneOpened.reason,
      plain: plainOpened.opened, plainReason: plainOpened.reason, openedCount: opened.length,
    };
    ctx.recorder.event('turn-giveup-continue-rows', observed);
    const ok = observed.b === true && observed.bReason === 'pledge-without-result'
      && observed.bPromptLiteral
      && observed.done === false && observed.doneReason === 'not-armed'
      && observed.plain === false && observed.plainReason === 'not-armed' && observed.openedCount === 1;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
};

const fanoutNotVerify: SimWorldScenario = {
  id: 'TURN-GIVEUP-FANOUT-NOT-VERIFY',
  title: 'a fan-out sibling whose prompt says «확인» spawns; a spawn named as a check of the running agent is refused',
  async run(ctx) {
    const tasks = new Map<string, { state: string }>();
    const guard = new AgentSpawnGuard({ now: () => 1_000_000, taskState: id => tasks.get(id), isCoordinator: () => false });
    let n = 0;
    const spawn = async (args: Record<string, unknown>): Promise<string> => {
      try {
        await guardedAgentSpawn(args, async () => { const taskId = `s${++n}`; tasks.set(taskId, { state: 'running' }); return { taskId, background: true }; }, guard, 'local');
        return 'allowed';
      } catch (error) { return `refused ${(error as Error).message.slice(0, 26)}`; }
    };
    const first = await spawn({ name: '메모리 생성 저장 조사', reason: '저장 계약의 독립적인 코드 추적', prompt: '메모리 생성과 저장 경로를 코드에서 추적하고 저장 형식을 확인하라' });
    const sibling = await spawn({ name: '메모리 회상 검색 조사', reason: '회상 경로 독립 조사', prompt: '메모리 회상과 검색 경로를 코드에서 추적하고 주입 방식을 확인하라' });
    const check = await spawn({ name: '메모리 저장 검증', reason: '독립 검증', prompt: '메모리 생성과 저장 경로 추적 결과를 검증하라' });
    const observed = { first, sibling, check };
    ctx.recorder.event('turn-giveup-fanout-not-verify', observed);
    const ok = first === 'allowed' && sibling === 'allowed' && check === 'refused NOT SPAWNED — wait for 메모리';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
};

const twoFoldersInline: SimWorldScenario = {
  id: 'TURN-GIVEUP-TWO-FOLDERS-INLINE',
  title: 'in two fresh folders (small repo and codex copy), first turn inspects files, recovers from delegation failure inline, and writes grounded MEMORY-CONTRACT.md',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), `turn-giveup-2folders-${ctx.seed}-${ctx.engine}-`));
    try {
      const folders = [
        {
          label: 'small-repo',
          dir: join(root, 'small-repo'),
          relSource: 'src/memory/store.ts',
          sourceText: 'export function saveMemory(key: string, text: string) { return { key, text, format: "jsonl" }; }\nexport function recallMemory(query: string) { return query; }\n',
        },
        {
          label: 'codex-copy',
          dir: join(root, 'codex-copy'),
          relSource: 'codex-rs/core/src/memories/storage.rs',
          sourceText: 'pub struct MemoryCheckpoint { pub phase: &\'static str, pub format: &\'static str }\npub fn recall_hierarchy() -> [&\'static str; 2] { ["workspace", "global"] }\n',
        },
      ] as const;

      const summaries: Array<Record<string, unknown>> = [];
      for (const folder of folders) {
        const sourcePath = join(folder.dir, folder.relSource);
        mkdirSync(join(sourcePath, '..'), { recursive: true });
        writeFileSync(sourcePath, folder.sourceText);
        const contractPath = join(folder.dir, 'MEMORY-CONTRACT.md');
        const dispatched: string[] = [];
        let call = 0;
        let sawInlineFallback = false;
        let readEvidence = '';
        const provider: LLMProvider = {
          name: `turn-giveup-${folder.label}`,
          defaultModel: `turn-giveup-${folder.label}`,
          available: () => true,
          async *chat() { yield 'unused'; },
          async *streamChat(messages, opts) {
            const pool = toolNames(opts);
            if (!pool.includes('Glob')) {
              const signal = signalOf(opts);
              await new Promise<void>(resolve => {
                const timer = setTimeout(resolve, 3_000); // 출처: src/ux-sim/sim-world/capsule-events/turn-gives-up.ts:60 provisional pass abort guard
                signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
              });
              if (signal?.aborted) return;
            }
            call += 1;
            const last = lastToolResult(messages);
            if (call === 1) {
              yield { type: 'tool_call' as const, id: `${folder.label}-glob`, name: 'Glob', args: { pattern: '**/*memor*' } };
              return;
            }
            if (call === 2) {
              yield { type: 'tool_call' as const, id: `${folder.label}-agent`, name: 'Agent', args: { name: 'memory survey', reason: 'survey', prompt: 'survey memory' } };
              return;
            }
            if (call === 3) {
              if (last?.status === 'failed' && last?.delegation === 'failed' && last?.fallback === 'inline') {
                sawInlineFallback = true;
              }
              yield { type: 'tool_call' as const, id: `${folder.label}-read`, name: 'Read', args: { file_path: sourcePath } };
              return;
            }
            if (call === 4) {
              yield {
                type: 'tool_call' as const,
                id: `${folder.label}-write`,
                name: 'Write',
                args: {
                  file_path: contractPath,
                  content: `# Memory Contract (${folder.label})\n\nSource: ${folder.relSource}\n\n${readEvidence}\n`,
                },
              };
              return;
            }
            yield { type: 'text' as const, delta: `Saved ${contractPath} (evidence: ${folder.relSource})` };
          },
        };
        const controller = new AbortController();
        const result = await runCoreTurn({
          sessionId: `turn-giveup-two-${folder.label}-${ctx.seed}-${ctx.engine}`,
          messages: [{ role: 'user', content: CEO_PROMPT }],
          userText: CEO_PROMPT,
          tools: ['WebSearch', 'Read', 'Glob', 'Grep', 'Write', 'Agent', 'update_plan'].map(spec),
          initialProvider: provider,
          signal: controller.signal,
          stableToolSet: true,
          dispatchTool: async (name, rawArgs) => {
            dispatched.push(name);
            const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
            if (name === 'Glob') return { ok: true, files: [sourcePath] };
            if (name === 'Agent') throw new Error('NOT SPAWNED — simulated delegation failure');
            if (name === 'Read') {
              const target = String(args.file_path ?? '');
              readEvidence = readFileSync(target, 'utf8').trim();
              return { ok: true, path: target, content: readEvidence };
            }
            if (name === 'Write') {
              const target = String(args.file_path ?? '');
              writeFileSync(target, String(args.content ?? ''));
              return { ok: true, path: target };
            }
            return { ok: true };
          },
        }, {
          stallSeat: null,
          runResearch: async (_request, _signal, _admit, _routing, hooks) => {
            await Promise.resolve();
            hooks?.onRoute?.({ needsFreshFacts: false, needsCitations: false, localOnly: true, reason: 'local folder files' });
            return { ok: false, output: '', sourceUrls: [] };
          },
        });
        const savedText = existsSync(contractPath) ? readFileSync(contractPath, 'utf8') : '';
        const investigationTools = dispatched.filter(tool => tool === 'Glob' || tool === 'Read').length;
        summaries.push({
          folder: folder.label,
          dispatched: dispatched.join(','),
          investigationTools,
          sawInlineFallback,
          fileSaved: existsSync(contractPath),
          hasGroundedEvidence: savedText.includes(folder.relSource),
          finalTextHasPath: result.finalText.includes(folder.relSource),
        });
      }

      const ok = summaries.every(item =>
        Number(item.investigationTools) >= 1
        && item.sawInlineFallback === true
        && item.fileSaved === true
        && item.hasGroundedEvidence === true
        && item.finalTextHasPath === true
        && item.dispatched === 'Glob,Agent,Read,Write');
      ctx.recorder.event('turn-giveup-two-folders-inline', { folders: summaries });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(summaries) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

const fileWriteFailContinue: SimWorldScenario = {
  id: 'TURN-GIVEUP-FILE-WRITE-FAIL-CONTINUE',
  title: 'in two fresh folders, an injected file write failure and missing plan artifact trigger structured continuation until the file is saved',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), `turn-giveup-writefail-${ctx.seed}-${ctx.engine}-`));
    try {
      const folderNames = ['small-repo', 'codex-copy'] as const;
      const results: Array<Record<string, unknown>> = [];
      for (const label of folderNames) {
        const dir = join(root, label);
        mkdirSync(dir, { recursive: true });
        const target = join(dir, 'MEMORY-CONTRACT.md');
        const plan = parsePlanWire({
          version: 2,
          versionAtTurnStart: 1,
          steps: [{ step: `save contract for ${label}`, status: 'completed', artifacts: [target] }],
        });
        const opened: Array<{ input: string; reason?: string }> = [];
        const gc = createGoalContinue({
          startTurnIfIdle: (input, opts) => {
            opened.push({ input, reason: opts.reason });
            return { opened: true, turnId: `${label}-auto-${opened.length}` };
          },
          isEnabled: () => true,
          planNudge: true,
          defer: () => {},
          log: () => {},
        });

        const failedWriteRows = [
          { role: 'tool', toolName: 'Write', toolArgs: { file_path: target }, toolResult: { ok: false, error: 'ENOSPC: injected file write failure' } },
        ];
        const missingBefore = missingPlanArtifacts(plan);
        const unresolvedBefore = turnHasUnresolvedFileWrite(failedWriteRows);
        gc.noteTurnEnded({ lines: [B_TAIL], plan, rows: failedWriteRows });
        const firstCheck = gc.check();
        const banner = continueBanner('goal-continue', opened[0]?.reason);

        // Continuation turn writes the requested artifact cleanly.
        writeFileSync(target, `# Memory Contract (${label})\nSaved on continuation.\n`);
        const savedRows = [
          { role: 'tool', toolName: 'Write', toolArgs: { file_path: target }, toolResult: { ok: true, path: target } },
        ];
        const missingAfter = missingPlanArtifacts(plan);
        const unresolvedAfter = turnHasUnresolvedFileWrite(savedRows);
        gc.noteTurnEnded({ lines: [`Saved ${target}`], plan, rows: savedRows });
        const secondCheck = gc.check();

        results.push({
          folder: label,
          missingBeforeCount: missingBefore.length,
          unresolvedBefore,
          firstOpened: firstCheck.opened,
          firstReason: firstCheck.reason,
          promptMatched: opened[0]?.input === FILE_WRITE_FAILED_CONTINUE_PROMPT,
          bannerMatched: banner === '↻ Continuing (saving requested artifact)' && opened[0]?.reason === CONTINUE_REASON.missingArtifact,
          missingAfterCount: missingAfter.length,
          unresolvedAfter,
          secondOpened: secondCheck.opened,
          fileSaved: existsSync(target),
        });
      }

      const ok = results.every(item =>
        item.missingBeforeCount === 1
        && item.unresolvedBefore === true
        && item.firstOpened === true
        && item.firstReason === 'file-write-failed'
        && item.promptMatched === true
        && item.bannerMatched === true
        && item.missingAfterCount === 0
        && item.unresolvedAfter === false
        && item.secondOpened === false
        && item.fileSaved === true);
      ctx.recorder.event('turn-giveup-file-write-fail-continue', { folders: results });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(results) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  routeReenter,
  delegationInline,
  continueRows,
  fanoutNotVerify,
  twoFoldersInline,
  fileWriteFailContinue,
];
