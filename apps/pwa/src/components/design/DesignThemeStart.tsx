'use client';

// DESIGN-RAIL-HOME — «테마로 시작» on the Design home (ED1 ③ «테마 카드 → 토큰 한 번에»). The themes are the daemon's own
// design systems (src/design · the same list the Check tab shows) drawn by the SAME DirectionCards.
// A pick writes the same files the Check tab's pick writes (POST /v1/design-direction). A board's own colors are chosen on the board (DesignPalette).

import Link from 'next/link';
import { useState } from 'react';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { describePickFailure, groupDirections, useDesignCheck, useSetDesignDirection } from '@/nexus/hooks/use-design-check';
import { useKorean } from '@/lib/screen-words';
import { pageProjectId } from '@/lib/design/design-project';
import { DirectionCards } from './DirectionCards';

/** Shown before «show all». */
export const DESIGN_HOME_THEME_COUNT = 6;

export function DesignThemeStart() {
  const client = useOptionalNexusClient();
  if (!client) return <p className="text-sm text-muted-foreground">—</p>;
  return <ThemeStartInner key={pageProjectId() ?? ''} />;
}

function ThemeStartInner() {
  const { data } = useDesignCheck();
  const pick = useSetDesignDirection();
  const korean = useKorean();
  const [all, setAll] = useState(false);
  const directions = data?.ok ? data.directions : undefined;
  const systems = directions ? groupDirections(directions.available).systems : [];
  return (
    <div className="space-y-2">
      {pick.isError && <p className="rounded-md bg-error/10 p-2 text-sm text-error">{describePickFailure(pick.error)}</p>}
      {directions
        ? <DirectionCards available={all ? systems : systems.slice(0, DESIGN_HOME_THEME_COUNT)} declared={directions.declared} pendingId={pick.isPending ? (pick.variables ?? null) : null} onPick={(id) => pick.mutate(id)} />
        : <Link href="/design-check" className="text-sm text-muted-foreground underline underline-offset-4">{korean ? '점검' : 'Check'}</Link>}
      {systems.length > DESIGN_HOME_THEME_COUNT && <button type="button" data-el="design.home.themes.all" aria-expanded={all} onClick={() => setAll(!all)} className="rounded border border-border px-3 py-1.5 text-sm">
        {all ? (korean ? '접기' : 'Show fewer') : korean ? `${systems.length}개 모두 보기` : `Show all ${systems.length}`}
      </button>}
    </div>
  );
}
