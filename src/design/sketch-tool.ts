// DRAW-TOGETHER — «이 구조를 그려 줘» in the chat: a drawing sheet opens over the talk on the person's own screen and the AI draws in it (draw-ask.ts).
// This tool only says WHAT is to be drawn; nothing is written and nothing is sent. The sheet never opens by itself: the person's own sentence of this turn has to
// hold the words that ask for it, so a page, a file or an Automation cannot open one.
import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { debug } from '../debug/log.js';
import { plain } from './drawing-change.js';
import { DRAWING_WISH_MOST } from './docs/excalidraw-ask.js';

export const SKETCH_TOOL = 'draw_sketch';

/** One turn's surface with the sketch; `line` is what the person wrote, undefined when no person did. */
export function withSketch(surface: DaemonToolSurface, line: string | undefined): DaemonToolSurface {
  let opened = false;
  const sketch = (args: Record<string, unknown>): Record<string, unknown> => {
    const asked = plain(typeof args.asked === 'string' ? args.asked : ''), about = typeof args.about === 'string' ? args.about.trim() : '';
    if (line === undefined || !asked || !plain(line).includes(asked)) return { ok: false, code: 'not-asked', message: 'The person did not ask for a drawing in this message. No sheet was opened. You may offer one in one short line and wait for their answer.' };
    if (opened) return { ok: false, code: 'once', message: 'The sheet is already open in this answer. The person can ask for more there.' };
    opened = true;
    const wish = [line.trim(), about && `What this is about, from the talk:\n${about}`].filter(Boolean).join('\n\n').slice(0, DRAWING_WISH_MOST);
    debug.log('draw.sketch', 'asked', { chars: wish.length, about: about.length });
    return { ok: true, sketch: { wish }, happened: 'The drawing appears now on a sheet over the chat, one shape after another; the person can draw there too and attach it. Say so in one short sentence. Do not draw it a second time in words, letters or a code block.' };
  };
  return {
    ...surface,
    specs: [...surface.specs, {
      name: SKETCH_TOOL, alwaysLoad: true,
      description: 'Draw for the person on a sheet over the chat: a structure, a flow, how things hang together, an explanation with arrows. Use it when the person asks you to draw or sketch such a thing («이 구조를 그려 줘»), or says yes to a sketch you offered. '
        + 'When words are not enough you may offer a sketch in one short line; never open it unasked. A screen, a poster or a logo is design_change.',
      parameters: { type: 'object', properties: {
        asked: { type: 'string', description: 'The words of the person\'s message that ask for the drawing, exactly as written there.' },
        about: { type: 'string', description: 'What is to be on it when their sentence points at something said earlier: the parts by name and how they are connected, a few lines. The one who draws does not see this talk.' },
      }, required: ['asked'] },
    }],
    dispatch: async (name, args, ctx) => (name === SKETCH_TOOL ? sketch(args) : surface.dispatch(name, args, ctx)),
  };
}
