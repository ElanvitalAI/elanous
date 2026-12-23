'use client';

// DESIGN-BOARD-FLOW-WIREFRAME (ED3 · Figma xq2 24:135) — /design/board?id=<board>. Static export: query, not a segment.
// A frame click goes to the canvas editor (ED2) on that frame: /design/canvas?board=<id>&frame=<frameId>.

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { DesignHome } from '@/components/design/DesignHome';
import { DesignTabs } from '@/components/design/DesignTabs';
import { DesignBoardScreen } from '@/components/design/DesignBoardScreen';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { canvasHref } from '@/lib/design/board-flow-view';

export default function DesignBoardPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading board…</p>}>
      <DesignBoardRoute />
    </Suspense>
  );
}

function DesignBoardRoute() {
  const params = useSearchParams();
  const id = params.get('id');
  const runId = params.get('runId') || undefined;
  return (
    <div>
      <DesignTabs active="board" />
      {id ? <SelectedBoard key={JSON.stringify([id, runId])} id={id} runId={runId} /> : <DesignHome />}
    </div>
  );
}

function SelectedBoard({ id, runId }: { readonly id: string; readonly runId?: string }) {
  const router = useRouter();
  const { client } = useDaemon();
  return (
    <DesignBoardScreen
      id={id}
      client={client}
      runId={runId}
      onOpenFrame={(boardId, frameId) => router.push(`${canvasHref(boardId, frameId)}${runId ? `&runId=${encodeURIComponent(runId)}` : ''}`)}
    />
  );
}
