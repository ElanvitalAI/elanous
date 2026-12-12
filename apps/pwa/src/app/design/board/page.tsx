'use client';

// DESIGN-BOARD-FLOW-WIREFRAME (ED3 · Figma xq2 24:135) — /design/board?id=<board>. Static export: query, not a segment.
// A frame click goes to the canvas editor (ED2) on that frame: /design/canvas?board=<id>&frame=<frameId>.

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { DesignBoardScreen } from '@/components/design/DesignBoardScreen';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { canvasHref } from '@/lib/design/board-flow-view';

export default function DesignBoardPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">보드를 불러오는 중…</p>}>
      <DesignBoardRoute />
    </Suspense>
  );
}

function DesignBoardRoute() {
  const params = useSearchParams();
  const router = useRouter();
  const { client } = useDaemon();
  const id = params.get('id');
  return (
    <DesignBoardScreen
      key={id ?? ''}
      id={id}
      client={client}
      onOpenFrame={(boardId, frameId) => router.push(canvasHref(boardId, frameId))}
    />
  );
}
