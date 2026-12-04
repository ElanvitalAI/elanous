// Session guidance addendum — per-tool one-line directives for the tools active in
// this session. Family-agnostic. Wired by `buildUniversalPreamble` after the family
// addendums so these tool-level notes can refine any family default.
//
// Shape of the single system message (tests pin the opening):
//   <file-count rule>\n\n<SESSION_GUIDANCE_HEADING>\n\n- note\n- note …
// Pure function: identical input → identical output (prompt-cache prefix stability).

import type { LLMMessage } from '../llm.js';
import { ASIDE_BROWSER_GUIDANCE } from './aside-browser-guidance.js';

export { ASIDE_BROWSER_GUIDANCE };

const SESSION_GUIDANCE_HEADING = '# Notes on the tools in this session';

/** Return the first enabled tool name (as spelled by the caller) that matches any candidate, case-insensitively. */
function findTool(enabledTools: readonly string[], candidates: readonly string[]): string | undefined {
  const wanted = new Set(candidates.map(c => c.toLowerCase()));
  return enabledTools.find(name => wanted.has(name.toLowerCase()));
}

/**
 * One guidance note. `when` lists tool names (any one enables the note; empty = always);
 * `text` receives the enabled tool's own spelling so the note can name it exactly.
 */
interface GuidanceNote {
  readonly when: readonly (readonly string[])[];
  readonly text: (tool: string) => string;
}

// Order here is the order in the prompt. For notes with several `when` groups, the first
// group that matches wins (e.g. the update_plan family is preferred over TaskCreate).
const NOTES: readonly GuidanceNote[] = [
  {
    when: [],
    text: () =>
      'Skills that the user starts with a slash command are handed to the skill runner by the harness; you do not launch them yourself. '
      + 'If this turn already carries a marker tag showing the skill was loaded, act on the loaded instructions instead of requesting the skill again.',
  },
  {
    when: [['AskUserQuestion', 'ask_user_question']],
    text: tool =>
      `When the user turns down one of your tool calls and the reason is unclear, use \`${tool}\` to find out why. `
      + 'Do not reach for it at the first bit of friction — look into the situation first and ask only if you are still stuck afterwards.',
  },
  {
    when: [['Agent']],
    text: tool =>
      `Hand work to \`${tool}\` when the task fits one of the described agent types. It earns its keep when independent lookups can run side by side, `
      + 'or when a large result would otherwise flood this conversation. Use it sparingly, and once you have delegated a piece of research, wait for its answer rather than repeating that research yourself.',
  },
  {
    when: [['update_plan', 'UpdatePlan'], ['TaskCreate', 'task_create']],
    text: tool =>
      `A sequenced task list from the user is your cue to register it — use \`${tool}\` with those steps in the same order before starting — `
      + 'and to begin with step one, ticking entries off as each one finishes.',
  },
  {
    when: [['EnterPlanMode', 'ExitPlanMode', 'enter_plan_mode', 'exit_plan_mode']],
    text: () =>
      'While plan mode is on, the plan file is the only thing you may write. Gather context with the read, search and question tools, '
      + 'settle every open decision in the plan, and leave plan mode only once the plan is complete — do not exit with loose ends to decide during execution.',
  },
  {
    when: [['Bash']],
    text: () =>
      'Some jobs really do call for talking to yourself over several turns — refining a draft, combing through your own logs, delegating a sub-task. '
      + 'For those, Part B of `docs/manual/MANUAL-llm-pipeline-validation.md` shows how `elanous chat --new --json` starts a session that later calls resume with `--session <id>`, '
      + 'even on a different provider per turn; a plain one-shot answer needs none of this.',
  },
  {
    when: [['Bash', 'RunShell', 'run_shell', 'aside.repl', 'aside_repl']],
    text: () => ASIDE_BROWSER_GUIDANCE,
  },
];

function resolveNote(note: GuidanceNote, enabledTools: readonly string[]): string | undefined {
  if (note.when.length === 0) return note.text('');
  for (const group of note.when) {
    const tool = findTool(enabledTools, group);
    if (tool) return note.text(tool);
  }
  return undefined;
}

// B4 — 파일 수 규칙. 명령을 실제로 돌릴 도구(Bash·PtyShellStart·WebTerminal*)가 있을 때만 `git ls-files` 로 세라고 하고,
// Read 만 켜진 세션에선 셀 수 없으니 추측하지 말고 확인 불가라고 답하게 한다(EVAL q09 «959» vs 실측 778 · 리뷰 3라운드 must-fix).
const FILE_COUNT_RULE_WITH_SHELL = '저장소의 파일 수·목록은 저장소 루트에서 `git ls-files <경로>`로 추적 파일 기준으로 센다 — 하위 디렉터리에서 실행 중이면 저장소 루트로 이동해서 세고, 다른 기준이면 그 기준을 답에 적는다.';
const FILE_COUNT_RULE_WITHOUT_SHELL = '이 세션에는 명령을 실행할 도구가 없다 — 저장소의 파일 수는 추측하지 말고 «이 모드에서는 셀 수 없다»고 답한다(도구로 센 목록이 대화에 있으면 그 기준을 밝히고 쓴다).';

/** 0 or 1 system message with per-tool directives. Empty/undefined tool list → []. */
export function buildSessionGuidanceAddendum(
  enabledTools: readonly string[] | undefined,
): LLMMessage[] {
  if (!enabledTools || enabledTools.length === 0) return [];
  const notes = NOTES
    .map(note => resolveNote(note, enabledTools))
    .filter((text): text is string => text !== undefined);
  const canRunCommands = enabledTools.some(name => /^(Bash|PtyShellStart|WebTerminal)/.test(name));
  const sections = [
    canRunCommands ? FILE_COUNT_RULE_WITH_SHELL : FILE_COUNT_RULE_WITHOUT_SHELL,
    SESSION_GUIDANCE_HEADING,
    notes.map(text => `- ${text}`).join('\n'),
  ];
  return [{ role: 'system', content: sections.join('\n\n') }];
}
