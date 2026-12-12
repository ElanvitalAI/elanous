'use client';

// DESIGN-RAIL-HOME — «테마로 시작» on the Design home (ED1 ③ «테마 카드 → 토큰 한 번에»). The themes are the daemon's own
// design systems (src/design · the same list the Check tab shows) drawn by the SAME DirectionCards — no palette here.
// A pick writes the same files the Check tab's pick writes (POST /v1/design-direction).

import Link from 'next/link';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { describePickFailure, groupDirections, useDesignCheck, useSetDesignDirection } from '@/nexus/hooks/use-design-check';
import { DirectionCards } from './DirectionCards';

/** How many systems the home shows; the rest live in the Check tab. */
export const DESIGN_HOME_THEME_COUNT = 4;

export function DesignThemeStart() {
  const client = useOptionalNexusClient();
  if (!client) return <p className="text-sm text-muted-foreground">—</p>;
  return <ThemeStartInner />;
}

function ThemeStartInner() {
  const { data } = useDesignCheck();
  const pick = useSetDesignDirection();
  if (!data || !data.ok || !data.directions) {
    return <Link href="/design-check" className="text-sm text-muted-foreground underline underline-offset-4">Check</Link>;
  }
  const systems = groupDirections(data.directions.available).systems.slice(0, DESIGN_HOME_THEME_COUNT);
  return (
    <div className="space-y-2">
      {pick.isError && <p className="rounded-md bg-error/10 p-2 text-sm text-error">{describePickFailure(pick.error)}</p>}
      <DirectionCards
        available={systems}
        declared={data.directions.declared}
        pendingId={pick.isPending ? (pick.variables ?? null) : null}
        onPick={(id) => pick.mutate(id)}
      />
    </div>
  );
}
