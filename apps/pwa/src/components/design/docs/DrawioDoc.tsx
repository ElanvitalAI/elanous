'use client';
import { useEffect, useState } from 'react';
import { read, type DocViewProps } from '@/lib/design/design-docs-client';
import { readDrawio, type DrawCell, type DrawPage } from '@/lib/design/drawio-read';
import { center, knownShape, position, safeColor, shapeOf, unknownShapes } from '@/lib/design/drawio-svg';
import { useWords } from '@/lib/screen-words';

function Picture({ page, zoom }: { page: DrawPage; zoom: number }) {
  const cells = page.cells, vertices = cells.filter(c => c.vertex), edges = cells.filter(c => c.edge);
  const maxX = Math.max(400, ...vertices.map(c => position(c, cells).x + c.width + 40), ...edges.flatMap(c => c.points.map(p => p.x + 40))); // not-policy: minimum drawing area and margin
  const maxY = Math.max(300, ...vertices.map(c => position(c, cells).y + c.height + 40), ...edges.flatMap(c => c.points.map(p => p.y + 40))); // not-policy: minimum drawing area and margin
  const label = (c: DrawCell, x: number, y: number) => <text x={x} y={y} textAnchor="middle" dominantBaseline="middle" fill={safeColor(c.style.fontColor, '#1D2751')} fontSize={Number(c.style.fontSize) || 12}>{c.label.split('\n').map((line, i) => <tspan key={i} x={x} dy={i ? '1.2em' : 0}>{line}</tspan>)}</text>; // not-policy: default font size
  return <svg xmlns="http://www.w3.org/2000/svg" width={maxX * zoom} height={maxY * zoom} viewBox={`0 0 ${maxX} ${maxY}`} role="img">
    <defs><marker id="drawio-arrow" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M 0 0 L 10 5 L 0 10 Z" fill="#1D2751" /></marker></defs>
    {edges.map((c, i) => { const source = vertices.find(v => v.id === c.source), target = vertices.find(v => v.id === c.target); const points = [...(source ? [center(source, cells)] : []), ...c.points, ...(target ? [center(target, cells)] : [])]; const a = points[Math.floor((points.length - 1) / 2)], b = points[Math.ceil((points.length - 1) / 2)]; const mid = a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : undefined; return <g key={i}><polyline points={points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={safeColor(c.style.strokeColor, '#1D2751')} markerEnd={c.style.endArrow === 'none' ? undefined : 'url(#drawio-arrow)'} markerStart={c.style.startArrow && c.style.startArrow !== 'none' ? 'url(#drawio-arrow)' : undefined}/>{mid && label(c, mid.x, mid.y)}</g>; })}
    {vertices.map((c, i) => { const { x, y } = position(c, cells), w = c.width, h = c.height, shape = shapeOf(c), known = knownShape(c), fill = known ? safeColor(c.style.fillColor, '#ffffff') : '#dddddd', stroke = safeColor(c.style.strokeColor, '#1D2751'); const image = c.style.image ?? ''; return <g key={i}>
      {shape === 'ellipse' ? <ellipse cx={x+w/2} cy={y+h/2} rx={w/2} ry={h/2} fill={fill} stroke={stroke}/> : shape === 'rhombus' ? <polygon points={`${x+w/2},${y} ${x+w},${y+h/2} ${x+w/2},${y+h} ${x},${y+h/2}`} fill={fill} stroke={stroke}/> : shape === 'text' ? null : <rect x={x} y={y} width={w} height={h} rx={c.style.rounded === '1' || shape === 'cylinder' ? 10 : 0} fill={fill} stroke={stroke}/>}
      {shape === 'swimlane' && <line x1={x} y1={y+30} x2={x+w} y2={y+30} stroke={stroke}/>}
      {shape === 'image' && /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/iu.test(image) && <image href={image} x={x} y={y} width={w} height={h}/>}
      {label(known ? c : { ...c, label: `${shape}${c.label ? `: ${c.label}` : ''}` }, x+w/2, y+h/2)}
    </g>; })}
  </svg>;
}
export default function DrawioDoc({ client, path, onDirty }: DocViewProps) {
  const t = useWords(); const [pages, setPages] = useState<DrawPage[] | null>(null); const [failed, setFailed] = useState<string | null>(null); const [page, setPage] = useState(0); const [zoom, setZoom] = useState(1);
  useEffect(() => { let live = true; setPages(null); setFailed(null); setPage(0); onDirty(false); void read(client, path).then(async result => { if (!result.ok) { if (live) setFailed(result.reason === 'too-large' ? 'This file is too large to open here.' : 'This file could not be shown.'); return; } if (result.text === undefined) throw new Error('read'); const next = await readDrawio(result.text); if (!next.length) throw new Error('empty'); if (live) setPages(next); }).catch(() => { if (live) setFailed('This file could not be shown.'); }); return () => { live = false; }; }, [client, path, onDirty]);
  const current = pages?.[page];
  return <section className="flex h-full min-h-0 flex-col" data-el="design.docs.drawio"><div className="flex flex-wrap items-center gap-2 border-b p-2"><span>{t('.drawio file')}</span>{pages && <select aria-label={t('Diagram page')} value={page} onChange={e => setPage(Number(e.target.value))}>{pages.map((p, i) => <option key={i} value={i}>{p.name}</option>)}</select>}<button type="button" aria-label={t('Zoom out')} onClick={() => setZoom(z => Math.max(0.25, z / 1.25))}>−</button><span>{Math.round(zoom * 100)}%</span><button type="button" aria-label={t('Zoom in')} onClick={() => setZoom(z => Math.min(4, z * 1.25))}>+</button>{current && <span>{t('Shapes not drawn: {count}').replace('{count}', String(unknownShapes(current)))}</span>}</div>{failed ? <p>{t(failed)}</p> : current ? <div className="min-h-0 flex-1 overflow-auto bg-white" data-el="design.docs.picture"><Picture page={current} zoom={zoom}/></div> : <p>{t('Loading…')}</p>}</section>;
}
