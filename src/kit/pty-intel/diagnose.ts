// DESKTOP-PTY-INTEL-1 (대표 12-03 07:5x 승인 «데스크톱 12~2월 계획» · PTY 인텔리전스 1단 — 내부 문서 `DESKTOP-ROADMAP`:87
// «오른쪽 셸에서 실패한 명령을 eln 이 읽고 원인·다음 명령 제안(한 줄) · 녹화 → 증거 첨부»).
// 이 파일은 그중 **실패 명령 진단**의 순수 반쪽이다: 터미널 화면 텍스트(plainOutput 결과)에서 마지막 명령 블록을
// 찾아 성패를 판정하고, 실패면 원인 한 줄 ⊕ 다음 명령 한 줄 제안을 만든다. 녹화(record start/stop)와 증거 첨부
// (capture attach)는 side-shell op 에 이미 착지돼 있어(els-side-shell.yaml record · #41971 eln-attach) 그대로 쓴다.
// 설계 규약: kit 는 els 코드를 import 하지 않는다(src/els/boundary.test.ts 방향 2 와 같은 자세 — 이 파일은
// node:bun 기본 내장만 쓴다). 진단은 **순수·동기·의존 0** 이라 시험 우주에서 즉시 돈다.

/** 성패 판정의 출처: 마지막 명령 블록(shell pr prompt 부터 현재 prompt 전까지). */
export interface LastBlock {
  readonly command: string;
  readonly output: string;
}

/** A plain terminal screen's last command block: the last non-empty line before the cursor whose text looks like a
 * command (prompt-mark split, per side-shell.ts lastCommandBlock's prompt shapes). */
/** A plain line's prompt mark (`% $ # > ❯ ➜ λ »` at the line's start or after a space, then a space or end-of-line) —
 * where the command text starts; -1 = no mark. `50% done` survives (the mark is glued to a word). */
function promptAt(line: string): number {
  const m = line.match(/(^|\s)[%$#>❯➜λ»](?:\s|$)/);
  return m ? (m.index ?? 0) + m[1].length : -1;
}

/** A waiting prompt: a mark with nothing typed after it — the shell sits there with its cursor. */
function promptOnly(line: string): boolean {
  const at = promptAt(line);
  return at >= 0 && line.slice(at + 1).trim() === '';
}

export function lastBlock(lines: readonly string[]): LastBlock | undefined {
  // The screen ends at the shell's waiting prompt (trailing prompt-only rows are dropped); the block's command row is
  // the nearest earlier prompt row (a mark + a non-empty command) and its output is the rows after it — an earlier
  // command's rows before it are that command's block, not this one's.
  const body = lines.filter((line) => line.trim() !== '');
  let end = body.length;
  while (end > 0 && promptOnly(body[end - 1]!)) end -= 1;
  const region = body.slice(0, end);
  let at = -1;
  for (let i = region.length - 1; i >= 0; i--) {
    const line = region[i]!;
    if (promptAt(line) >= 0 && stripPrompt(line).trim() !== '') { at = i; break; }
  }
  if (at < 0) return undefined;
  return { command: stripPrompt(region[at]!), output: region.slice(at + 1).join('\n') };
}

/** The command text after a prompt mark (`% $ # > ❯ ➜ λ »` + a space) — the mark's word before it is dropped. */
export function stripPrompt(line: string): string {
  const marks = /[%$#>❯➜λ»]\s/;
  const at = line.search(marks);
  if (at < 0) return line.trim();
  return line.slice(at + 1).trim();
}

/** exit 0 이 아니어도 화면에 흔적이 없으면(zsh: no such file… 는 stderr 1줄) 그 흔적이 곧 원인이다. */
const ERROR_SHAPES: ReadonlyArray<{ readonly reason: string; readonly re: RegExp; readonly next: (m: RegExpMatchArray) => string }> = [
  { reason: 'command not found', re: /(?:zsh|bash|sh): (\S+): command not found/, next: (m) => `which ${m[1]} || need ${m[1]} — install it first` },
  // zsh and bash disagree on the argument order («zsh: permission denied: ./run.sh» vs «bash: ./run.sh: Permission denied»)
  // so the line is re-read in next() and the file is taken from whichever form it is.
  { reason: 'permission denied', re: /(?:zsh|bash|sh): [^\n]*permission denied/i, next: (m) => {
    const line = (m.input ?? '').split('\n').find((l) => /permission denied/i.test(l)) ?? '';
    const file = line.match(/permission denied: (\S+)/i)?.[1] ?? line.match(/(\S+): permission denied/i)?.[1] ?? 'the file';
    return `ls -l ${file} — check owner and mode`; } },
  { reason: 'no such file or directory', re: /(\S+): no such file or directory|no such file or directory: (\S+)/i, next: (m) => {
    const file = m[1] ?? m[2] ?? 'the path';
    return `ls -la $(dirname ${file}) — the path is missing`; } },
  { reason: 'syntax error', re: /(\S+): (\d+): syntax error.*/i, next: (m) => `${m[1]} --help — fix the line around ${m[2]}` },
  { reason: 'git lock', re: /fatal: [^\n]*\.git\/index\.lock/, next: () => 'git status && rm -f .git/index.lock — a stale lock' },
  { reason: 'merge conflict', re: /CONFLICT \((\w+)\)/, next: () => 'git status && git diff --name-only --diff-filter=U — resolve the conflict' },
  { reason: 'merge conflict', re: /Automatic merge failed; fix conflicts/, next: () => 'git status --short | grep "^UU" — resolve then git add' },
  { reason: 'test failure', re: /\(\d+ (?:fail(?:ed)?|tests)\)|FAIL (?:\d+ )?test/, next: () => 'read the failing test name above and run it alone with -t' },
  { reason: 'non-zero exit', re: /exit code (\d+)|^exit (\d+)/m, next: () => 'echo $? — see the exit code, then re-run with 2>&1' },
  { reason: 'npm missing module', re: /Cannot find module '([^']+)'/, next: (m) => `npm ls ${m[1]} — the dependency is missing` },
  { reason: 'typecheck error', re: /error TS(\d+)/, next: () => 'npx tsc --noEmit -p . — read the first error line' },
];

/** 진단 한 건: 실패 줄의 원인·다음 명령 제안(각각 한 줄). */
export interface Diagnosis {
  readonly ok: boolean;
  readonly command: string;
  readonly reason?: string;
  readonly next?: string;
  readonly evidence: string;
}

/** 사건: 한 번의 run 실패 → 진단(원인 한 줄 ⊕ 다음 명령 한 줄 ⊕ 증거 블록). ok:false 면 command·reason·next·evidence 가 채워진다. */
export function diagnoseLastBlock(block: LastBlock | undefined): Diagnosis | undefined {
  if (!block) return undefined;
  if (!block.command.trim()) return undefined;
  const text = block.output;
  for (const shape of ERROR_SHAPES) {
    const m = text.match(shape.re);
    if (m) return { ok: false, command: block.command, reason: shape.reason, next: shape.next(m), evidence: text };
  }
  return { ok: true, command: block.command, evidence: text };
}

/** 한 화면(plainOutput 결과)에서 마지막 명령 블록을 찾아 진단한다 — 녹화 · capture 와 함께 쓰는 1단의 입구. */
export function diagnoseScreen(lines: readonly string[]): Diagnosis | undefined {
  return diagnoseLastBlock(lastBlock(lines));
}
