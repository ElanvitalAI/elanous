'use client';

import { useEffect, useRef } from 'react';
import type { CanvasNode } from '@/lib/design/json-canvas';

/** A phone-sized reading of the existing lane groups; the file remains the source of truth. */
export function MapAsLanes({ nodes, onOpen, activeLane, highlighted }: { nodes: readonly CanvasNode[]; onOpen: (path: string, subpath?: string) => void; activeLane: { id: string } | null; highlighted: ReadonlySet<string> }) {
  const rows = useRef(new Map<string, HTMLDetailsElement>());
  useEffect(() => {
    const row = activeLane ? rows.current.get(activeLane.id) : undefined;
    if (row) { row.open = true; row.scrollIntoView?.({ block: 'nearest' }); }
  }, [activeLane]);
  const lanes = nodes.filter((node) => node.type === 'group' && node.id.startsWith('lane-')).sort((a, b) => a.x - b.x);
  return <div data-el="design.docs.map.lanes" className="min-h-0 flex-1 overflow-y-auto sm:hidden">
    {lanes.map((lane) => <details key={lane.id} ref={(row) => { if (row) rows.current.set(lane.id, row); else rows.current.delete(lane.id); }} data-lane={lane.id} className="border-b border-border">
      <summary className="cursor-pointer p-4 font-semibold">{lane.label}</summary>
      <div className="flex gap-3 overflow-x-auto p-4">
        {nodes.filter((node) => node.type === 'file' && node.file && !node.file.startsWith('board:') &&
          node.x + node.width / 2 >= lane.x && node.x + node.width / 2 <= lane.x + lane.width &&
          node.y + node.height / 2 >= lane.y && node.y + node.height / 2 <= lane.y + lane.height).map((node) =>
          <button key={node.id} type="button" data-lane-card={node.id} data-followed={highlighted.has(node.id) || undefined} onClick={() => onOpen(node.file!, node.subpath)} className={`min-w-48 shrink-0 rounded-lg border border-border bg-card p-4 text-left ${highlighted.has(node.id) ? 'ring-2 ring-primary' : ''}`}>
            {node.file!.slice(node.file!.lastIndexOf('/') + 1)}
          </button>)}
      </div>
    </details>)}
  </div>;
}
