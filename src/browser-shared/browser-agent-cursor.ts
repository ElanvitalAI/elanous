import desktopPolicy from '../../graphs/policies/desktop-browser.yaml';
import type { Cdp } from './browser-agent-actions.js';
import { cursorColorFor } from './browser-cursor-members.js';
import { stepCaption } from './browser-step-caption.js';

export type CursorStatus = 'cursor_shown' | 'cursor_failed';
export interface CursorTarget {
  x: number;
  y: number;
  label?: string;
}
export type CursorPreview = (action: 'click' | 'type' | 'scroll', target: CursorTarget, paused?: boolean) => Promise<boolean>;

const policy = desktopPolicy.spaces.cursor;
const worldName = 'elanous-cursor';
const trailPoints = Math.max(2, Math.min(64, Math.floor(Number(policy.trail_points) || 2)));
const trailWidth = Math.max(1, Math.min(8, Number(policy.trail_width_px) || 1));

async function cursorContext(cdp: Cdp): Promise<number> {
  const tree = await cdp('Page.getFrameTree');
  const frameId = (tree.frameTree as { frame?: { id?: string } } | undefined)?.frame?.id;
  if (!frameId) throw new Error('The browser has no page frame');
  const world = await cdp('Page.createIsolatedWorld', { frameId, worldName });
  if (typeof world.executionContextId !== 'number') throw new Error('The browser cursor could not open its isolated world');
  return world.executionContextId;
}

export function browserCursor(cdp: Cdp, active = () => true) {
  let context: number | undefined;
  let generation = 0;
  return {
    /** Draw this step's marker. Returns the step's token (for settle/hide) — false when nothing was drawn. */
    async show(action: Parameters<CursorPreview>[0], target: CursorTarget, paused = false, member?: string, locale?: string): Promise<number | false> {
      const current = ++generation;
      if (!active()) return false;
      const contextId = await cursorContext(cdp);
      if (current !== generation || !active()) return false;
      context = contextId;
      const color = cursorColorFor(member);
      const label = stepCaption({ action, target: target.label, irreversible: paused, locale }).slice(0, policy.bubble_length);
      // A paused marker has no timer: it waits for the person's decision and goes on handoff, the next action, the person's
      // tab, closing the pane, or navigation (the document it lives in goes away).
      const params = { member: member ?? '', id: current, x: target.x, y: target.y, label, color, paused, dwell: paused ? 0 : policy.dwell_ms };
      const result = await cdp('Runtime.evaluate', {
        contextId,
        returnByValue: true,
        expression: `(({ member, id, x, y, label, color, paused, dwell }) => {
          // Drawings land in step order: an older step's late drawing never replaces a newer step's marker.
          if ((globalThis.elanousCursorTop ?? 0) > id) return 'stale';
          globalThis.elanousCursorTop = id;
          globalThis.removeElanousCursor?.();
          const host = document.createElement('div');
          (globalThis.elanousCursorHosts ??= new WeakSet()).add(host);
          host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; pointer-events: none !important; z-index: ${policy.layer} !important';
          host.setAttribute('aria-hidden', 'true');
          const root = host.attachShadow({ mode: 'closed' });
          const cursor = document.createElement('div');
          cursor.style.cssText = 'position: absolute; transform: translate(-50%, -50%); display: grid; place-items: center; width: ${policy.marker_size_px}px; height: ${policy.marker_size_px}px; border-radius: ' + (paused ? '${policy.paused_radius_px}px' : '50%') + '; background: ' + color + '; color: black; font: bold ${policy.font_size_px}px system-ui; box-shadow: 0 0 0 ${policy.outline_px}px white;';
          cursor.style.left = x + 'px';
          cursor.style.top = y + 'px';
          cursor.textContent = paused ? 'Ⅱ' : '↖';
          const bubble = document.createElement('div');
          bubble.textContent = label;
          bubble.style.cssText = 'max-width: ${policy.max_bubble_width}; overflow: hidden; text-overflow: ellipsis; position: absolute; inset-inline-start: 100%; inset-block-start: 100%; white-space: nowrap; background: ' + color + '; color: black; border-radius: ${policy.paused_radius_px}px; padding: ${policy.bubble_padding_px}px; font: ${policy.font_size_px}px system-ui;';
          cursor.append(bubble);
          root.append(cursor);
          // Screen capture sees the same bounded trajectory as the person. Only coordinates are retained;
          // labels and typed values never enter the trail. A different driver starts a new trajectory.
          const previous = globalThis.elanousCursorTrail;
          const points = previous?.member === member ? previous.points : [];
          points.push([x, y]);
          points.splice(0, Math.max(0, points.length - ${trailPoints}));
          globalThis.elanousCursorTrail = { member, points };
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.style.cssText = 'position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; pointer-events: none;';
          const trail = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
          trail.setAttribute('points', points.map(p => p.join(',')).join(' '));
          trail.setAttribute('fill', 'none');
          trail.setAttribute('stroke', color);
          trail.setAttribute('stroke-width', '${trailWidth}');
          trail.setAttribute('stroke-linejoin', 'round');
          trail.setAttribute('stroke-linecap', 'round');
          svg.append(trail);
          root.append(svg);
          cursor.style.zIndex = '1';
          document.documentElement.append(host);
          if (bubble.getBoundingClientRect().right > innerWidth) {
            bubble.style.insetInlineStart = 'auto';
            bubble.style.insetInlineEnd = '100%';
          }
          if (bubble.getBoundingClientRect().bottom > innerHeight) {
            bubble.style.insetBlockStart = 'auto';
            bubble.style.insetBlockEnd = '100%';
          }
          const timer = dwell > 0 ? setTimeout(remove, dwell) : undefined;
          const removers = globalThis.elanousCursorRemovers ??= {};
          function onMove(event) { if (event.isTrusted) remove(); }
          document.addEventListener('mousemove', onMove, true);
          function remove() {
            clearTimeout(timer);
            document.removeEventListener('mousemove', onMove, true);
            host.remove();
            delete removers[id];
            if (globalThis.removeElanousCursor === remove) delete globalThis.removeElanousCursor;
          }
          removers[id] = remove;
          globalThis.removeElanousCursor = remove;
          return true;
        })(${JSON.stringify(params)})`,
      });
      const drawnValue = (result.result as { value?: unknown } | undefined)?.value;
      if (!result.exceptionDetails && drawnValue === 'stale') return false;
      if (result.exceptionDetails || drawnValue !== true) {
        throw new Error('The browser cursor could not be displayed');
      }
      // A hide (handoff · the person took over · a newer step) that ran while this one was drawing wins: take it down.
      if (current !== generation || !active()) {
        // Only THIS drawing: a newer step's marker (drawn after it) stays.
        await cdp('Runtime.evaluate', { contextId, expression: `globalThis.elanousCursorRemovers?.[${current}]?.()` }).catch(() => undefined);
        return false;
      }
      if (!paused) await new Promise<void>((resolve) => setTimeout(resolve, policy.preview_ms));
      return current;
    },
    /** The step's receipt is written: take ITS marker down shortly after (a newer preview is left alone). */
    settle(token: number): void {
      setTimeout(() => { void this.hide(token); }, policy.clear_after_receipt_ms);
    },
    /** Take the marker down — with a token, only if no newer preview replaced that one. */
    async hide(token?: number): Promise<void> {
      // An older step's token (a newer preview started — even one that then failed to draw): remove only that old drawing
      // by its id; the newer step keeps the context and its own marker.
      const stale = token !== undefined && token !== generation;
      if (!stale) generation++;
      const contextId = context;
      if (!stale && token === undefined) context = undefined;
      if (contextId === undefined) return;
      // In the page too, a step removes only ITS drawing (by id): a newer marker drawn while this command was on its way stays.
      // No token (handoff · the person took over · pane closed) = every marker goes.
      const expression = token !== undefined
        ? `globalThis.elanousCursorRemovers?.[${token}]?.()`
        : 'Object.values(globalThis.elanousCursorRemovers ?? {}).forEach((remove) => remove()); globalThis.removeElanousCursor?.(); delete globalThis.elanousCursorTrail';
      try {
        await cdp('Runtime.evaluate', { contextId, expression });
      } catch {
        // Leaving the document or detaching the debugger also removes or expires the overlay.
      }
    },
  };
}

/** Decided stop cards waiting for a late marker registration: only the newest few matter (a registration follows its
 *  decision within one step), so older ones are dropped and the set never grows over a long run. */
export function trimDecided(set: Set<string>, keep: number = Number(policy.decided_cards_kept) || 1): void {
  for (const id of set) { if (set.size <= keep) break; set.delete(id); }
}
