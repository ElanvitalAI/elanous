// `/setup/done` "more setup?" 링크 표 (Phase 2 · 2026-05-19).
//
// 2026-07-07 분리: Next 15 static export 가 page.tsx 의 데이터 export
// ("SETUP_LINKS" is not a valid Page export field)를 거부 → 순수 데이터를
// co-located 모듈로 이동. 소비자: page.tsx + SettingsPanel.anchors.test.ts.

export interface SetupLinkCard {
  /** Anchor id Phase 3 에서 활성화 — 현재는 무시되고 `/settings` 로 navigates. */
  anchor: string;
  label: string;
  description: string;
  /** "안 쓰는 사람 많음" 카드는 collapsed 영역으로 (페르소나 등). */
  primary: boolean;
}

export const SETUP_LINKS: readonly SetupLinkCard[] = [
  // Primary — 많은 사용자가 곧장 셋업할 가능성
  {
    anchor: 'channels',
    label: 'Channels',
    description: 'Connect Telegram / Discord bots',
    primary: true,
  },
  {
    anchor: 'voice',
    label: 'Voice',
    description: 'TTS · STT models and voice settings',
    primary: true,
  },
  {
    anchor: 'ios',
    label: 'iOS / mobile',
    description: 'PWA install and iOS companion pairing',
    primary: true,
  },
  // Optional — 안 쓰는 사람 많음
  {
    anchor: 'providers',
    label: 'Agent providers',
    description: 'Browse and add ACP providers alongside built-in providers',
    primary: false,
  },
  {
    anchor: 'personas',
    label: 'Personas',
    description: 'Edit 4 personas (default · contrarian · pragmatist · sage)',
    primary: false,
  },
  {
    anchor: 'tools',
    label: 'Tool surface',
    description: 'Tools available to chat (readonly / chat / webterm / all)',
    primary: false,
  },
  {
    anchor: 'advanced',
    label: 'Advanced',
    description: 'Model tier · budget guard · OCR · 17 other cards',
    primary: false,
  },
];
