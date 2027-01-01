'use client';

import { useContext, useEffect, useState, type ReactNode } from 'react';
import { parse } from 'yaml';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { NexusClient } from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { DESKTOP_ELAN_CARDS_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import { CanvasAgentCard } from './CanvasAgentCard';
import { ElanSim } from './ElanSim';
import { useWords } from '@/lib/screen-words';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { visibleCanvasCards } from './canvas-card-audience';
import { canvasViewAdapter, type CanvasGraphSource } from './canvas-view-adapter';

type Card = { id: string; canvas?: string; canvasGraphs?: Record<string, CanvasGraphSource>; canvasUnits?: Record<string, CanvasGraphSource>; audience?: 'product' | 'hq' };


function Agent({ card, client }: { card: Card; client: NexusClient }) {
  const yaml = card.canvas!;
  const daemon = useContext(DaemonContext);
  const [simOpen, setSimOpen] = useState(false);
  const [graphs, setGraphs] = useState<Record<string, CanvasGraphSource>>(card.canvasGraphs ?? {});
  const [units, setUnits] = useState<Record<string, CanvasGraphSource>>(card.canvasUnits ?? {});
  useEffect(() => {
    let active = true;
    const view = canvasViewAdapter({ yaml, graphs: {} });
    if (!view) return;
    const ids = canvasViewAdapter({ yaml, graphs: card.canvasGraphs ?? {}, expanded: [view.id] })?.missing ?? [];
    void Promise.all(ids.map(async id => {
      try {
        const result = await client.getRunGraphYaml(id);
        const doc: unknown = parse(result.yaml);
        if (!doc || typeof doc !== 'object' || !Array.isArray((doc as CanvasGraphSource).nodes)) return null;
        return [id, doc as CanvasGraphSource] as const;
      } catch { return null; }
    })).then(rows => {
      if (!active) return;
      const loaded = { ...card.canvasGraphs, ...Object.fromEntries(rows.filter(row => row !== null)) };
      setGraphs(loaded);
      const calls = Object.values(loaded).flatMap(graph => graph.nodes.flatMap(node => {
        const call = typeof node.call === 'string' ? node.call : (node.call && typeof node.call === 'object' ? (node.call as Record<string, unknown>).unit : undefined);
        return typeof call === 'string' ? [call] : [];
      }));
      void Promise.all([...new Set(calls)].filter(id => !card.canvasUnits?.[id]).map(async id => {
        try {
          const result = await client.getRunGraphYaml(id);
          const doc: unknown = parse(result.yaml);
          return doc && typeof doc === 'object' && Array.isArray((doc as CanvasGraphSource).nodes) ? [id, doc as CanvasGraphSource] as const : null;
        } catch { return null; }
      })).then(found => { if (active) setUnits({ ...card.canvasUnits, ...Object.fromEntries(found.filter(row => row !== null)) }); });
    });
    return () => { active = false; };
  }, [yaml, client, card]);
  return <div><CanvasAgentCard input={{ yaml, graphs, units }} />
    {daemon && <><button type="button" data-el="elan.sim.tab" aria-expanded={simOpen} onClick={() => setSimOpen(open => !open)}>Sim</button>{simOpen && <ElanSim agent={card.id} client={daemon.client} />}</>}
  </div>;
}

export function CanvasAgentCatalog({ client, agentId, empty = null }: { client: NexusClient; agentId?: string; empty?: ReactNode }) {
  const t = useWords();
  const daemon = useContext(DaemonContext);
  const [cards, setCards] = useState<Card[]>([]);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const { advanced } = useDesktopShell();
  useEffect(() => {
    if (!daemon?.config.baseUrl) return;
    let active = true;
    setError(false);
    void daemon.client.fetchJson<{ cards: Card[] }>(`${DESKTOP_ELAN_CARDS_PATH}?view=catalog`).then(result => {
      if (active) setCards(result.cards.filter(card => typeof card.canvas === 'string'));
    }, () => { if (active) { setCards([]); setError(true); } }).finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [daemon?.client, daemon?.config.baseUrl, daemon?.config.token]);
  const shown = visibleCanvasCards(cards, { advanced, ...(agentId ? { agentId } : {}) });
  if (!shown.length && loaded && empty) return empty;
  if (!shown.length && !error) return null;
  return <aside aria-label="Elans" className="flex flex-col gap-2 overflow-auto p-2">
    {error && <p role="status">{t('Elans could not be loaded.')}</p>}
    {shown.filter(card => !agentId || canvasViewAdapter({ yaml: card.canvas!, graphs: {} })?.id === agentId).map(card => <Agent key={card.id} card={card} client={client} />)}
  </aside>;
}

/** The Workbench canvas cell (desktop cell kind `canvas`): every Elan card through the same adapter as the chat widget.
 *  `empty` = what a person without Elan cards sees there (the Weave editor), so the cell is never a blank page. */
export function CanvasCell({ empty }: { empty?: ReactNode }) {
  const t = useWords();
  const client = useOptionalNexusClient();
  return client ? <CanvasAgentCatalog client={client} empty={empty} /> : <p role="status">{t('Elans could not be loaded.')}</p>;
}

export function CanvasAgentWidget({ agentId }: { agentId: string }) {
  const client = useOptionalNexusClient();
  return client ? <CanvasAgentCatalog client={client} agentId={agentId} /> : <p role="status">Elan unavailable</p>;
}
