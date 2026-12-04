// DESKTOP-ELAN-STAGE — the effects layer of the chat's Elan stage: one canvas over the tiles, drawing the stage reducer's effects
// (src/work-canvas/elan-stage.ts) with the visual grammar of 내부 문서 `ELAN-STAGE-UX` §4. Ported from the clickable mock
// (seat-state/OP/elan-stage-ux · drawFx · pulse · flyCard · ripple · beam · divide · checks · bloom) — same curves, tails and glows.
//
// S: the reducer says what happened (pulse captain → design · a card flies · checks sweep · beams converge); something has to
//    draw it at 60 fps without a DOM node per effect.
// C: the mock drew from DOM rects and its own timers; the page needs the same look from the effect list alone, calm when idle
//    (no breathing loop) and safe when a tile disappears mid-flight.
// Q: a renderer that takes effects once, staggers bursts, follows tiles as they move, and tells its caller when to stop rAF?
// A: `createStageFx(policy)` → push(effects, now) · frame(ctx, layout, now, size) → alive? The caller runs requestAnimationFrame
//    only while frame() returns true. Nothing here touches the DOM; the 2D context is passed in (a recording fake in tests).
//
// 세 얼굴: 관측 = `drawn()` counts per kind (the page logs a sampled `[desktop] stage … drawn=` line) / 판단 근거 = each queued
//          effect keeps its StageEffect (id · seq) / 수복과 인계 = a tile missing from the layout ends its effect at once.

import type { StageEffect, StagePolicy } from '../../../../src/work-canvas/elan-stage';

export interface FxRect { x: number; y: number; w: number; h: number }
export interface FxPoint { x: number; y: number }
export type FxCanvas = Pick<CanvasRenderingContext2D,
  'setTransform' | 'clearRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'bezierCurveTo' | 'quadraticCurveTo' | 'closePath' | 'arc' | 'rect'
  | 'fill' | 'stroke' | 'fillRect' | 'fillText' | 'measureText' | 'setLineDash' | 'save' | 'restore' | 'createRadialGradient'
  | 'createLinearGradient' | 'strokeStyle' | 'fillStyle' | 'lineWidth' | 'globalAlpha' | 'lineCap' | 'font' | 'textBaseline'>;
export interface FxLayout {
  readonly stage: FxRect;
  readonly captain: string | null;
  /** Live member tiles (the membranes captain ↔ member). */
  readonly members: readonly string[];
  tile(id: string): FxRect | null;
  /** Where artifact cards land (the Work shelf strip). */
  readonly shelf: FxRect | null;
}
export interface StageFx {
  push(effects: readonly StageEffect[], nowMs: number): void;
  frame(ctx: FxCanvas, layout: FxLayout, nowMs: number, size: { w: number; h: number; dpr: number }): boolean;
  alive(): number;
  drawn(): Readonly<Record<string, number>>;
  clear(): void;
}

// ---- geometry (the mock's helpers) ----
export const ctr = (r: FxRect): FxPoint => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
export function edge(r: FxRect, to: FxPoint): FxPoint {
  const c = ctr(r);
  const dx = to.x - c.x;
  const dy = to.y - c.y;
  const sx = dx ? (r.w / 2 - 4) / Math.abs(dx) : 1e9;
  const sy = dy ? (r.h / 2 - 4) / Math.abs(dy) : 1e9;
  const s = Math.min(sx, sy, 1);
  return { x: c.x + dx * s, y: c.y + dy * s };
}
export const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const eout = (t: number): number => 1 - Math.pow(1 - t, 3);
export function bez(p0: FxPoint, p1: FxPoint, p2: FxPoint, p3: FxPoint, t: number): FxPoint {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}
export function curve(a: FxPoint, b: FxPoint, bend = 0.22, sign = 1): [FxPoint, FxPoint, FxPoint, FxPoint] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1;
  const nx = -dy / d;
  const ny = dx / d;
  const k = d * bend * sign;
  return [a, { x: a.x + dx * 0.3 + nx * k, y: a.y + dy * 0.3 + ny * k }, { x: a.x + dx * 0.7 + nx * k, y: a.y + dy * 0.7 + ny * k }, b];
}
export function hexA(hex: string, a: number): string {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
}

/** Which duration key of policy.effects.durationsMs an effect kind uses. */
export function durationKey(kind: StageEffect['kind']): string {
  switch (kind) {
    case 'crown': case 'join': case 'done': return 'join';
    case 'ask': case 'reply': return 'pulse';
    case 'goal': return 'flash';
    default: return kind;
  }
}

interface Live { readonly e: StageEffect; readonly start: number; readonly dur: number }

function roundRect(ctx: FxCanvas, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function glow(ctx: FxCanvas, p: FxPoint, r: number, color: string, a: number): void {
  const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
  g.addColorStop(0, hexA(color, a));
  g.addColorStop(1, hexA(color, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, 7);
  ctx.fill();
}

function countBadge(ctx: FxCanvas, p: FxPoint, n: number, color: string): void {
  if (n <= 1) return;
  ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = hexA(color, 0.9);
  ctx.fillText(`×${n}`, p.x + 8, p.y - 8);
}

/** The path of a pulse from tile a to tile b (or a loop above a when a === b). */
function pulsePath(a: FxRect, b: FxRect | null, sign: number): [FxPoint, FxPoint, FxPoint, FxPoint] {
  if (!b) {
    const s = { x: a.x + a.w * 0.3, y: a.y + 8 };
    const e = { x: a.x + a.w * 0.7, y: a.y + 8 };
    return [s, { x: s.x, y: a.y - 60 }, { x: e.x, y: a.y - 60 }, e];
  }
  return curve(edge(a, ctr(b)), edge(b, ctr(a)), 0.22, sign);
}

function drawPulse(ctx: FxCanvas, P: [FxPoint, FxPoint, FxPoint, FxPoint], t: number, color: string, size: number): FxPoint {
  const u = ease(Math.min(1, t));
  ctx.strokeStyle = hexA(color, 0.18 * (1 - Math.max(0, t - 0.8) * 5));
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(P[0].x, P[0].y);
  ctx.bezierCurveTo(P[1].x, P[1].y, P[2].x, P[2].y, P[3].x, P[3].y);
  ctx.stroke();
  for (let k = 16; k >= 0; k -= 1) {
    const p = bez(...P, Math.max(0, u - k * 0.018));
    ctx.fillStyle = hexA(color, (1 - k / 16) * 0.5);
    ctx.beginPath();
    ctx.arc(p.x, p.y, size * (1 - k / 22), 0, 7);
    ctx.fill();
  }
  const h = bez(...P, u);
  glow(ctx, h, size * 5, color, 0.55);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(h.x, h.y, size * 0.55, 0, 7);
  ctx.fill();
  return h;
}

function drawCard(ctx: FxCanvas, P: [FxPoint, FxPoint, FxPoint, FxPoint], t: number, color: string, label: string): FxPoint {
  const u = ease(Math.min(1, t));
  const p = bez(...P, u);
  glow(ctx, p, 26, color, 0.22);
  ctx.font = '500 11px ui-sans-serif, system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const w = Math.min(220, ctx.measureText(label).width + 26);
  const h = 22;
  ctx.save();
  ctx.globalAlpha = t > 0.9 ? Math.max(0, (1 - t) * 10) : 1;
  roundRect(ctx, p.x - w / 2, p.y - h / 2, w, h, 11);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = hexA(color, 0.55);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(p.x - w / 2 + 10, p.y, 3, 0, 7);
  ctx.fill();
  ctx.fillStyle = '#1b1f2e';
  ctx.fillText(label, p.x - w / 2 + 18, p.y, w - 24);
  ctx.restore();
  return p;
}

function drawRing(ctx: FxCanvas, r: FxRect, t: number, color: string, spread: number, width: number): void {
  const e = eout(Math.min(1, t));
  const o = e * spread;
  ctx.strokeStyle = hexA(color, (1 - t) * 0.7);
  ctx.lineWidth = width * (1 - t) + 0.5;
  roundRect(ctx, r.x - o, r.y - o, r.w + o * 2, r.h + o * 2, 14 + o);
  ctx.stroke();
}

export function createStageFx(policy: StagePolicy): StageFx {
  const queue: Live[] = [];
  const seen = new Set<number>();
  const drawnBy: Record<string, number> = {};
  let lastStart = -Infinity;
  const ringGapMs = 180; // the mock's ripple ring spacing

  const durOf = (e: StageEffect): number => policy.effects.durationsMs[durationKey(e.kind)] ?? policy.effects.durationsMs.flash!;

  return {
    push(effects, nowMs) {
      for (const e of effects) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        const start = Math.max(nowMs, lastStart + policy.effects.staggerMs);
        lastStart = start;
        if (e.kind === 'ripple') {
          for (let i = 0; i < policy.effects.rippleRings; i += 1) queue.push({ e, start: start + i * ringGapMs, dur: durOf(e) });
        } else queue.push({ e, start, dur: durOf(e) });
      }
    },
    alive: () => queue.length,
    drawn: () => drawnBy,
    clear() { queue.length = 0; lastStart = -Infinity; },
    frame(ctx, layout, nowMs, size) {
      ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      ctx.clearRect(0, 0, size.w, size.h);
      if (!queue.length) return false;
      // Calm membranes captain ↔ members, only while something moves.
      const cap = layout.captain ? layout.tile(layout.captain) : null;
      if (cap) {
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 5]);
        for (const id of layout.members) {
          const r = layout.tile(id);
          if (!r || id === layout.captain) continue;
          const a = edge(cap, ctr(r));
          const b = edge(r, ctr(cap));
          const P = curve(a, b, 0.12, 1);
          ctx.strokeStyle = 'rgba(91,91,214,0.10)';
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.bezierCurveTo(P[1].x, P[1].y, P[2].x, P[2].y, b.x, b.y);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        const f = queue[i]!;
        if (nowMs < f.start) continue;
        const t = (nowMs - f.start) / f.dur;
        if (t >= 1) { queue.splice(i, 1); continue; }
        const e = f.e;
        const color = e.color ?? policy.colors.fallback;
        const from = e.from ? layout.tile(e.from) : null;
        const to = e.to ? layout.tile(e.to) : null;
        let ok = true;
        switch (e.kind) {
          case 'pulse': {
            if (!from) { ok = false; break; }
            const targets = e.ids ? e.ids.map((id) => layout.tile(id)).filter((r): r is FxRect => !!r) : [];
            const size = e.size ?? policy.effects.pulse.minSize;
            if (e.ids) {
              if (!targets.length) { ok = false; break; }
              targets.forEach((r, j) => drawPulse(ctx, pulsePath(from, r, 1), Math.min(1, t * (1 + j * 0.05)), color, size * 0.7));
            } else if (!to) { ok = false; break; }
            else {
              const h = drawPulse(ctx, pulsePath(from, e.from === e.to ? null : to, (e.from ?? '') < (e.to ?? '') ? 1 : -1), t, color, size);
              countBadge(ctx, h, e.count, color);
              if (t > 0.85) drawRing(ctx, to, (t - 0.85) / 0.15, color, 6, 2); // border flash on receive
            }
            break;
          }
          case 'fly': case 'shelf': {
            const target = e.kind === 'shelf' ? layout.shelf : to;
            if (!from || !target) { ok = false; break; }
            const P = curve(ctr(from), ctr(target), 0.25, e.kind === 'shelf' ? -1 : 1);
            const p = drawCard(ctx, P, t, color, e.label ?? '');
            countBadge(ctx, p, e.count, color);
            break;
          }
          case 'ripple': {
            if (!to) { ok = false; break; }
            drawRing(ctx, to, t, color, 34, 2);
            break;
          }
          case 'beam': case 'collapse': {
            if (!to) { ok = false; break; }
            const c = to;
            for (const id of e.ids ?? []) {
              if (id === e.to) continue;
              const r = layout.tile(id);
              if (!r) continue;
              const a = edge(r, ctr(c));
              const b = edge(c, ctr(r));
              const P = curve(a, b, 0.1, 1);
              const grow = Math.min(1, t * 2.2);
              ctx.save();
              ctx.globalAlpha = t > 0.75 ? 1 - (t - 0.75) / 0.25 : 1;
              const gr = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
              gr.addColorStop(0, hexA(color, 0));
              gr.addColorStop(1, hexA(color, 0.55));
              ctx.strokeStyle = gr;
              ctx.lineWidth = 3 + grow * 3;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(a.x, a.y);
              ctx.bezierCurveTo(P[1].x, P[1].y, P[2].x, P[2].y, b.x, b.y);
              ctx.stroke();
              const elapsed = (nowMs - f.start) / 1000;
              for (let k = 0; k < 6; k += 1) {
                const p = bez(...P, (elapsed * 0.9 + k / 6) % 1);
                ctx.fillStyle = hexA(color, 0.9);
                ctx.beginPath();
                ctx.arc(p.x, p.y, 2.6, 0, 7);
                ctx.fill();
                glow(ctx, p, 10, color, 0.35);
              }
              ctx.restore();
            }
            const cc = ctr(c);
            const gl = ctx.createRadialGradient(cc.x, cc.y, 0, cc.x, cc.y, c.w * 0.7);
            gl.addColorStop(0, hexA(policy.colors.captainGlow, 0.22 * Math.sin(Math.min(1, t) * Math.PI)));
            gl.addColorStop(1, hexA(policy.colors.captainGlow, 0));
            ctx.fillStyle = gl;
            ctx.fillRect(c.x - 80, c.y - 80, c.w + 160, c.h + 160);
            break;
          }
          case 'divide': {
            if (!from || !to) { ok = false; break; }
            const ca = ctr(from);
            const cb = ctr(to);
            const u = ease(Math.min(1, t));
            const p2 = { x: ca.x + (cb.x - ca.x) * u, y: ca.y + (cb.y - ca.y) * u };
            const r = 34 + 10 * Math.sin(u * Math.PI);
            const neck = r * Math.max(0, 1 - u * 1.5);
            ctx.fillStyle = hexA(color, 0.16);
            ctx.strokeStyle = hexA(color, 0.6);
            ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.arc(ca.x, ca.y, r, 0, 7); ctx.fill(); ctx.stroke();
            ctx.beginPath(); ctx.arc(p2.x, p2.y, r, 0, 7); ctx.fill(); ctx.stroke();
            if (neck > 1) {
              const dx = p2.x - ca.x;
              const dy = p2.y - ca.y;
              const d = Math.hypot(dx, dy) || 1;
              const nx = -dy / d;
              const ny = dx / d;
              const m = { x: (ca.x + p2.x) / 2, y: (ca.y + p2.y) / 2 };
              ctx.beginPath();
              ctx.moveTo(ca.x + nx * r * 0.8, ca.y + ny * r * 0.8);
              ctx.quadraticCurveTo(m.x + nx * neck * 0.5, m.y + ny * neck * 0.5, p2.x + nx * r * 0.8, p2.y + ny * r * 0.8);
              ctx.lineTo(p2.x - nx * r * 0.8, p2.y - ny * r * 0.8);
              ctx.quadraticCurveTo(m.x - nx * neck * 0.5, m.y - ny * neck * 0.5, ca.x - nx * r * 0.8, ca.y - ny * r * 0.8);
              ctx.closePath();
              ctx.fill();
            }
            ctx.fillStyle = hexA(color, 0.9);
            ctx.beginPath(); ctx.arc(ca.x, ca.y, 5, 0, 7); ctx.fill();
            ctx.beginPath(); ctx.arc(p2.x, p2.y, 5, 0, 7); ctx.fill();
            break;
          }
          case 'checks': {
            if (!to) { ok = false; break; }
            const cc = { x: to.x + to.w / 2, y: to.y + to.h * 0.62 };
            const items = e.items ?? [];
            const elapsed = (nowMs - f.start) / 1000;
            items.forEach((it, j) => {
              const ang = -Math.PI / 2 + j * ((2 * Math.PI) / Math.max(3, items.length)) + elapsed * 0.6;
              const rr = 46 + eout(Math.min(1, t * 2)) * 10;
              const x = cc.x + Math.cos(ang) * rr;
              const y = cc.y + Math.sin(ang) * rr;
              ctx.globalAlpha = t > 0.8 ? (1 - t) * 5 : 1;
              ctx.fillStyle = it.ok ? policy.colors.ok : policy.colors.fail;
              ctx.beginPath(); ctx.arc(x, y, 7, 0, 7); ctx.fill();
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.8;
              ctx.beginPath();
              if (it.ok) { ctx.moveTo(x - 3, y); ctx.lineTo(x - 1, y + 2.5); ctx.lineTo(x + 3.5, y - 2.5); }
              else { ctx.moveTo(x - 2.5, y - 2.5); ctx.lineTo(x + 2.5, y + 2.5); ctx.moveTo(x + 2.5, y - 2.5); ctx.lineTo(x - 2.5, y + 2.5); }
              ctx.stroke();
              ctx.globalAlpha = 1;
            });
            break;
          }
          case 'bloom': {
            const s = layout.stage;
            const c = { x: s.x + s.w * 0.3, y: s.y + s.h * 0.45 };
            ctx.strokeStyle = hexA(policy.colors.captainGlow, 0.25 * (1 - t));
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(c.x, c.y, eout(Math.min(1, t)) * s.w * 0.7, 0, 7);
            ctx.stroke();
            break;
          }
          case 'autopsy': {
            if (!to) { ok = false; break; }
            const c = ctr(to);
            ctx.save();
            ctx.strokeStyle = hexA(color, 0.8 * (1 - t * 0.5));
            ctx.lineWidth = 2;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.arc(c.x, c.y, Math.max(to.w, to.h) * 0.5 + 6, t * Math.PI * 2, t * Math.PI * 2 + Math.PI * 1.8);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
            break;
          }
          case 'reply': {
            if (!to) { ok = false; break; }
            const s = layout.stage;
            const P = curve({ x: s.x + s.w / 2, y: s.y + s.h }, ctr(to), 0.18, 1);
            drawPulse(ctx, P, t, color, policy.effects.pulse.minSize);
            break;
          }
          default: { // crown · join · done · ask · goal · flash: one soft ring around the tile
            if (!to) { ok = false; break; }
            drawRing(ctx, to, t, color, 14, 2);
          }
        }
        if (!ok) { queue.splice(i, 1); continue; }
        drawnBy[e.kind] = (drawnBy[e.kind] ?? 0) + 1;
      }
      return queue.length > 0;
    },
  };
}
