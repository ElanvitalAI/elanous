'use client';

// DESIGN-RAIL-HOME — «테마로 시작» on the Design home (ED1 ③ «테마 카드 → 토큰 한 번에»). The themes are the daemon's own
// design systems (src/design · the same list the Check tab shows) drawn by the SAME DirectionCards.
// Every person can start a document in the look of a theme. In a folder with code a pick also writes the same files the Check tab's pick
// writes (POST /v1/design-direction); without one there is nothing to write to, and the same cards come from the list of the boards. A board's own colors are chosen on the board (DesignPalette).

import { useEffect, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { listDesignThemes } from '@/lib/design/design-boards-client';
import type { DesignDirectionView } from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { describePickFailure, groupDirections, useDesignCheck, useSetDesignDirection } from '@/nexus/hooks/use-design-check';
import { useKorean } from '@/lib/screen-words';
import { pageProjectId } from '@/lib/design/design-project';
import { DirectionCards } from './DirectionCards';

/** One row before «Show more»: the documents are what the person comes for. */
export const DESIGN_HOME_THEME_COUNT = 3;

export interface ThemeStartProps { readonly boards?: Pick<DaemonClient, 'fetchResponse'> | null; /** Makes a document in the look of this theme. */ readonly onStart?: (theme: DesignDirectionView) => void }

export function DesignThemeStart(props: ThemeStartProps) {
  const client = useOptionalNexusClient();
  if (!client) return <p className="text-sm text-muted-foreground">—</p>;
  return <ThemeStartInner key={pageProjectId() ?? ''} {...props} />;
}

function ThemeStartInner({ boards, onStart }: ThemeStartProps) {
  const { data } = useDesignCheck();
  const pick = useSetDesignDirection();
  const korean = useKorean();
  const [all, setAll] = useState(false);
  const directions = data?.ok ? data.directions : undefined;
  const [bundled, setBundled] = useState<readonly DesignDirectionView[]>([]);
  const alone = data !== undefined && !directions;
  useEffect(() => {
    if (!alone || !boards) return;
    let live = true;
    void listDesignThemes(boards).then((rows) => { if (live) setBundled((rows ?? []).map(({ id, name, category, summary, swatch, fonts }) => ({ id, label: name, category, mood: summary ?? '', isDark: false, isPastel: false, swatch: { ...swatch, text: swatch.fg, muted: `${swatch.fg}33` }, source: 'design-system', typography: fonts }))); });
    return () => { live = false; };
    // The list is the same for every folder: read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alone]);
  const systems = directions ? groupDirections(directions.available).systems : bundled;
  return (
    <div className={!all && systems.length > DESIGN_HOME_THEME_COUNT ? 'space-y-2 max-lg:[&_li:nth-child(n+3)]:hidden' : 'space-y-2'}>
      {pick.isError && <p className="rounded-md bg-error/10 p-2 text-sm text-error">{describePickFailure(pick.error)}</p>}
      {systems.length > 0
        ? <DirectionCards untitled available={all ? systems : systems.slice(0, DESIGN_HOME_THEME_COUNT)} declared={directions?.declared ?? null} pendingId={pick.isPending ? (pick.variables ?? null) : null} {...(directions ? { onPick: (id: string) => pick.mutate(id) } : {})}
            {...(onStart ? { onStart: (id: string) => { const theme = systems.find((s) => s.id === id); if (theme) onStart(theme); } } : {})} />
        : null}
      {systems.length > DESIGN_HOME_THEME_COUNT && <button type="button" data-el="design.home.themes.all" aria-expanded={all} onClick={() => setAll(!all)} className="h-8 rounded-lg border border-input bg-card px-3 text-[13px] font-medium hover:bg-muted">
        {all ? (korean ? '접기' : 'Show fewer') : korean ? `더 보기 (${systems.length})` : `Show more (${systems.length})`}
      </button>}
    </div>
  );
}
