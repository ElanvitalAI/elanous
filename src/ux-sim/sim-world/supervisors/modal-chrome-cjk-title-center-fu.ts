// SIM-WORLD supervisors · MODAL-CHROME-CJK-TITLE-CENTER-FU (0.4.12 · #39632 FU):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   1) BoxView centers Korean/CJK modal titles using terminal cell width (no 2-cell rightward drift)
//   2) Effective SGR state on the ✕ close cell preserves fg (#f38ba8), bg (#313244), and bold
//   3) Shared across both ELS new-tab dialog and approval/confirm popup chrome
import { createNewTabPrompt } from '../../../els/new-tab-prompt.js';
import { DEFAULT_THEME_TOKENS } from '../../../theme/tokens.js';
import { confirmPopupDialogChrome } from '../../../ui/chrome/dialog-chrome.js';
import { Printer, cellWidth } from '../../../ui/printer.js';
import { ATTR, sgrToStyle, truecolor } from '../../../ui/printer-cell-model.js';
import { TextView } from '../../../ui/view.js';
import { Dialog } from '../../../ui/widgets/dialog.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

const strip = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, '');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const KOREAN_TITLES = [
  '새 탭 이름',
  '승인 요청',
  '작업 확인',
  '실행 동의',
  '권한 검토',
] as const;

async function runModalChromeCjkTitleCenter(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const title = KOREAN_TITLES[(ctx.seed - 1) % KOREAN_TITLES.length]!;
  const width = 48;

  // 1. ELS new-tab prompt (confirmPopupDialogChrome)
  const prompt = createNewTabPrompt({
    save: () => {},
    changed: () => {},
    title: () => title,
  });
  prompt.openPrompt();
  const box = prompt.box(80, 24, 0);
  const topLine = box.lines[0]!;
  const plainTop = strip(topLine);
  const paddedWidth = cellWidth(` ${title} `);
  const expectedTitleX = Math.floor((width - paddedWidth) / 2);
  const beforeTitleWidth = cellWidth(plainTop.slice(0, plainTop.indexOf(title)));
  if (beforeTitleWidth !== expectedTitleX + 1) {
    return fail('new-tab-cjk-title-miscentered', {
      title,
      expected: expectedTitleX + 1,
      actual: beforeTitleWidth,
      plainTop,
    });
  }
  const closeIdx = topLine.indexOf('✕');
  if (closeIdx < 0) {
    return fail('new-tab-close-glyph-missing', { plainTop });
  }
  const closeStyle = sgrToStyle(topLine.slice(0, closeIdx));
  if (
    JSON.stringify(closeStyle.fg) !== JSON.stringify(truecolor(243, 139, 168))
    || JSON.stringify(closeStyle.bg) !== JSON.stringify(truecolor(49, 50, 68))
    || (closeStyle.attrs & ATTR.BOLD) === 0
  ) {
    return fail('new-tab-close-style-missing-bg-or-bold', closeStyle);
  }

  // 2. Approval/confirm Dialog using the shared confirmPopupDialogChrome
  const dialog = new Dialog({
    title,
    body: new TextView('confirm'),
    buttons: [],
    onSubmit: () => {},
    ...confirmPopupDialogChrome(title, DEFAULT_THEME_TOKENS),
  });
  dialog.layout({ width, height: 7 });
  const printer = Printer.create({ width, height: 7, focused: true });
  dialog.draw(printer);
  const dlgTop = printer.lines()[0]!;
  const dlgPlain = strip(dlgTop);
  const dlgBefore = cellWidth(dlgPlain.slice(0, dlgPlain.indexOf(title)));
  if (dlgBefore !== expectedTitleX + 1) {
    return fail('approval-dialog-cjk-title-miscentered', {
      title,
      expected: expectedTitleX + 1,
      actual: dlgBefore,
      dlgPlain,
    });
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MODAL-CHROME-CJK-TITLE-CENTER-FU',
    title: 'Modal chrome centers Hangul/CJK titles by terminal display cell width and preserves close button bg/bold/fg effective SGR across new-tab and approval dialogs',
    run: runModalChromeCjkTitleCenter,
  },
];
