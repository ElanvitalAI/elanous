'use client';

// SKYDIVE-DRAWS-IN-AN-APP — what the AI chose to draw, shown on the start card before the person's yes. The hand draws exactly these things.
import type { AppDrawing } from '../../../../../src/rtcu/draw-in-app/plan';
import { useWords } from '@/lib/screen-words';

export function DrawingToCome({ drawing }: { readonly drawing: AppDrawing }) {
  const t = useWords();
  return (
    <div data-el="draw.app.plan" className="space-y-1">
      <svg viewBox={`0 0 ${drawing.width} ${drawing.height}`} role="img" aria-label={drawing.things.flatMap((one) => (one.kind === 'arrow' ? [] : [one.kind === 'text' ? one.text : one.label])).join(', ')} className="w-full max-w-md rounded-md border border-border bg-background text-foreground">
        <defs><marker id="draw-app-tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="currentColor" /></marker></defs>
        {drawing.things.map((one, i) => one.kind === 'arrow'
          ? <line key={i} x1={one.from.x} y1={one.from.y} x2={one.to.x} y2={one.to.y} stroke="currentColor" strokeWidth={3} markerEnd="url(#draw-app-tip)" />
          : one.kind === 'text'
            ? <text key={i} x={one.x} y={one.y} textAnchor="middle" dominantBaseline="central" fontSize={22} fill="currentColor">{one.text}</text>
            : <g key={i}>
              {one.kind === 'round'
                ? <ellipse cx={one.x + one.width / 2} cy={one.y + one.height / 2} rx={one.width / 2} ry={one.height / 2} fill="none" stroke="currentColor" strokeWidth={3} />
                : <rect x={one.x} y={one.y} width={one.width} height={one.height} rx={14} fill="none" stroke="currentColor" strokeWidth={3} />}
              <text x={one.x + one.width / 2} y={one.y + one.height / 2} textAnchor="middle" dominantBaseline="central" fontSize={24} fill="currentColor">{one.label}</text>
            </g>)}
      </svg>
      <div>{t('It is drawn in a new Keynote file. Your own files are not touched, and nothing is saved.')}</div>
      <div>{t('Colors are left out. Press Esc twice to stop at any time.')}</div>
    </div>
  );
}
