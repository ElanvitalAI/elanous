'use client';

import { graphEditorHref } from '@/components/editor/graph-editor-mode';
import type { OutputCard } from '@/lib/output-card';

export type OutputCardDoor = OutputCard['buttons'][number]['door'];

export interface OutputCardDoorDestination {
  readonly runId: string;
  readonly door: OutputCardDoor;
  readonly payload: Record<string, unknown>;
}

const DOOR_TITLE: Readonly<Record<OutputCardDoor, string>> = {
  recipe: 'Recipe',
  weave: 'Weave',
  video: 'Video',
};

const asRec = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

const asList = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(asRec) : [];

const text = (value: unknown, fallback = 'Unavailable'): string =>
  typeof value === 'string' && value.length > 0 ? value : fallback;

/** Read-only destination view opened when a result card door (Recipe, Weave, Video) succeeds. */
export function OutputCardDoorView({ destination, onClose }: { destination: OutputCardDoorDestination; onClose: () => void }) {
  const { door, runId, payload } = destination;
  const title = DOOR_TITLE[door];
  return <section aria-label={title} data-output-card-destination={door} data-run-id={runId}
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}
    className="fixed inset-4 z-50 overflow-auto rounded-xl border border-border bg-background p-4 text-foreground shadow-xl">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
      <h2 className="text-lg font-semibold">{title} · {runId}</h2>
      <button type="button" autoFocus onClick={onClose}>Close</button>
    </header>
    <div className="space-y-3 pt-3 text-sm">
      {door === 'recipe' && <RecipeContent payload={payload} />}
      {door === 'weave' && <WeaveContent payload={payload} />}
      {door === 'video' && <VideoContent payload={payload} />}
    </div>
  </section>;
}

function RecipeContent({ payload }: { payload: Record<string, unknown> }) {
  const source = asRec(payload.source);
  const irreversible = Array.isArray(payload.irreversible) ? payload.irreversible.filter((x): x is string => typeof x === 'string') : [];
  return <>
    <p data-door-recipe-goal>Goal: {text(payload.goal)}</p>
    <p data-door-recipe-app>App: {text(payload.target_app)}</p>
    <p data-door-recipe-source>Source: {text(source.graph)} / {text(source.run)} / {text(source.node)}</p>
    <p data-door-recipe-replay>Replay: {text(payload.replay)}</p>
    <p>Irreversible: {irreversible.length ? irreversible.join(', ') : 'None'}</p>
  </>;
}

function WeaveContent({ payload }: { payload: Record<string, unknown> }) {
  const graph = asRec(payload.graph);
  const nodes = asList(payload.nodes);
  return <>
    <p data-door-weave-graph>Graph: {text(graph.id)} · {text(graph.purpose)}</p>
    <p data-door-weave-entry>Entry: {text(payload.entry)}</p>
    <ul className="list-inside list-disc space-y-1">
      {nodes.map((node, i) => {
        const input = asRec(node.with);
        return <li key={text(node.id, String(i))} data-door-weave-node={text(node.id, String(i))}>
          {text(node.id)} ({text(node.type)}) — {text(input.target_app)}: {text(input.goal)}
        </li>;
      })}
    </ul>
    <a href={graphEditorHref('workflow')} data-output-card-weave-editor className="inline-block rounded-md border border-border px-2 py-1 text-xs underline">
      Open Weave editor
    </a>
  </>;
}

function VideoContent({ payload }: { payload: Record<string, unknown> }) {
  const brief = asRec(payload.brief);
  const scenes = asList(payload.scenes);
  const seconds = typeof brief.seconds === 'number' ? `${brief.seconds}s` : 'Unavailable';
  return <>
    <p data-door-video-brief>Brief: {text(brief.goal)} · {seconds} · {text(brief.aspect)}</p>
    <ul className="list-inside list-disc space-y-1">
      {scenes.flatMap((scene, si) => asList(scene.shots).map((shot, i) => {
        const camera = asRec(shot.camera);
        const dur = typeof shot.dur_s === 'number' ? `${shot.dur_s}s` : '';
        return <li key={`${si}-${i}`} data-door-video-shot={text(shot.id, String(i))}>
          {text(shot.action)} ({dur} · {text(camera.move)} · {text(camera.lens)} · {text(camera.framing)})
        </li>;
      }))}
    </ul>
  </>;
}
