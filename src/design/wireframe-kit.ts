/**
 * DESIGN-WIREFRAME-KIT — ready screen sizes and 16 wireframe part groups for the drawing board.
 * Every part uses greys and one accent colour (#2563eb), real Korean/English words, and fits inside the given frame width.
 */
import type { NewLayer } from './canvas-ops.js';
import type { DesignDevice, DesignLayer } from './design-model.js';

export type WireframeLang = 'ko' | 'en';

export interface WireframeScreen {
  readonly id: 'phone' | 'tablet' | 'laptop';
  readonly label: string;
  readonly device: DesignDevice;
  readonly width: number;
  readonly height: number;
}

export const WIREFRAME_SCREENS: readonly WireframeScreen[] = [
  { id: 'phone', label: 'Phone', device: 'mobile', width: 390, height: 844 },
  { id: 'tablet', label: 'Tablet', device: 'desktop', width: 834, height: 1112 },
  { id: 'laptop', label: 'Laptop', device: 'web', width: 1440, height: 900 },
];

export interface WireframePartSpec {
  readonly id: string;
  readonly label: string;
  readonly build: (frameWidth: number, lang: WireframeLang) => NewLayer;
}

const G = {
  white: '#ffffff',
  surface: '#f4f4f5',
  border: '#e4e4e7',
  muted: '#d4d4d8',
  subtle: '#71717a',
  body: '#52525b',
  ink: '#18181b',
  accent: '#2563eb',
} as const;

const FONT = 'Pretendard Regular';
const FONT_B = 'Pretendard SemiBold';

const txt = (ko: string, en: string, lang: WireframeLang): string => (lang === 'ko' ? ko : en);
const padOf = (w: number): number => Math.min(16, Math.max(8, Math.floor(w * 0.04)));

const SEARCH_SVG = `<svg viewBox="0 0 24 24"><path d="M11 4a7 7 0 1 0 4.9 11.9l4.2 4.2 1.4-1.4-4.2-4.2A7 7 0 0 0 11 4zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10z" fill="#71717a"/></svg>`;
const MENU_SVG = `<svg viewBox="0 0 24 24"><path d="M3 6h18v2H3V6zm0 5h18v2H3v-2zm0 5h18v2H3v-2z" fill="#18181b"/></svg>`;
const IMAGE_SVG = `<svg viewBox="0 0 24 24"><path d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm2 11h12l-3.8-5-3 4-2.2-2.6L6 16zm3-7a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z" fill="#a1a1aa"/></svg>`;
const CHART_SVG = `<svg viewBox="0 0 240 80"><path d="M12 68h28V38H12v30zm44 0h28V22H56v46zm44 0h28V44h-28v24z" fill="#d4d4d8"/><path d="M144 68h28V14h-28v54zm44 0h28V30h-28v38z" fill="#2563eb"/></svg>`;

const group = (name: string, w: number, h: number, children: readonly NewLayer[], fill: string = G.white, stroke?: string): NewLayer => ({
  name,
  kind: 'container',
  at: { x: 0, y: 0, w, h },
  style: { ...(fill === G.white && !stroke ? {} : { fill }), ...(stroke ? { stroke, strokeWidth: 1 } : {}) },
  children,
});

export const WIREFRAME_PARTS: readonly WireframePartSpec[] = [
  {
    id: 'top-bar',
    label: 'Top bar',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), btnW = Math.min(64, Math.max(40, Math.floor(w * 0.16)));
      return group(txt('상단 바', 'Top bar', lang), w, 56, [
        { name: 'Menu', svg: MENU_SVG, at: { x: p, y: 18, w: 20, h: 20 } },
        { name: 'Title', kind: 'text', text: txt('홈', 'Home', lang), at: { x: p + 28, y: 16, w: Math.max(24, w - p * 2 - 32 - btnW), h: 24 }, style: { font: `${FONT_B} 16`, color: G.ink } },
        { name: 'Action', kind: 'button', text: txt('완료', 'Done', lang), at: { x: w - p - btnW, y: 12, w: btnW, h: 32 }, style: { fill: G.accent, color: G.white, font: `${FONT_B} 12`, radius: 6 } },
      ], G.white, G.border);
    },
  },
  {
    id: 'bottom-tabs',
    label: 'Bottom tabs',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), cols = 4, colW = Math.floor((w - p * 2) / cols);
      const labels = lang === 'ko' ? ['홈', '탐색', '알림', '내 정보'] : ['Home', 'Explore', 'Alerts', 'Profile'];
      return group(txt('하단 탭', 'Bottom tabs', lang), w, 64, labels.map((label, i) => ({
        name: label,
        kind: 'container',
        at: { x: p + i * colW, y: 8, w: colW, h: 48 },
        children: [
          { name: `${label} dot`, kind: 'container', at: { x: Math.max(2, Math.floor((colW - 18) / 2)), y: 4, w: 18, h: 18 }, style: { fill: i === 0 ? G.accent : G.muted, radius: 9 } },
          { name: `${label} text`, kind: 'text', text: label, at: { x: 2, y: 26, w: Math.max(12, colW - 4), h: 18 }, style: { font: `${FONT} 11`, color: i === 0 ? G.accent : G.subtle, align: 'center' } },
        ],
      })), G.white, G.border);
    },
  },
  {
    id: 'side-menu',
    label: 'Side menu',
    build: (fw, lang) => {
      const w = Math.max(80, Math.min(240, fw)), p = padOf(w), innerW = Math.max(40, w - p * 2);
      const items = lang === 'ko' ? ['대시보드', '프로젝트', '팀 멤버', '설정'] : ['Dashboard', 'Projects', 'Team', 'Settings'];
      return group(txt('사이드 메뉴', 'Side menu', lang), w, 280, [
        { name: 'Brand', kind: 'text', text: 'Elanous', at: { x: p, y: 20, w: innerW, h: 28 }, style: { font: `${FONT_B} 18`, color: G.ink } },
        ...items.map((item, i) => ({
          name: item,
          kind: 'button' as const,
          text: item,
          at: { x: p, y: 64 + i * 46, w: innerW, h: 38 },
          style: { fill: i === 0 ? G.accent : G.white, color: i === 0 ? G.white : G.body, font: `${FONT} 14`, align: 'left' as const, radius: 8 },
        })),
      ], G.surface, G.border);
    },
  },
  {
    id: 'big-heading',
    label: 'Big heading',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), innerW = Math.max(40, w - p * 2);
      return group(txt('큰 제목', 'Big heading', lang), w, 108, [
        { name: 'Tag', kind: 'text', text: txt('와이어프레임', 'WIREFRAME', lang), at: { x: p, y: 12, w: innerW, h: 18 }, style: { font: `${FONT_B} 11`, color: G.accent } },
        { name: 'Heading', kind: 'text', text: txt('새 화면을 빠르게 구성하세요', 'Build screens in minutes', lang), at: { x: p, y: 34, w: innerW, h: 36 }, style: { font: `${FONT_B} 22`, color: G.ink } },
        { name: 'Subtitle', kind: 'text', text: txt('준비된 부품을 눌러 화면을 채웁니다.', 'Pick ready parts to lay out your screen.', lang), at: { x: p, y: 74, w: innerW, h: 22 }, style: { font: `${FONT} 13`, color: G.subtle } },
      ]);
    },
  },
  {
    id: 'search',
    label: 'Search',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), innerW = Math.max(40, w - p * 2);
      return group(txt('검색창', 'Search', lang), w, 56, [
        { name: 'Search box', kind: 'input', at: { x: p, y: 8, w: innerW, h: 40 }, style: { fill: G.surface, stroke: G.border, strokeWidth: 1, radius: 10 } },
        { name: 'Search icon', svg: SEARCH_SVG, at: { x: p + 12, y: 19, w: 18, h: 18 } },
        { name: 'Placeholder', kind: 'text', text: txt('검색어를 입력하세요', 'Search...', lang), at: { x: p + 38, y: 18, w: Math.max(20, innerW - 48), h: 20 }, style: { font: `${FONT} 14`, color: G.subtle } },
      ]);
    },
  },
  {
    id: 'button-row',
    label: 'Button row',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), gap = 8, btnW = Math.max(28, Math.floor((w - p * 2 - gap) / 2));
      return group(txt('버튼 줄', 'Button row', lang), w, 56, [
        { name: 'Secondary', kind: 'button', text: txt('취소', 'Cancel', lang), at: { x: p, y: 8, w: btnW, h: 40 }, style: { fill: G.surface, color: G.ink, font: `${FONT_B} 14`, radius: 8 } },
        { name: 'Primary', kind: 'button', text: txt('저장하기', 'Save', lang), at: { x: p + btnW + gap, y: 8, w: btnW, h: 40 }, style: { fill: G.accent, color: G.white, font: `${FONT_B} 14`, radius: 8 } },
      ]);
    },
  },
  {
    id: 'input-form',
    label: 'Input form',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), innerW = Math.max(40, w - p * 2);
      return group(txt('입력 폼', 'Input form', lang), w, 212, [
        { name: 'Email label', kind: 'text', text: txt('이메일', 'Email', lang), at: { x: p, y: 12, w: innerW, h: 20 }, style: { font: `${FONT_B} 13`, color: G.ink } },
        { name: 'Email input', kind: 'input', text: 'name@company.com', at: { x: p, y: 36, w: innerW, h: 40 }, style: { fill: G.white, color: G.subtle, stroke: G.border, strokeWidth: 1, radius: 8 } },
        { name: 'Password label', kind: 'text', text: txt('비밀번호', 'Password', lang), at: { x: p, y: 88, w: innerW, h: 20 }, style: { font: `${FONT_B} 13`, color: G.ink } },
        { name: 'Password input', kind: 'input', text: '••••••••', at: { x: p, y: 112, w: innerW, h: 40 }, style: { fill: G.white, color: G.subtle, stroke: G.border, strokeWidth: 1, radius: 8 } },
        { name: 'Submit', kind: 'button', text: txt('로그인', 'Sign in', lang), at: { x: p, y: 164, w: innerW, h: 40 }, style: { fill: G.accent, color: G.white, font: `${FONT_B} 14`, radius: 8 } },
      ]);
    },
  },
  {
    id: 'card',
    label: 'Card',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), cardW = Math.max(40, w - p * 2), innerW = Math.max(24, cardW - 24);
      return group(txt('카드', 'Card', lang), w, 176, [
        {
          name: 'Card box',
          kind: 'container',
          at: { x: p, y: 8, w: cardW, h: 160 },
          style: { fill: G.white, stroke: G.border, strokeWidth: 1, radius: 12 },
          children: [
            { name: 'Thumb', kind: 'container', at: { x: 12, y: 12, w: innerW, h: 68 }, style: { fill: G.surface, radius: 8 } },
            { name: 'Card title', kind: 'text', text: txt('주요 업데이트', 'Featured update', lang), at: { x: 12, y: 90, w: innerW, h: 22 }, style: { font: `${FONT_B} 15`, color: G.ink } },
            { name: 'Card body', kind: 'text', text: txt('새 작업 흐름을 확인해 보세요.', 'Review the latest workflow draft.', lang), at: { x: 12, y: 116, w: innerW, h: 20 }, style: { font: `${FONT} 13`, color: G.subtle } },
          ],
        },
      ]);
    },
  },
  {
    id: 'card-grid',
    label: 'Card grid',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), gap = 10, colW = Math.max(28, Math.floor((w - p * 2 - gap) / 2));
      const titles = lang === 'ko' ? ['항목 하나', '항목 둘'] : ['Item one', 'Item two'];
      return group(txt('카드 그리드', 'Card grid', lang), w, 152, titles.map((title, i) => ({
        name: title,
        kind: 'container',
        at: { x: p + i * (colW + gap), y: 8, w: colW, h: 136 },
        style: { fill: G.white, stroke: G.border, strokeWidth: 1, radius: 10 },
        children: [
          { name: `${title} box`, kind: 'container', at: { x: 10, y: 10, w: Math.max(12, colW - 20), h: 64 }, style: { fill: G.surface, radius: 6 } },
          { name: `${title} label`, kind: 'text', text: title, at: { x: 10, y: 84, w: Math.max(12, colW - 20), h: 20 }, style: { font: `${FONT_B} 13`, color: G.ink } },
          { name: `${title} sub`, kind: 'text', text: txt('요약 설명', 'Short note', lang), at: { x: 10, y: 106, w: Math.max(12, colW - 20), h: 18 }, style: { font: `${FONT} 12`, color: G.subtle } },
        ],
      })));
    },
  },
  {
    id: 'list',
    label: 'List',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), rowW = Math.max(40, w - p * 2);
      const rows = lang === 'ko'
        ? [['첫 번째 항목', '방금 전'], ['두 번째 항목', '1시간 전'], ['세 번째 항목', '어제']]
        : [['First item', 'Just now'], ['Second item', '1h ago'], ['Third item', 'Yesterday']];
      return group(txt('목록', 'List', lang), w, 204, rows.map(([title, sub], i) => ({
        name: title,
        kind: 'container',
        at: { x: p, y: 8 + i * 64, w: rowW, h: 56 },
        style: { fill: G.white, stroke: G.border, strokeWidth: 1, radius: 10 },
        children: [
          { name: `${title} avatar`, kind: 'container', at: { x: 12, y: 12, w: 32, h: 32 }, style: { fill: G.surface, radius: 16 } },
          { name: `${title} title`, kind: 'text', text: title, at: { x: 54, y: 10, w: Math.max(20, rowW - 66), h: 18 }, style: { font: `${FONT_B} 14`, color: G.ink } },
          { name: `${title} sub`, kind: 'text', text: sub, at: { x: 54, y: 30, w: Math.max(20, rowW - 66), h: 16 }, style: { font: `${FONT} 12`, color: G.subtle } },
        ],
      })));
    },
  },
  {
    id: 'table',
    label: 'Table',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), innerW = Math.max(40, w - p * 2);
      const c1 = Math.floor(innerW * 0.45), c2 = Math.floor(innerW * 0.3), c3 = innerW - c1 - c2;
      const rows = lang === 'ko'
        ? [['이름', '상태', '날짜'], ['로그인 시안', '완료', '12/28'], ['결제 흐름', '진행 중', '12/27']]
        : [['Name', 'Status', 'Date'], ['Login draft', 'Ready', '12/28'], ['Checkout', 'Active', '12/27']];
      return group(txt('표', 'Table', lang), w, 132, rows.map(([a, b, c], r) => ({
        name: `Row ${r}`,
        kind: 'container',
        at: { x: p, y: 8 + r * 38, w: innerW, h: 38 },
        style: { fill: r === 0 ? G.surface : G.white, stroke: G.border, strokeWidth: 1 },
        children: [
          { name: 'Col 1', kind: 'text', text: a, at: { x: 8, y: 10, w: Math.max(12, c1 - 12), h: 18 }, style: { font: `${r === 0 ? FONT_B : FONT} 12`, color: G.ink } },
          { name: 'Col 2', kind: 'text', text: b, at: { x: c1 + 4, y: 10, w: Math.max(12, c2 - 8), h: 18 }, style: { font: `${FONT} 12`, color: r === 1 ? G.accent : G.body } },
          { name: 'Col 3', kind: 'text', text: c, at: { x: c1 + c2 + 4, y: 10, w: Math.max(12, c3 - 8), h: 18 }, style: { font: `${FONT} 12`, color: G.subtle, align: 'right' } },
        ],
      })));
    },
  },
  {
    id: 'picture-with-words',
    label: 'Picture with words',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), innerW = Math.max(40, w - p * 2);
      return group(txt('그림과 글', 'Picture with words', lang), w, 200, [
        { name: 'Picture box', kind: 'container', at: { x: p, y: 8, w: innerW, h: 116 }, style: { fill: G.surface, stroke: G.border, strokeWidth: 1, radius: 10 } },
        { name: 'Picture icon', svg: IMAGE_SVG, at: { x: Math.max(p, Math.floor((w - 36) / 2)), y: 48, w: 36, h: 36 } },
        { name: 'Caption title', kind: 'text', text: txt('제품 소개 이미지', 'Product showcase', lang), at: { x: p, y: 134, w: innerW, h: 22 }, style: { font: `${FONT_B} 15`, color: G.ink } },
        { name: 'Caption body', kind: 'text', text: txt('핵심 장면을 한눈에 보여줍니다.', 'Highlight the key screen clearly.', lang), at: { x: p, y: 160, w: innerW, h: 20 }, style: { font: `${FONT} 13`, color: G.subtle } },
      ]);
    },
  },
  {
    id: 'chat',
    label: 'Chat',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), bubbleW = Math.max(48, Math.floor((w - p * 2) * 0.75));
      return group(txt('대화', 'Chat', lang), w, 136, [
        {
          name: 'Incoming',
          kind: 'container',
          at: { x: p, y: 10, w: bubbleW, h: 50 },
          style: { fill: G.surface, radius: 12 },
          children: [{ name: 'In text', kind: 'text', text: txt('안녕하세요, 무엇을 도와드릴까요?', 'Hi, how can I help today?', lang), at: { x: 12, y: 14, w: Math.max(20, bubbleW - 24), h: 22 }, style: { font: `${FONT} 13`, color: G.ink } }],
        },
        {
          name: 'Outgoing',
          kind: 'container',
          at: { x: w - p - bubbleW, y: 72, w: bubbleW, h: 50 },
          style: { fill: G.accent, radius: 12 },
          children: [{ name: 'Out text', kind: 'text', text: txt('로그인 화면 초안 보여주세요.', 'Show me the login screen draft.', lang), at: { x: 12, y: 14, w: Math.max(20, bubbleW - 24), h: 22 }, style: { font: `${FONT} 13`, color: G.white } }],
        },
      ]);
    },
  },
  {
    id: 'chart-placeholder',
    label: 'Chart placeholder',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), cardW = Math.max(40, w - p * 2), innerW = Math.max(24, cardW - 24);
      return group(txt('차트 자리', 'Chart placeholder', lang), w, 168, [
        {
          name: 'Chart card',
          kind: 'container',
          at: { x: p, y: 8, w: cardW, h: 152 },
          style: { fill: G.white, stroke: G.border, strokeWidth: 1, radius: 10 },
          children: [
            { name: 'Chart title', kind: 'text', text: txt('주간 활성 사용자', 'Weekly active users', lang), at: { x: 12, y: 12, w: innerW, h: 18 }, style: { font: `${FONT} 12`, color: G.subtle } },
            { name: 'Metric', kind: 'text', text: '1,284', at: { x: 12, y: 32, w: innerW, h: 26 }, style: { font: `${FONT_B} 20`, color: G.ink } },
            { name: 'Bars', svg: CHART_SVG, at: { x: 12, y: 66, w: innerW, h: 72 } },
          ],
        },
      ]);
    },
  },
  {
    id: 'dialog',
    label: 'Dialog',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), boxW = Math.max(48, w - p * 2), innerW = Math.max(24, boxW - 24), gap = 8;
      const btnW = Math.max(20, Math.floor((innerW - gap) / 2));
      return group(txt('대화창', 'Dialog', lang), w, 168, [
        {
          name: 'Dialog box',
          kind: 'container',
          at: { x: p, y: 8, w: boxW, h: 152 },
          style: { fill: G.white, stroke: G.muted, strokeWidth: 1, radius: 12 },
          children: [
            { name: 'Dialog title', kind: 'text', text: txt('변경 사항 저장', 'Save changes?', lang), at: { x: 12, y: 16, w: innerW, h: 22 }, style: { font: `${FONT_B} 16`, color: G.ink } },
            { name: 'Dialog body', kind: 'text', text: txt('작성한 내용을 이 보드에 저장합니다.', 'Keep your latest edits on this board.', lang), at: { x: 12, y: 44, w: innerW, h: 36 }, style: { font: `${FONT} 13`, color: G.body } },
            { name: 'Cancel', kind: 'button', text: txt('닫기', 'Cancel', lang), at: { x: 12, y: 98, w: btnW, h: 38 }, style: { fill: G.surface, color: G.ink, font: `${FONT_B} 13`, radius: 8 } },
            { name: 'Confirm', kind: 'button', text: txt('확인', 'Confirm', lang), at: { x: 12 + btnW + gap, y: 98, w: btnW, h: 38 }, style: { fill: G.accent, color: G.white, font: `${FONT_B} 13`, radius: 8 } },
          ],
        },
      ]);
    },
  },
  {
    id: 'footer',
    label: 'Footer',
    build: (fw, lang) => {
      const w = Math.max(80, fw), p = padOf(w), innerW = Math.max(40, w - p * 2);
      return group(txt('바닥글', 'Footer', lang), w, 88, [
        { name: 'Links', kind: 'text', text: txt('이용약관 · 개인정보 · 도움말', 'Terms · Privacy · Help', lang), at: { x: p, y: 16, w: innerW, h: 20 }, style: { font: `${FONT} 12`, color: G.body, align: 'center' } },
        { name: 'Copyright', kind: 'text', text: '© 2026 Elanous', at: { x: p, y: 44, w: innerW, h: 18 }, style: { font: `${FONT} 12`, color: G.subtle, align: 'center' } },
      ], G.surface, G.border);
    },
  },
];

export function findWireframePart(id: string): WireframePartSpec | undefined {
  return WIREFRAME_PARTS.find((p) => p.id === id);
}

/** What a wireframe wears when it becomes a real screen: every grey of the kit has one colour of the product. */
export interface FrameDress { readonly ground: string; readonly card: string; readonly soft: string; readonly line: string; readonly quiet: string; readonly text: string; readonly subtle: string; readonly accent: string; readonly onAccent: string }

export function dressed(layer: DesignLayer, to: Partial<FrameDress>, shadow?: string): DesignLayer {
  const of = (hex: string | undefined, ink: boolean): string | undefined => {
    switch (hex?.toLowerCase()) {
      case G.white: return ink ? to.onAccent : to.card;
      case G.surface: return to.soft;
      case G.border: return to.line;
      case G.muted: return to.quiet;
      case G.subtle: case G.body: return to.subtle;
      case G.ink: return to.text;
      case G.accent: return to.accent;
      default: return undefined;
    }
  };
  const s = layer.style, fill = of(s?.fill, false), color = of(s?.color, true), stroke = of(s?.stroke, false);
  const lifted = shadow && layer.kind === 'container' && s?.stroke?.toLowerCase() === G.border && (s.radius ?? 0) >= 8 && !s.shadow; // not-policy: a card has round corners and a line; a bar and a row of a table have none
  return {
    ...layer,
    ...(s ? { style: { ...s, ...(fill ? { fill } : {}), ...(color ? { color } : {}), ...(stroke ? { stroke } : {}), ...(lifted ? { shadow: { x: 0, y: 6, blur: 18, colour: `${shadow}24` } } : {}) } } : {}),
    ...(layer.shape ? { shape: { ...layer.shape, paths: layer.shape.paths.map((p) => ({ ...p, fill: of(p.fill, false) ?? p.fill, ...(p.stroke ? { stroke: of(p.stroke, false) ?? p.stroke } : {}) })) } } : {}),
    ...(layer.children ? { children: layer.children.map((c) => dressed(c, to, shadow)) } : {}),
  };
}

/** The stand-in words of a part, in the order they are drawn. */
export function partWords(id: string, lang: WireframeLang = 'ko'): readonly string[] {
  const words: string[] = [], walk = (l: NewLayer): void => { if (l.text) words.push(l.text); l.children?.forEach(walk); };
  const part = buildWireframePart(id, 390, { lang }); // not-policy: the width of a phone; the words are the same at every width
  if (part) walk(part);
  return words;
}

export function withWords(layer: NewLayer, words: readonly string[]): NewLayer {
  let n = 0;
  const walk = (l: NewLayer): NewLayer => {
    const own = l.text ? words[n++]?.trim() : undefined;
    return { ...l, ...(own ? { text: own } : {}), ...(l.children ? { children: l.children.map(walk) } : {}) };
  };
  return walk(layer);
}

// the names in the list of layers, for a person who reads Korean
const NAMES: Readonly<Record<string, string>> = {
  Menu: '메뉴', Title: '제목', Action: '동작 버튼', Brand: '이름', Tag: '꼬리표', Heading: '큰 제목', Subtitle: '설명', 'Search box': '검색 칸', 'Search icon': '돋보기', Placeholder: '안내 글',
  Secondary: '보조 버튼', Primary: '주 버튼', 'Email label': '이메일 이름', 'Email input': '이메일 칸', 'Password label': '비밀번호 이름', 'Password input': '비밀번호 칸', Submit: '보내기 버튼',
  'Card box': '카드 상자', Thumb: '작은 그림', 'Card title': '카드 제목', 'Card body': '카드 글', 'Picture box': '그림 자리', 'Picture icon': '그림 표시', 'Caption title': '그림 제목', 'Caption body': '그림 설명',
  Incoming: '받은 말', 'In text': '받은 글', Outgoing: '보낸 말', 'Out text': '보낸 글', 'Chart card': '차트 상자', 'Chart title': '차트 제목', Metric: '숫자', Bars: '막대', 'Dialog box': '대화창 상자',
  'Dialog title': '대화창 제목', 'Dialog body': '대화창 글', Cancel: '닫기 버튼', Confirm: '확인 버튼', Links: '링크', Copyright: '저작권',
};
const ENDS: ReadonlyArray<readonly [string, string]> = [[' dot', ' 표시'], [' text', ' 글'], [' box', ' 상자'], [' label', ' 이름'], [' sub', ' 설명'], [' avatar', ' 얼굴'], [' title', ' 제목']];
function named(layer: NewLayer): NewLayer {
  const name = layer.name ?? '', end = ENDS.find(([e]) => name.endsWith(e));
  const own = NAMES[name] ?? (/^(Row|Col) \d+$/u.test(name) ? name.replace('Row', '줄').replace('Col', '칸') : end ? name.slice(0, -end[0].length) + end[1] : name);
  return { ...layer, ...(own ? { name: own } : {}), ...(layer.children ? { children: layer.children.map(named) } : {}) };
}

export function buildWireframePart(id: string, frameWidth: number, options: { readonly lang?: WireframeLang } = {}): NewLayer | null {
  const part = findWireframePart(id);
  if (!part) return null;
  const built = part.build(frameWidth, options.lang ?? 'ko');
  return (options.lang ?? 'ko') === 'ko' ? named(built) : built;
}
