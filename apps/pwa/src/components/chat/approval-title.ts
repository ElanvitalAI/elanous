import type { Words } from '@/lib/screen-words';

// Display names only: authorization continues to use the original, unchanged tool call.
const KOREAN_TOOL_NAMES: Readonly<Record<string, string>> = {
  PtyShellStart: '터미널 시작',
  PtyShellSend: '터미널에 입력',
  PtyShellPoll: '터미널 출력 확인',
  PtyShellSnapshot: '터미널 화면 확인',
  PtyShellScreenshot: '터미널 화면 캡처',
  PtyShellKill: '터미널 종료',
  Bash: '명령 실행',
  PowerShell: '명령 실행',
  Read: '파일 읽기',
  Write: '파일 쓰기',
  Edit: '파일 고치기',
  MultiEdit: '파일 고치기',
  NotebookEdit: '노트북 고치기',
  apply_patch: '파일 고치기',
  RunShell: '명령 실행',
  exec_command: '명령 실행',
  WebTerminalInput: '터미널에 입력',
  delegate_code_agent: '코딩 도구에 일 맡기기',
  SpawnCodingAgentHeadless: '코딩 AI 에게 맡기기',
  DriveCodingAgentHeadless: '코딩 AI 에게 맡기기',
  SelfImplement: '코딩 AI 에게 맡기기',
  ElanousHold: '엘라누스 터미널 시작',
  AcpSessionCreate: '코딩 AI 에게 맡기기',
  AcpSessionResume: '코딩 AI 에게 맡기기',
  AcpSessionSpawnSub: '코딩 AI 에게 맡기기',
  AcpSessionStartBackground: '코딩 AI 에게 맡기기',
  AcpPlanThenExecute: '코딩 AI 에게 맡기기',
  AcpSessionSend: '코딩 AI 에게 맡기기',
  PtyControl: '터미널에 입력',
  skill_exec: '스킬 실행',
  schedule_manage: '예약 작업 바꾸기',
  se_build: '빌드 멈추기',
  convene_organ: '에이전트 팀 시작',
  creative_upload: '파일 올리기',
  creative_soul_id: '캐릭터 학습',
  cells_send: '터미널 셀에 보내기',
  feature_control: '화면 여닫기',
  design_change: '디자인 고치기',
  draw_sketch: '그림 그리기',
  PagePicture: '사진을 페이지에 넣기',
  EditPicture: '사진 고치기',
  Glob: '파일 찾기',
  Grep: '내용 찾기',
};
const BRANDS = new Set(['Claude Code', 'Codex', 'Elanous', 'Antigravity']);
// Tools of this app that name themselves: the browser's, Codex's own requests, and a paid studio call, whose title says its price.
const OWN = /^(desktop_browser_\w+|codex \w.*|.+ · (Costs up to \$[\d.]+|Price not known before running|No new charge))$/u;

export interface ApprovalName {
  label: string;
  /** Nothing to read in the name: there is no telling what would run, so it cannot be allowed. */
  unknown: boolean;
  /** The app knows this tool. A tool it does not know can still be allowed, by its real name. */
  described: boolean;
  /** The MCP server the call goes to, when the name carries one (`server.tool`, `server__tool`, `mcp__server__tool`). */
  server?: string;
}

export function approvalTitle(raw: string, korean: boolean, words: Words): ApprovalName {
  const title = raw.startsWith('functions.') ? raw.slice('functions.'.length) : raw;
  if (!title.replace(/[\p{C}\p{Z}]/gu, '')) return { label: '', unknown: true, described: false };
  const translated = title === 'design_change' ? 'Change a drawing' : words(title);
  const own = Object.keys(KOREAN_TOOL_NAMES).find(name => name.toLowerCase() === title.toLowerCase());
  if (own) return { label: korean ? KOREAN_TOOL_NAMES[own]! : translated, unknown: false, described: true };
  if (BRANDS.has(title) || OWN.test(title) || translated !== title) return { label: translated, unknown: false, described: true };
  const server = /^mcp__(.+?)__./u.exec(title)?.[1] ?? /^([\w-]+)\.[\w-]/u.exec(title)?.[1] ?? /^([\w-]+?)__[\w-]/u.exec(title)?.[1];
  return { label: raw, unknown: false, described: false, ...(server ? { server } : {}) };
}
