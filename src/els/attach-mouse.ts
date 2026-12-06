/** ELS-MOUSE (OP #100984): SGR 1006 마우스 — 파서와 화면 영역 해석(순수 함수). */

import type { KeyEvent } from './attach-keys.js';

/** SGR 1006 리포트: ESC [ < button ; x ; y (M|m) */
export interface MouseReport {
  readonly button: number;   // 0=좌 1=중 2=우 · |32 드래그 · |64 휠
  readonly x: number;        // 1 기반 열
  readonly y: number;        // 1 기준 행
  readonly release: boolean; // 'm' = release
  readonly bytes: string;    // 원본 시퀀스(통과용)
}

export type MouseSegment = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'mouse'; readonly report: MouseReport };

const SGR_MOUSE = /\u001b\[<(\d+);(\d+);(\d+)([Mm])/g;
const SGR_MOUSE_TAIL = /\u001b\[<[0-9;]*[Mm]?$/;

/** 스트림을 텍스트 세그먼트와 마우스 이벤트로 나눈다. 불완전한 SGR 꼬리는 보관해 다음 feed에 이어진다. */
export function splitMouse(text: string): { segments: readonly MouseSegment[]; pending: string } {
  const segments: MouseSegment[] = [];
  let at = 0;
  SGR_MOUSE.lastIndex = 0;
  for (let match = SGR_MOUSE.exec(text); match !== null; match = SGR_MOUSE.exec(text)) {
    if (match.index > at) segments.push({ kind: 'text', text: text.slice(at, match.index) });
    segments.push({ kind: 'mouse', report: { button: Number(match[1]), x: Number(match[2]), y: Number(match[3]), release: match[4] === 'm', bytes: match[0] } });
    at = match.index + match[0].length;
  }
  const rest = text.slice(at);
  const tail = SGR_MOUSE_TAIL.exec(rest);
  if (tail) {
    if (tail.index > 0) segments.push({ kind: 'text', text: rest.slice(0, tail.index) });
    return { segments, pending: tail[0] };
  }
  if (rest) segments.push({ kind: 'text', text: rest });
  return { segments, pending: '' };
}

/** 마우스 해석용 화면 배치: 사이드바 항목(행→첫 pane)·탭 범위·화면 크기. */
export interface MouseLayout {
  readonly cols: number;
  readonly rows: number;              // 화면 전체 행(1 기반; 마지막 행은 상태줄)
  readonly sidebarWidth: number;      // 0 = 사이드바 닫힘
  readonly sidebar: readonly { readonly y: number; readonly ws: string; readonly pane: string }[]; // y = 화면 행(1 기반)
  readonly sidebarNew?: { readonly y: number; readonly from: number; readonly to: number }; // ELS-SIDEBAR-HERDR-CLEAN: the word «new» in the list's last line (열 0 기반)
  readonly tabs: readonly { readonly from: number; readonly to: number; readonly pane: string }[]; // 탭 중앙 오프셋(0 기반)
  readonly plus?: { readonly from: number; readonly to: number }; // ELS-NEW-TAB-NAME-WIDGET: «+» 칸(중앙 0 기반)
  /** ELS-SCROLL-MOUSE: the side list's scrollbar (x = 1-based column, y = screen row of the first item row) when it overflows. */
  readonly sidebarScroll?: { readonly x: number; readonly y: number; readonly room: number; readonly total: number; readonly start: number };
  /** ELS-SIDE-SPLIT-SCROLL: the spaces region's own scroll (present only when the spaces exceed their region). */
  readonly spacesScroll?: { readonly x: number; readonly y: number; readonly room: number; readonly total: number; readonly start: number };
  /** ELS-SIDE-SPLIT-SCROLL: the screen row the agents region starts at — a wheel above it never moves the agents. */
  readonly agentsTop?: number;
  /** ELS-SCROLL-MOUSE: the tab row's «‹ n more» / «n more ›» cells (centre, zero-based). */
  readonly tabPrev?: { readonly from: number; readonly to: number };
  readonly tabNext?: { readonly from: number; readonly to: number };
}

export type MouseAction =
  | { readonly kind: 'select'; readonly pane: string }
  | { readonly kind: 'tab-menu'; readonly pane: string } // ELS-TAB-CONTEXT-MENU: a right press on a tab (top row or side list)
  | { readonly kind: 'new-tab' } // «+» 클릭: 새 탭 이름 입력줄을 연다
  | { readonly kind: 'scroll'; readonly lines: number } // 양수 = 과거로
  | { readonly kind: 'list-scroll'; readonly delta: number }   // ELS-SCROLL-MOUSE: side list by items (positive = down)
  | { readonly kind: 'list-jump'; readonly start: number }     // scrollbar click: show from this item
  | { readonly kind: 'spaces-scroll'; readonly delta: number } // ELS-SIDE-SPLIT-SCROLL: the spaces region by items
  | { readonly kind: 'spaces-jump'; readonly start: number }
  | { readonly kind: 'tab-scroll'; readonly delta: number }    // tab row by tabs (positive = right)
  | { readonly kind: 'passthrough'; readonly bytes: string };

const WHEEL_UP = 64, WHEEL_DOWN = 65, WHEEL_LEFT = 66, WHEEL_RIGHT = 67;
const RIGHT = 2;   // SGR button code of a plain right press. With shift/alt/ctrl bits it is not the tab menu: a terminal that
                   // shows its own menu on shift+right-click never reports it; one that does report it gets the old click (select).

/** 리포트를 화면 배치로 해석: 사이드바/탭 클릭은 선택, 휠은 스크롤백, 나머지는 pane 프로그램 통과. */
export function interpretMouse(report: MouseReport, layout: MouseLayout): MouseAction | null {
  const { x, y } = report;
  if (report.release || y >= layout.rows || x < 1 || x > layout.cols) return null;
  const wheel = report.button & 0x40;
  const left = layout.sidebarWidth > 0 ? layout.sidebarWidth + 1 : 0; // 사이드바 칸 + 구분선
  const overSidebar = layout.sidebarWidth > 0 && x <= layout.sidebarWidth;
  const overTabs = !overSidebar && y === 1 && layout.tabs.length > 0;
  if (wheel) {
    // ELS-SCROLL-MOUSE: the wheel over the side list scrolls the list; over the tab row (or a sideways wheel) scrolls the tabs.
    const step = report.button === WHEEL_UP || report.button === WHEEL_LEFT ? -1 : report.button === WHEEL_DOWN || report.button === WHEEL_RIGHT ? 1 : 0;
    // ELS-SIDE-WHEEL-REGION (대표 11-25 21:4x): the region decides FIRST. A wheel over the side list (or its divider) belongs
    // to the list — when the list fits (grouped mode folds groups until it fits) it does nothing, never the pane's scrollback.
    // Over the tab row it belongs to the tabs — nothing when the row does not overflow.
    if (overSidebar || (left > 0 && x === left)) {
      if (step === 0) return null;
      // ELS-SIDE-SPLIT-SCROLL: above the agents region (spaces · pinned head) the wheel moves the spaces when they overflow, else nothing.
      if (layout.agentsTop !== undefined && y < layout.agentsTop) {
        const own = layout.spacesScroll;
        return own && y >= own.y && y < own.y + own.room ? { kind: 'spaces-scroll', delta: step } : null;
      }
      return layout.sidebarScroll ? { kind: 'list-scroll', delta: step * 3 } : null;
    }
    if (overTabs) return (layout.tabPrev || layout.tabNext) && step !== 0 ? { kind: 'tab-scroll', delta: step } : null;
    if ((report.button === WHEEL_LEFT || report.button === WHEEL_RIGHT) && (layout.tabPrev || layout.tabNext) && step !== 0) return { kind: 'tab-scroll', delta: step };
    const lines = report.button === WHEEL_UP ? 3 : report.button === WHEEL_DOWN ? -3 : 0;
    return lines !== 0 ? { kind: 'scroll', lines } : null;
  }
  if (overSidebar) {
    const bar = layout.sidebarScroll;
    if (bar && x === bar.x && y >= bar.y && y < bar.y + bar.room) {
      const row = y - bar.y;
      const start = bar.total <= bar.room ? 0 : Math.max(0, Math.min(bar.total - bar.room, Math.round((row * (bar.total - bar.room)) / Math.max(1, bar.room - 1))));
      return { kind: 'list-jump', start };
    }
    const own = layout.spacesScroll;
    if (own && x === own.x && y >= own.y && y < own.y + own.room) {
      const row = y - own.y;
      return { kind: 'spaces-jump', start: Math.max(0, Math.min(own.total - own.room, Math.round((row * (own.total - own.room)) / Math.max(1, own.room - 1)))) };
    }
    const box = layout.sidebarNew;
    if (box && y === box.y && x - 1 >= box.from && x - 1 < box.to) return { kind: 'new-tab' };
    const hit = layout.sidebar.find((item) => item.y === y);
    return hit ? (report.button === RIGHT ? { kind: 'tab-menu', pane: hit.pane } : { kind: 'select', pane: hit.pane }) : null;
  }
  if (overTabs) {
    const col = x - left - 1; // 탭 범위는 중앙 0 기준
    if (layout.tabPrev && col >= layout.tabPrev.from && col < layout.tabPrev.to) return { kind: 'tab-scroll', delta: -1 };
    if (layout.tabNext && col >= layout.tabNext.from && col < layout.tabNext.to) return { kind: 'tab-scroll', delta: 1 };
    const tab = layout.tabs.find((t) => col >= t.from && col < t.to);
    if (layout.plus && col >= layout.plus.from && col < layout.plus.to) return { kind: 'new-tab' };
    if (tab && report.button === RIGHT) return { kind: 'tab-menu', pane: tab.pane };
    return tab ? { kind: 'select', pane: tab.pane } : { kind: 'passthrough', bytes: report.bytes };
  }
  return { kind: 'passthrough', bytes: report.bytes };
}

/** keys 라우터용: 마우스 리포트를 MouseEvent KeyEvent로 감싼다. */
export function mouseEvent(report: MouseReport): KeyEvent {
  return { kind: 'mouse', report };
}

/** ELS-WHEEL-HISTORY (herdr encode_mouse_wheel · encode_alternate_scroll): the bytes a wheel notch becomes for a pane that
 *  takes it itself. `x`/`y` are 1-based PANE coordinates (the els chrome to the left and above already taken off).
 *  `mouse-sgr` → SGR 1006 report · `mouse-x10` → legacy `ESC [ M` report · `arrows` → three ↑/↓ (alternate scroll).
 *  null for `host` (the els scrollback takes it) or a button that is not a wheel notch. */
export function wheelBytes(route: 'mouse-sgr' | 'mouse-x10' | 'arrows' | 'host', button: number, x: number, y: number): string | null {
  if (button !== WHEEL_UP && button !== WHEEL_DOWN) return null;
  const px = Math.max(1, x), py = Math.max(1, y);
  if (route === 'mouse-sgr') return `\u001b[<${button};${px};${py}M`;
  if (route === 'mouse-x10') return px > 223 || py > 223 ? null : `\u001b[M${String.fromCharCode(32 + button, 32 + px, 32 + py)}`;
  if (route === 'arrows') return (button === WHEEL_UP ? '\u001b[A' : '\u001b[B').repeat(3);
  return null;
}

/** ELS-DRAG-SELECT-OFFSET (대표 12-06): a press / drag / release for a pane program that takes the mouse itself, re-addressed
 *  to PANE cells. The terminal reports SCREEN cells (the side list, its divider and the tab row included); passed raw, the
 *  program (eln, Claude Code, vim …) started its own selection one row lower and a side-list width to the right of the pointer.
 *  `rect` = the pane's place on the screen (0-based left/top, as drawn) and its size; a pointer outside it is clamped to its
 *  edge. `mouse-x10` → the legacy `ESC [ M` report (a release is button 3, the shift/alt/ctrl bits kept); otherwise SGR 1006. */
export function paneMouseBytes(report: MouseReport, route: 'mouse-sgr' | 'mouse-x10' | 'arrows' | 'host',
  rect: { readonly left: number; readonly top: number; readonly cols: number; readonly rows: number }): string {
  const x = Math.max(1, Math.min(Math.max(1, rect.cols), report.x - rect.left));
  const y = Math.max(1, Math.min(Math.max(1, rect.rows), report.y - rect.top));
  if (route === 'mouse-x10') return x > 223 || y > 223 ? '' : `\u001b[M${String.fromCharCode(32 + (report.release ? (report.button & ~3) | 3 : report.button), 32 + x, 32 + y)}`;
  return `\u001b[<${report.button};${x};${y}${report.release ? 'm' : 'M'}`;
}

/** ELS-WHEEL-HISTORY (single-pane view · `els side attach <pane>`): the view now asks the terminal for SGR mouse reports, so
 *  every report is decided here and never reaches the pane raw. The pane sits at the top-left (same coordinates), the
 *  status line is the last row. A wheel follows the frame's route (the pane's own mouse report · ↑/↓ · els scrollback);
 *  other reports go to the pane only while it tracks its own mouse (a shell would print them as junk). A report split
 *  across two reads is held until its tail arrives. */
export function createPaneViewMouse(): { feed: (text: string, route: 'mouse-sgr' | 'mouse-x10' | 'arrows' | 'host', rows: number) => { send: string; scroll: number } } {
  let pending = '';
  return {
    feed(text, route, rows) {
      const split = splitMouse(pending + text);
      pending = split.pending;
      let send = '';
      let scroll = 0;
      for (const segment of split.segments) {
        if (segment.kind === 'text') { send += segment.text; continue; }
        const report = segment.report;
        if (report.y >= rows) continue;                                  // the status line takes no pointer
        if ((report.button & 0x40) !== 0) {
          if (report.release) continue;
          const bytes = wheelBytes(route, report.button, report.x, report.y);
          if (bytes !== null) send += bytes;
          else if (route === 'host') scroll += report.button === WHEEL_UP ? 3 : report.button === WHEEL_DOWN ? -3 : 0;
          continue;
        }
        if (route === 'mouse-sgr') send += report.bytes;
      }
      return { send, scroll };
    },
  };
}
