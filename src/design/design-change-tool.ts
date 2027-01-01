// ROOMS-BOT-TOOLS (내부 문서 `ELANOUS-ROOMS` §8) — the chat's hand on a drawing of Elanous Design, and the hand of a bot in the person's own room.
//
// The person's own sentence is the yes when it says to change ONE drawing that is named in it or shared in this talk: the brain that draws then gets
// those words and nothing a page, a file or a bot said. Everything else is asked first. What the drawing was before stays in Design, so one press undoes it.
import { listDesignBoardRows, handleDesignBoards, type DesignBoardsRouteDeps } from '../nexus/api/design-boards.js';
import { DESIGN_BOARD_PATH_PREFIX, DESIGN_BOARDS_PATH } from '../nexus/api/rest-route-paths.js';
import { debug } from '../debug/log.js';
import type { ContentBlock } from '../llm.js';
import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { CANVAS_SILENCE_MS, CANVAS_WISH_MAX } from './canvas-ask.js';
import { drawingsMeant, once, plain, type Drawing, type DrawingChange } from './drawing-change.js';

export const DESIGN_CHANGE_TOOL = 'design_change';
const NEW_DRAWING = 'new';
const NAME_MAX = 60; // not-policy: a title that fits its card
const NAMED_MAX = 10; // not-policy: how many drawings are named when it is not clear which one is meant

export type SketchPage = Extract<ContentBlock, { type: 'image' }>;
const FROM_SKETCH = 'The pictures are the person\'s own sketch, drawn by hand. Draw the same thing cleanly as ONE frame: the same parts in the same places and order, every arrow from and to the same parts, every written word as it is written. Straighten, line up and space it well; add nothing that is not there and leave nothing out.';
const SKETCH_WORDS = 600; // not-policy: room kept for those words within one wish

export interface DesignChangeDeps {
  /** The person's own words of this turn; undefined when no person wrote (an Automation, work a tool began). */
  readonly line: string | undefined;
  readonly shared: () => readonly Drawing[];
  readonly approve: (args: { readonly drawing: string; readonly change: string }) => Promise<boolean>;
  readonly own?: () => readonly Drawing[];
  /** Where the drawings are, and the brain that draws; this computer's own when left out. */
  readonly boards?: Partial<DesignBoardsRouteDeps>;
  readonly onChanged?: (change: DrawingChange) => void;
  /** The sheets the person drew by hand in this talk; asked for only when the drawing is made from them. */
  readonly sketch?: () => Promise<readonly SketchPage[]>;
  /** Called while the brain writes the change: a big one takes minutes. */
  readonly onStep?: () => void;
}

export const ownDrawings = (): Drawing[] => listDesignBoardRows().boards.filter((b) => !b.archivedAt).map((b) => ({ id: b.id, title: b.title }));

/** One turn's surface with the drawing tool. */
export function withDesignChange(surface: DaemonToolSurface, deps: DesignChangeDeps): DaemonToolSurface {
  const refused = new Set<string>(), changed = new Set<string>();
  const change = async (args: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> => {
    const asked = typeof args.drawing === 'string' ? args.drawing.trim() : '', detail = typeof args.detail === 'string' ? args.detail.trim() : '';
    const shared = deps.shared(), all = once([...(deps.own ?? ownDrawings)(), ...shared]), meant = deps.line === undefined ? [] : drawingsMeant(deps.line, shared, all);
    const byName = asked ? all.filter((d) => plain(d.title) === plain(asked)) : [];
    const fresh = asked === NEW_DRAWING, name = (typeof args.name === 'string' ? args.name : '').replace(/\s+/gu, ' ').trim().slice(0, NAME_MAX);
    let target: Drawing | undefined = fresh ? { id: NEW_DRAWING, title: name || (deps.line ?? detail).replace(/\s+/gu, ' ').trim().slice(0, NAME_MAX) || 'Drawing' } : asked ? all.find((d) => d.id === asked) ?? (byName.length === 1 ? byName[0] : undefined) : meant.length === 1 ? meant[0] : undefined;
    if (!target) {
      return { ok: false, code: 'which', message: 'It is not clear which drawing is meant. Nothing was changed. Ask the person which one, by its name.',
        drawings: (byName.length ? byName : meant.length ? meant : all).slice(0, NAMED_MAX).map(({ id, title }) => ({ id, title })) };
    }
    if (changed.has(target.id)) return { ok: false, code: 'once', message: 'This drawing was already changed in this answer. Say what was done; the person can ask for more.' };
    const words = [deps.line, detail].filter(Boolean).join('\n').slice(0, CANVAS_WISH_MAX);
    if (!words) return { ok: false, code: 'what', message: 'Say in «detail» what to change.' };
    // A new drawing touches nothing the person has: their own sentence is the yes.
    const clear = fresh ? deps.line !== undefined : deps.line !== undefined && !detail && meant.length === 1 && meant[0]!.id === target.id;
    if (!clear) {
      const stays = { ok: false, code: 'not-approved', message: 'The person did not agree. The drawing is as it was. Do not try again in this answer; say so.' };
      if (refused.has(target.id)) return stays;
      if (!await deps.approve({ drawing: target.title, change: words })) { refused.add(target.id); return stays; }
    }
    if (signal.aborted) return { ok: false, code: 'stopped', message: 'Stopped. Nothing was changed.' };
    // Looked at before a document is made: without the sheet the brain would draw something of its own.
    const pages = fresh && args.sketch === true ? await deps.sketch?.() ?? [] : [];
    if (fresh && args.sketch === true && !pages.length) return { ok: false, code: 'no-sketch', message: 'There is no sketch in this talk that can still be opened. Nothing was drawn. Ask the person to attach it again.' };
    const wish = pages.length ? `${words.slice(0, CANVAS_WISH_MAX - SKETCH_WORDS)}\n${FROM_SKETCH}` : words;
    if (fresh) {
      const made = await (await handleDesignBoards(new Request(`http://localhost${DESIGN_BOARDS_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: target.title, steps: [], frames: [] }) }), DESIGN_BOARDS_PATH, deps.boards)).json() as { ok?: boolean; reason?: string; board?: { id: string; title: string } };
      if (!made.ok || !made.board) return { ok: false, code: 'failed', message: `No drawing was made: ${made.reason ?? 'Design did not answer'}` };
      changed.add(NEW_DRAWING);
      target = { id: made.board.id, title: made.board.title };
    }
    const started = Date.now(), path = `${DESIGN_BOARD_PATH_PREFIX}${encodeURIComponent(target.id)}`;
    const answer = await handleDesignBoards(new Request(`http://localhost${path}${target.project ? `?project=${encodeURIComponent(target.project)}` : ''}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'canvas-ask', text: wish, keepBoth: true }),
    }), path, {
      ...deps.boards,
      askEdit: deps.boards?.askEdit ?? (async (system, user, maxTokens) => {
        const said = await (await import('../llm.js')).streamLLM([{ role: 'system', content: system }, { role: 'user', content: pages.length ? [{ type: 'text', text: user }, ...pages] : user }], () => deps.onStep?.(), { ...(maxTokens ? { maxTokens } : {}), temperature: 0, streamIdleTimeoutMs: CANVAS_SILENCE_MS, signal });
        signal.throwIfAborted(); // stopped while it was thought about: nothing is written
        return said;
      }),
    });
    const body = await answer.json() as { ok?: boolean; why?: string; reason?: string; say?: string; changed?: boolean; frame?: string; board?: { title: string; revision: string }; kept?: { id: string; title: string } };
    debug.log('design.change', body.ok ? body.changed ? body.kept ? 'both-kept' : 'changed' : 'nothing' : 'failed', { board: target.id, asked: !clear, ms: Date.now() - started });
    if (!body.ok || !body.board) return { ok: false, code: 'failed', message: `${fresh ? `The drawing «${target.title}» is in Design but still empty` : 'Nothing was changed'}: ${body.why ?? body.reason ?? 'the drawing did not answer'}` };
    if (!body.changed) return { ok: true, happened: 'Nothing was changed.', said: body.say };
    changed.add(target.id);
    const drawing: DrawingChange = { board: target.id, title: body.board.title, revision: body.board.revision, ...(target.project ? { project: target.project } : {}), ...(body.frame ? { frame: body.frame } : {}), ...(body.kept ? { kept: body.kept } : {}), ...(fresh ? { made: true } : {}) };
    deps.onChanged?.(drawing);
    return { ok: true, drawing, said: body.say, happened: body.kept
      ? `Somebody changed «${drawing.title}» at the same time, so both versions are kept: theirs as «${drawing.title}», this one as «${body.kept.title}». Tell the person this in one short sentence.`
      : fresh ? `«${drawing.title}» is drawn. The person sees the picture under your answer and opens it in Design from there. Say in one short sentence what was drawn, and nothing about how.`
      : `«${drawing.title}» is changed. The person sees the new picture under your answer, with a button that takes it back. Say in one short sentence what changed, and nothing about how.` };
  };
  return {
    ...surface,
    specs: [...surface.specs, {
      name: DESIGN_CHANGE_TOOL, alwaysLoad: true,
      description: 'Draw in Elanous Design (a screen, a poster, a cover, a logo): a new drawing, or a change to one the person has. When they ask for a draft, a mockup or a wireframe that is not there yet, give «new» as the drawing and a short «name»; '
        + 'never write a picture file or a web page instead. Use it when the person asks for a change to a drawing they shared here or named, '
        + 'never when they only ask what you think of it. It works from the person\'s own words, so leave «detail» out when their sentence says what to change; '
        + 'add «detail» only when it needs something said earlier («as you proposed»), and then the person is asked first. One change of a drawing per answer.',
      parameters: { type: 'object', properties: {
        drawing: { type: 'string', description: 'The id in its address (board=…) or its name. Leave it out when only one was shared or named. «new» makes a new drawing.' },
        name: { type: 'string', description: 'Only for a new drawing: its name, a few words in the person\'s language.' },
        sketch: { type: 'boolean', description: 'true: draw cleanly, as a new drawing, what the person sketched by hand in this talk.' },
        detail: { type: 'string', description: 'What to change, when the person\'s sentence alone does not say it.' },
      } },
    }],
    dispatch: (name, args, ctx) => (name === DESIGN_CHANGE_TOOL ? change(args, ctx.signal) : surface.dispatch(name, args, ctx)),
  };
}
