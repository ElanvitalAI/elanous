import { drawPanelText, handlePanelTextEvent, layoutPanelText, type TextContext } from '../../../../apps/desktop/src/booth-studio/panel-text.js';
import type { SimWorldScenario } from '../types.js';

const measure = (text: string, font: string) => Array.from(text).length * Number(/(\d+)px/.exec(font)![1]) * 0.6;
function canvas() {
  const calls: unknown[][] = [];
  const ctx: TextContext = { fillStyle: '', font: '', textAlign: '', textBaseline: '', fillRect(...args) { calls.push(['background', this.fillStyle, ...args]); }, fillText(...args) { calls.push(['text', this.fillStyle, this.textAlign, this.textBaseline, ...args]); } };
  return { ctx, calls };
}
function scene(id: string, runChecks: (check: (name: string, actual: unknown, expected: unknown) => void) => void): SimWorldScenario {
  return { id, title: id, async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => { ctx.recorder.event('desktop.check', { name, actual, expected }); if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); };
    runChecks(check);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  } };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('BOOTH-PANEL-TEXT-FIT', check => {
    const result = layoutPanelText({ text: 'ACME Expo 2027 신제품 발표', panelSizeM: [3, 0.3] }, measure);
    check('layout accepted', result.ok, true); if (!result.ok) return;
    const { ctx, calls } = canvas(); drawPanelText(ctx, result);
    check('10:1 one line fits', [result.width, result.height, result.lines.length, result.fontSize <= 140, result.lines[0]!.width <= result.width - 2 * result.marginX], [2000, 200, 1, true, true]);
    check('background and text drawn', calls, [['background', '#ffffff', 0, 0, 2000, 200], ['text', '#111111', 'center', 'middle', 'ACME Expo 2027 신제품 발표', 1000, 100]]);
  }),
  scene('BOOTH-PANEL-TEXT-OVERFLOW', check => {
    const result = layoutPanelText({ text: '가'.repeat(500), panelSizeM: [3, 0.3] }, (text, font) => measure(text, font) * 4);
    check('overflow accepted', result.ok, true); if (!result.ok) return;
    check('minimum, wrapped, shortened and bounded', [result.fontSize, result.lines.length, result.notes.includes('shortened'), result.lines.at(-1)!.text.endsWith('…'), result.lines.every(l => l.width <= result.width - 2 * result.marginX && l.y - result.fontSize / 2 >= result.marginY && l.y + result.fontSize / 2 <= result.height - result.marginY)], [20, 7, true, true, true]);
  }),
  scene('BOOTH-PANEL-TEXT-REFUSE', check => {
    const results = ['', '   ', 'a'.repeat(501)].map(text => layoutPanelText({ text, panelSizeM: [3, 0.3] }, measure));
    check('empty and oversized refused', results.map(r => !r.ok && [r.reason, Boolean(r.status)]), [['empty', true], ['empty', true], ['too-long', true]]);
    const result = layoutPanelText({ text: 'ACME', panelSizeM: [3, 0.3], color: 'pink' }, measure);
    check('invalid color defaults', result.ok && [result.color, result.notes], ['#111111', ['color-defaulted']]);
  }),
  scene('BOOTH-PANEL-TEXT-EVENT', check => {
    const { ctx, calls } = canvas();
    const result = handlePanelTextEvent({ type: 'booth.panel-text.requested', panelId: 'fascia', input: { text: 'ACME', panelSizeM: [3, 0.3] } }, { ctx, measure });
    check('event draws and names file', [result.ok, result.fileName, calls.length], [true, 'fascia-text.png', 2]);
  }),
];
