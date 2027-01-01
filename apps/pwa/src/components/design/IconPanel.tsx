'use client';

import { createElement, useMemo, useState } from 'react';
import { icons } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import type { DesignShape } from '../../../../../src/design/free-canvas';

type IconNode = readonly [string, Readonly<Record<string, string | number>>];
type LucideEntry = { readonly render?: (props: Record<string, unknown>, ref: unknown) => { readonly props?: { readonly iconNode?: readonly IconNode[] } } };

const ALL_ICONS = Object.keys(icons).sort();
const SHOWN_MAX = 60; // not-policy: keep the icon grid fast in the popover

function nodeToPath(tag: string, attrs: Readonly<Record<string, string | number>>): string | null {
  const n = (k: string, fallback = 0): number => {
    const v = Number(attrs[k]);
    return Number.isFinite(v) ? v : fallback;
  };
  switch (tag) {
    case 'path':
      return typeof attrs.d === 'string' && attrs.d.trim() ? attrs.d : null;
    case 'circle': {
      const cx = n('cx'), cy = n('cy'), r = n('r');
      return r > 0 ? `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${r * 2} 0 a ${r} ${r} 0 1 0 ${-r * 2} 0` : null;
    }
    case 'ellipse': {
      const cx = n('cx'), cy = n('cy'), rx = n('rx'), ry = n('ry');
      return rx > 0 && ry > 0 ? `M ${cx - rx} ${cy} a ${rx} ${ry} 0 1 0 ${rx * 2} 0 a ${rx} ${ry} 0 1 0 ${-rx * 2} 0` : null;
    }
    case 'rect': {
      const x = n('x'), y = n('y'), w = n('width'), h = n('height');
      const rx = Math.min(n('rx', n('ry')), w / 2, h / 2);
      if (w <= 0 || h <= 0) return null;
      if (rx <= 0) return `M ${x} ${y} h ${w} v ${h} h ${-w} Z`;
      return `M ${x + rx} ${y} h ${w - rx * 2} a ${rx} ${rx} 0 0 1 ${rx} ${rx} v ${h - rx * 2} a ${rx} ${rx} 0 0 1 ${-rx} ${rx} h ${-(w - rx * 2)} a ${rx} ${rx} 0 0 1 ${-rx} ${-rx} v ${-(h - rx * 2)} a ${rx} ${rx} 0 0 1 ${rx} ${-rx} Z`;
    }
    case 'line':
      return `M ${n('x1')} ${n('y1')} L ${n('x2')} ${n('y2')}`;
    case 'polyline':
    case 'polygon': {
      const pts = String(attrs.points ?? '').trim().split(/[\s,]+/u).map(Number).filter(Number.isFinite);
      if (pts.length < 4) return null;
      const segs: string[] = [`M ${pts[0]} ${pts[1]}`];
      for (let i = 2; i + 1 < pts.length; i += 2) segs.push(`L ${pts[i]} ${pts[i + 1]}`);
      if (tag === 'polygon') segs.push('Z');
      return segs.join(' ');
    }
    default:
      return null;
  }
}

/** Convert a bundled Lucide icon into a stroke path layer that takes any colour. */
export function lucideIconToShape(name: string): DesignShape | null {
  const entry = (icons as Record<string, unknown>)[name] as LucideEntry | undefined;
  const nodes = entry?.render?.({}, null)?.props?.iconNode;
  if (!Array.isArray(nodes)) return null;
  const paths = nodes
    .map(([tag, attrs]) => nodeToPath(tag, attrs))
    .filter((d): d is string => Boolean(d))
    .map((d) => ({ d, fill: 'none' as const, stroke: '#111111', strokeWidth: 2 }));
  return paths.length > 0 ? { viewBox: [0, 0, 24, 24], paths } : null;
}

export function IconPanel({ onPick, onClose }: {
  readonly onPick: (name: string, shape: DesignShape) => void;
  readonly onClose: () => void;
}) {
  const t = useWords();
  const [query, setQuery] = useState('');
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? ALL_ICONS.filter((name) => name.toLowerCase().includes(q)) : ALL_ICONS;
    return list.slice(0, SHOWN_MAX);
  }, [query]);

  return (
    <div data-el="design.studio.icon-panel" className="absolute left-3 top-12 z-30 w-72 rounded-lg border border-border bg-background p-2.5 shadow-lg">
      <div className="mb-2 flex items-center gap-1.5">
        <input
          type="search"
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('Search icons')}
          aria-label={t('Search icons')}
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
        />
        <button type="button" onClick={onClose} aria-label={t('Close')} className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent">×</button>
      </div>
      {matches.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">{t('No icons found')}</p>
      ) : (
        <div className="grid max-h-60 grid-cols-6 gap-1 overflow-auto">
          {matches.map((name) => {
            const Icon = (icons as Record<string, unknown>)[name] as React.ComponentType<{ className?: string }>;
            return (
              <button
                key={name}
                type="button"
                title={name}
                aria-label={name}
                onClick={() => {
                  const shape = lucideIconToShape(name);
                  if (shape) onPick(name, shape);
                }}
                className="flex h-9 w-9 items-center justify-center rounded-md hover:bg-accent"
              >
                {createElement(Icon, { className: 'h-4 w-4' })}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
