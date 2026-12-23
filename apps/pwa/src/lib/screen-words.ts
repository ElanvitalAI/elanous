'use client';

// DESKTOP-CHAT-MENU-KOREAN — the words of the chat screen and the desktop rail in the language of the device.
// The English text is the key. A text without a Korean row shows in English and never stops a build or a landing.
import { useCallback, useSyncExternalStore } from 'react';

const KO: Readonly<Record<string, string>> = {
  // ChatHistory · ChatInput
  'What should we work on?': '무엇을 해 볼까요?',
  'Type': '',
  'for the command list.': '를 입력하면 명령 목록이 나옵니다.',
  'Message Elanous · :help for commands': '엘라누스에게 메시지 보내기 · 명령은 :help',
  'Send': '보내기',
  'Stop dictation': '받아쓰기 멈추기',
  'Dictate in Korean': '한국어로 받아쓰기',
  // ChatConversationList
  'Chats': '대화',
  'Sessions': '세션',
  'New chat': '새 대화',
  'New terminal': '새 터미널',
  'New terminal (⌘T) — Claude Code, Codex, Antigravity, Elanous or a shell': '새 터미널 (⌘T) — Claude Code, Codex, Antigravity, Elanous 또는 셸',
  'Search chats': '대화 검색',
  'No chats yet': '아직 대화가 없습니다',
  'No matches': '맞는 대화가 없습니다',
  'Running': '진행 중',
  'Could not load chats.': '대화를 불러오지 못했습니다.',
  'Retry': '다시 시도',
  'No project': '프로젝트 없음',
  'Collapse {name}': '{name} 접기',
  'Expand {name}': '{name} 펼치기',
  'Open {name}': '{name} 열기',
  'New chat in {name}': '{name}에서 새 대화',
  'New terminal in {name}': '{name}에서 새 터미널',
  'New terminal in {name} — pick Claude Code, Codex, Antigravity, Elanous or a shell': '{name}에서 새 터미널 — Claude Code, Codex, Antigravity, Elanous 또는 셸 고르기',
  'Project details: {name}': '프로젝트 정보: {name}',
  'Project details — conversations, context files, outputs, organs': '프로젝트 정보 — 대화, 참고 파일, 결과물, 기관',
  'working': '작업 중',
  'idle': '쉬는 중',
  '{count} messages': '메시지 {count}개',
  '{count} ended': '끝난 것 {count}개',
  'Chat options': '대화 메뉴',
  'Chat ID': '대화 ID',
  'Copy chat ID': '대화 ID 복사',
  'Chat name': '대화 이름',
  'Enter a name': '이름을 넣어 주세요',
  'Save': '저장',
  'Cancel': '취소',
  'Rename': '이름 바꾸기',
  'Move to project': '프로젝트로 옮기기',
  'No project yet — use New project above.': '아직 프로젝트가 없습니다. 위의 새 프로젝트로 만드세요.',
  'Moved to {name}': '{name}(으)로 옮겼습니다',
  'the project': '프로젝트',
  'Already deleted · the list is refreshed': '이미 지운 대화입니다 · 목록을 새로 고쳤습니다',
  'Delete': '지우기',
  // NewProjectButton
  'New project': '새 프로젝트',
  'New project — open a folder, or type a name and Elanous makes the folder': '새 프로젝트 — 폴더를 열거나, 이름을 쓰면 엘라누스가 폴더를 만듭니다',
  'Open a folder…': '폴더 열기…',
  'Or start a new folder — just type a name': '또는 새 폴더로 시작 — 이름만 쓰세요',
  'Project name': '프로젝트 이름',
  'e.g. Shop website': '예: 가게 홈페이지',
  'Create': '만들기',
  'Made in the «{folder}» folder of your projects place (your home folder unless set otherwise)': '프로젝트 자리의 «{folder}» 폴더에 만듭니다 (따로 정하지 않았으면 홈 폴더)',
  'Open it': '열기',
  // SubscriptionMeter
  'No subscription usage reported': '구독 사용량 정보가 없습니다',
  // DesktopRail (labels of graphs/policies/desktop-menu-tree.yaml) · CellShell
  'Home': '홈',
  'Overview': '한눈에 보기',
  'Work': '작업',
  'Copilot': '코파일럿',
  'Chat': '대화',
  'Project': '프로젝트',
  'Terminal': '터미널',
  'Browser': '브라우저',
  'Design': '디자인',
  'Check': '점검',
  'Rooms': '룸',
  'Apps': '앱',
  'Agents': '에이전트',
  'Utilities': '유틸리티',
  'Automations': '자동 실행',
  'Settings': '설정',
  'Space': '스페이스',
  'Absorb': '흡수',
  'Notes': '메모',
  '{name} — coming soon': '{name} — 준비 중',
  'My turn': '내 차례',
  '{count} need you': '확인할 것 {count}개',
  'Desktop mode': '화면 모드',
  'Chat cell options': '대화 칸 메뉴',
  'Split': '나누기',
  'Back to chat': '대화로 돌아가기',
  'Choose a session or open a terminal': '세션을 고르거나 터미널을 여세요',
  'Hide the left side': '왼쪽 숨기기',
  'Show the left side': '왼쪽 보이기',
  'Hide the right side': '오른쪽 숨기기',
  'Show the right side': '오른쪽 보이기',
};

export type Words = (text: string, values?: Readonly<Record<string, string | number>>) => string;

export function isKorean(language: string | undefined): boolean {
  return /^ko(?:$|[-_])/iu.test(language ?? '');
}

export function screenWords(text: string, korean: boolean, values: Readonly<Record<string, string | number>> = {}): string {
  const words = korean && Object.hasOwn(KO, text) ? KO[text]! : text;
  return words.replace(/\{(\w+)\}/gu, (whole, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : whole));
}

const subscribe = (changed: () => void) => {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('languagechange', changed);
  return () => window.removeEventListener('languagechange', changed);
};

/** The static page is built in English; the browser switches it once it knows the language. */
export function useKorean(): boolean {
  return useSyncExternalStore(subscribe, () => typeof navigator !== 'undefined' && isKorean(navigator.language), () => false);
}

export function useWords(): Words {
  const korean = useKorean();
  return useCallback((text, values) => screenWords(text, korean, values), [korean]);
}
