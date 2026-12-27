export type SidebarRouteHref = `/${string}`;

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
  { href: '/bots', category: 'beta-direct-link', reason: 'One home for creating, inspecting, and stopping bots (BOTS-HOME-MAKE-ONE).' },
  { href: '/skydive-permissions', category: 'settings-subpage', reason: '데스크톱 설정과 앱 메뉴에서 여는 Skydive 시스템 권한 한 페이지.' },
  { href: '/credentials/register', category: 'settings-subpage', reason: '자격 금고 슬롯별 등록 화면.' },
  { href: '/credentials/register/claim', category: 'settings-subpage', reason: '일회용 소유자 등록 링크를 처리하는 화면.' },
  { href: '/apps/report', category: 'workflow-subflow', reason: '앱 화면에서 여는 공개 앱 신고 화면.' },
  { href: '/finance', category: 'workflow-subflow', reason: 'Finance studio opens from the studio switcher.' },
  { href: '/member/invite', category: 'workflow-subflow', reason: '회원 보드에서 여는 초대 링크 관리 화면.' },
  { href: '/studios/[id]', category: 'beta-direct-link', reason: 'Public studio pages are opened by direct link.' },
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
  { href: '/bots/detail', category: 'beta-direct-link', reason: '내 봇 목록에서 여는 봇 하나의 화면.' },
  { href: '/design/board', category: 'workflow-subflow', reason: 'Design 보드(ED3) — 홈의 최근 프로젝트 카드가 ?id= 로 연다 · 플로우 단계 ↔ 와이어프레임 (DESIGN-BOARD-FLOW-WIREFRAME).' },
  { href: '/design-check', category: 'workflow-subflow', reason: 'Design 화면의 «Check» 탭 — 규칙집·디자인 방향 고르기 (DESIGN-RAIL-HOME · 옛 직접 링크 유지).' },
  { href: '/setup', category: 'provider-onboarding', reason: 'LLM provider 온보딩 진입점.' },
  { href: '/headquarters', category: 'operator-direct-link', reason: '본부 소유자에게만 보이는 «본부» 항목(HeadquartersEntry)이 여는 화면 — 대표 결정 · 승인 대기 · 지난 결정 (HQ-MENU).' },
  { href: '/hq', category: 'operator-direct-link', reason: '회원 페이지의 «본부 열기» 가 한 번짜리 표를 들고 오는 화면.' },
  { href: '/setup/done', category: 'provider-onboarding-complete', reason: 'LLM provider 온보딩 완료 화면.' },
  { href: '/', category: 'root-welcome', reason: '첫 방문자를 위한 루트 welcome 화면.' },
  { href: '/404', category: 'error-page', reason: '오류 페이지.' },
];
