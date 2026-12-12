import { BookOpen, GitBranch, Home, Hash, LayoutDashboard, LayoutGrid, MessageSquare, Palette, Settings, Sparkles, TerminalSquare, type LucideIcon } from 'lucide-react';
import type { PwaRole } from '@/lib/pwa-role';
import { visibleForRole } from '@/lib/route-maturity';

export type NavGroupId = 'talk' | 'rooms' | 'work' | 'make' | 'files' | 'settings';
export type NavVisibility = 'public' | 'labs' | 'hidden';

export interface SidebarNavItem {
  href: string;
  group?: NavGroupId;
  label: string;
  hint: string;
  icon: LucideIcon;
  visibility?: NavVisibility;
  activeAlso?: readonly string[];
}

export const NAV_GROUPS: readonly { id: NavGroupId; label: string; icon: LucideIcon; bottomTab: boolean }[] = [
  { id: 'talk', label: 'Chat', icon: MessageSquare, bottomTab: true },
  // ROOMS-PWA-VIEW (12-04 00:06 «네 보이게») — its own tab, so «Chat» stays one tap to Chat.
  { id: 'rooms', label: 'Rooms', icon: Hash, bottomTab: true },
  { id: 'work', label: 'Runs', icon: GitBranch, bottomTab: true },
  { id: 'make', label: 'Build', icon: TerminalSquare, bottomTab: true },
  { id: 'files', label: 'Files', icon: BookOpen, bottomTab: false },
  { id: 'settings', label: 'Settings', icon: Settings, bottomTab: false },
];

/** Keep role filtering and Labs/Hidden for non-operations entries. Operations require an operator response, independently of both. */
export function visibleNavGroups(
  items: readonly SidebarNavItem[],
  prefs: { showLabs: boolean; showHidden: boolean },
  role: PwaRole = 'owner',
  opts?: { showBeta?: boolean },
): { main: SidebarNavItem[]; labs: SidebarNavItem[]; hidden: SidebarNavItem[] } {
  const level = (item: SidebarNavItem): NavVisibility => item.visibility ?? 'public';
  const allowed = items.filter((item) => visibleForRole(role, item.href, opts));
  return {
    main: allowed.filter((item) => level(item) === 'public'),
    labs: prefs.showLabs ? allowed.filter((item) => level(item) === 'labs') : [],
    hidden: prefs.showHidden ? allowed.filter((item) => level(item) === 'hidden') : [],
  };
}

export const NAV_SHOW_LABS_KEY = 'elanous.nav.showLabs';
export const NAV_SHOW_HIDDEN_KEY = 'elanous.nav.showHidden';
export type SidebarRouteHref = `/${string}`;

/** 메뉴 항목의 «주소» — `?view=` 같은 보기 링크는 그 경로의 한 보기라 주소 회계에선 경로만 센다. */
export function sidebarRoutePath(href: string): string {
  return href.split(/[?#]/, 1)[0] || '/';
}

/** 경로에 질의가 붙은 메뉴 항목(같은 화면의 다른 보기) — 404 안내·주소 회계에서 경로 항목과 겹쳐 세지 않는다. */
export function isSidebarViewLink(href: string): boolean {
  return sidebarRoutePath(href) !== href;
}

function queryMatches(href: string, search: string): boolean {
  const current = new URLSearchParams(search);
  for (const [key, value] of new URLSearchParams(href.slice(href.indexOf('?') + 1))) if (current.get(key) !== value) return false;
  return true;
}

/** 메뉴 항목이 «지금 화면»인가 — 경로 ⊕ 보기 링크(`?view=`)의 질의까지 본다(LOOP-NAV-ACTIVE).
 *  보기 링크는 경로와 질의가 다 맞을 때만 켜지고, 그때 같은 경로의 경로 항목은 비켜 준다(강조는 하나). */
export function navItemActive(
  item: { href: string; activeAlso?: readonly string[] },
  path: string,
  search: string,
  items: readonly { href: string }[],
): boolean {
  const route = sidebarRoutePath(item.href);
  const pathMatch = route === '/'
    ? path === '/'
    : path === route || path.startsWith(route + '/')
      || (item.activeAlso ?? []).some((p) => path === p || path.startsWith(p + '/'));
  if (!pathMatch) return false;
  if (isSidebarViewLink(item.href)) return path === route && queryMatches(item.href, search);
  return !items.some((other) => other !== item && isSidebarViewLink(other.href)
    && sidebarRoutePath(other.href) === path && queryMatches(other.href, search));
}

export const NON_MENU_SIDEBAR_ROUTE_CATEGORIES = [
  'retired', 'system-share-target', 'dynamic-route-parent', 'provider-onboarding',
  'provider-onboarding-complete', 'settings-subpage', 'workflow-subflow',
  'workflow-legacy-redirect', 'root-welcome', 'error-page', 'unwired-screen',
  'diagnostic-readonly', 'contact-form', 'beta-direct-link', 'operator-direct-link',
  'member-signup', 'member-scraps',
];
export type NonMenuSidebarRouteCategory = typeof NON_MENU_SIDEBAR_ROUTE_CATEGORIES[number];
export interface NonMenuSidebarRoute {
  href: SidebarRouteHref;
  category: NonMenuSidebarRouteCategory;
  reason: string;
}

export const NON_MENU_SIDEBAR_ROUTES: readonly NonMenuSidebarRoute[] = [
  { href: '/credentials/register', category: 'settings-subpage', reason: '자격 금고 슬롯별 등록 화면.' },
  { href: '/credentials/register/claim', category: 'settings-subpage', reason: '일회용 소유자 등록 링크를 처리하는 화면.' },
  { href: '/apps/report', category: 'workflow-subflow', reason: '앱 화면에서 여는 공개 앱 신고 화면.' },
  { href: '/member/invite', category: 'workflow-subflow', reason: '회원 보드에서 여는 초대 링크 관리 화면.' },
  { href: '/signup', category: 'member-signup', reason: '초대 링크로 직접 여는 회원 가입 화면.' },
  { href: '/signup/complete', category: 'member-signup', reason: '회원 가입 완료 뒤 이동하는 화면.' },
  { href: '/ops/release', category: 'operator-direct-link', reason: '운영자 릴리스 그래프 직접 진입점.' },
  { href: '/live-run/adaptive', category: 'beta-direct-link', reason: '런 장면에서 여는 적응형 그래프 시뮬레이션 재생 화면.' },
  { href: '/share/received', category: 'system-share-target', reason: 'OS 공유 수신 후 회원 스크랩 저장 화면.' },
  { href: '/scraps', category: 'member-scraps', reason: '공유 완료 화면에서 여는 회원 본인의 저장한 스크랩 목록.' },
  { href: '/intake', category: 'beta-direct-link', reason: '소원 접수(intake) 화면 직접 진입점.' },
  { href: '/space', category: 'beta-direct-link', reason: '개인·기업 공간 홈 (데스크톱·PWA 같은 라우트 · ENT-SPACE-HOME).' },
  { href: '/space/market', category: 'beta-direct-link', reason: '기업 마켓 둘러보기 화면 (ENT-MARKET-BROWSE-UI).' },
  { href: '/space/market/publish', category: 'beta-direct-link', reason: '기업 마켓 게시 화면 — 게시 양식·미리보기·검토 관문·동료 카탈로그 (ENT-MARKET-PUBLISH-UI).' },
  { href: '/space/bucket', category: 'beta-direct-link', reason: '기업 공용 버킷 화면 (ENT-BUCKET-UI).' },
  { href: '/space/admin', category: 'beta-direct-link', reason: '기업 공간 관리자 화면 — 403 관문·구성원·가입 코드·게시 승인 (ENT-ADMIN-UI).' },
  { href: '/work', category: 'workflow-subflow', reason: '데스크톱 Home «Working now» 의 Watch 가 여는 Work 화면 — 칸반 · 캔버스 · 결과물 선반 (DESKTOP-WORK-CANVAS).' },
  { href: '/copilot', category: 'workflow-subflow', reason: '데스크톱 코파일럿 — 목표 하나와 폴더를 지휘자(COPILOT-GOAL-CONDUCTOR)가 끝 조건까지 모는 화면 · 데스크톱 레일·메뉴(⌘6)만 연다 (DESKTOP-COPILOT-VIEW).' },
  { href: '/utility', category: 'workflow-subflow', reason: '데스크톱 사이드바 Utilities 구역·⌘K·앱 메뉴가 여는 유틸리티 한 칸(/utility?id=) — 목록은 graphs/policies/desktop-utilities.yaml (DESKTOP-UTILITIES-MENU).' },
  { href: '/note-view', category: 'workflow-subflow', reason: 'Desktop Files preview of a .md / .markdown note — rendered with the vault renderer, embedded in the Files pane (DESKTOP-NOTE-MARKDOWN-PREVIEW).' },
  { href: '/overview', category: 'workflow-subflow', reason: 'Desktop first screen Overview — every terminal pane and chat across projects, Needs you strip on top (DESKTOP-OVERVIEW-GRID).' },
  { href: '/design/canvas', category: 'workflow-subflow', reason: 'Design 보드·홈에서 여는 ED2 캔버스 편집기(/design/canvas?board=&frame=) — 레이어 · 미리보기 · 속성 (DESIGN-CANVAS-EDITOR-V0).' },
  { href: '/automations', category: 'workflow-subflow', reason: 'Desktop rail ⏰ Automations and the chat schedule card — the schedules the daemon lists (DESKTOP-RAIL-EMOJI-MENU).' },
  { href: '/home', category: 'workflow-subflow', reason: '데스크톱 첫 화면 Home — 데스크톱 레일·메뉴(⌘0)만 연다 (DESKTOP-HOME-FIRST-SCREEN).' },
  { href: '/project', category: 'workflow-subflow', reason: '데스크톱 메뉴 Project(Cmd+5)가 여는 프로젝트 지침·지식 파일 패널 (DESKTOP-PROJECT-KNOWLEDGE).' },
  { href: '/agents', category: 'beta-direct-link', reason: '데스크톱 메뉴 Agents(Cmd+4)가 여는 연방 에이전트 목록 화면.' },
  { href: '/design/board', category: 'workflow-subflow', reason: 'Design 보드(ED3) — 홈의 최근 프로젝트 카드가 ?id= 로 연다 · 플로우 단계 ↔ 와이어프레임 (DESIGN-BOARD-FLOW-WIREFRAME).' },
  { href: '/design-check', category: 'workflow-subflow', reason: 'Design 화면의 «Check» 탭 — 규칙집·디자인 방향 고르기 (DESIGN-RAIL-HOME · 옛 직접 링크 유지).' },
  { href: '/setup', category: 'provider-onboarding', reason: 'LLM provider 온보딩 진입점.' },
  { href: '/setup/done', category: 'provider-onboarding-complete', reason: 'LLM provider 온보딩 완료 화면.' },
  { href: '/', category: 'root-welcome', reason: '첫 방문자를 위한 루트 welcome 화면.' },
  { href: '/404', category: 'error-page', reason: '오류 페이지.' },
];

export const SIDEBAR_NAV_ITEMS: readonly SidebarNavItem[] = [
  { group: 'talk', href: '/chat', label: 'Chat', hint: 'Chat (streaming · multimodal · mic)', icon: MessageSquare },
  { group: 'rooms', href: '/rooms', label: 'Rooms', hint: 'Rooms — members of your space and invited agents (@codex · @claude)', icon: Hash },
  { group: 'work', href: '/live-run', label: 'Run view', hint: 'One harness run as it happens — nodes and edges (live · replay)', icon: GitBranch },
  { group: 'work', href: '/board', label: 'My board', hint: 'Progress and briefings for your own apps', icon: LayoutGrid },
  { group: 'make', href: '/term', label: 'Terminal', hint: 'Terminal + agent dock', icon: TerminalSquare },
  { group: 'make', href: '/editor', label: 'Graphs', hint: 'Write and edit graphs — work nodes · run-step nodes', icon: GitBranch },
  { group: 'make', href: '/apps', label: 'Apps', hint: 'Find and run apps', icon: LayoutGrid },
  { group: 'make', href: '/design', label: 'Design', hint: 'Design — start in words, recent projects, Check', icon: Palette },
  { group: 'files', href: '/vault', label: 'Obsidian notes', hint: 'Vault — Obsidian notes (browse · edit · search · graph)', icon: BookOpen },
  { group: 'files', href: '/voice-notes', label: 'Voice notes', hint: 'Recordings by date · folders · export', icon: BookOpen },
  { group: 'settings', href: '/settings', label: 'Settings', hint: 'Environment + provider + theme', icon: Settings },
  { group: 'settings', href: '/credentials', label: 'Credentials', hint: 'Credential slots in the Nexus vault', icon: Settings },
] as const;

/** DESKTOP-HOME-FIRST-SCREEN — rail items only the desktop window shows (its policy decides · a browser tab never lists them). */
export const DESKTOP_RAIL_EXTRA_ITEMS: readonly SidebarNavItem[] = [
  // DESKTOP-OVERVIEW-GRID — the first screen: every pane and chat across projects (Home stays, behind advanced).
  { group: 'talk', href: '/overview', label: 'Overview', hint: 'Every pane and chat across your projects', icon: LayoutDashboard },
  { group: 'talk', href: '/home', label: 'Home', hint: 'Home', icon: Home },
  // DESKTOP-HITL-CARD — Work on the desktop rail, with the «Needs you» badge (open decisions whose tier earns one).
  { group: 'work', href: '/work', label: 'Work', hint: 'Work', icon: LayoutGrid },
  // DESKTOP-COPILOT-VIEW — one goal and a folder, driven to done by the conductor (COPILOT-GOAL-CONDUCTOR).
  { group: 'work', href: '/copilot', label: 'Copilot', hint: 'Copilot — one goal, driven until every check passes', icon: Sparkles },
];
