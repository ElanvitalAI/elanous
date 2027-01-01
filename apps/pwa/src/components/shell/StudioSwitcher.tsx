'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { DESKTOP_MODE_QUERY, SELECT_DESKTOP_MODE_EVENT } from '@/lib/desktop-space';
import { openFeatureWindow } from '@/lib/feature-card';
import { useKorean } from '@/lib/screen-words';
import { StudioList, type StudioRow } from './StudioList';

/** `inline`: a word in the top bar whose list opens over the page, instead of a row of its own. */
export function StudioSwitcher({ inline = false }: { inline?: boolean } = {}) {
  const { client } = useDaemon();
  const korean = useKorean();
  const [studios, setStudios] = useState<StudioRow[] | null>(null);
  const [error, setError] = useState(false);
  const [notOpened, setNotOpened] = useState<string | null>(null);
  const list = useRef<HTMLDetailsElement>(null);
  const router = useRouter();
  const onChat = /^\/chat\/?$/.test(usePathname() ?? '');
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = asked.current += 1; // an older answer that comes late does not replace a newer one
    try {
      const response = await client.fetchResponse('/v1/studios');
      if (!response.ok) throw new Error('studio discovery failed');
      const body = await response.json() as { studios?: StudioRow[] };
      if (!Array.isArray(body.studios) || !body.studios.every(row => typeof row.id === 'string' && typeof row.name?.en === 'string' && Array.isArray(row.missingPacks) && row.missingPacks.every(pack => typeof pack === 'string'))) throw new Error('invalid studio list');
      if (mine !== asked.current) return;
      setStudios(body.studios);
      setError(false);
    } catch { if (mine === asked.current) setError(true); }
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  const go = (route: string) => { if (list.current) list.current.open = false; router.push(route); };
  const open = async (studio: StudioRow) => {
    setNotOpened(null);
    if (studio.id === 'basic') {
      // The chat and the terminal share one page: there, the side is switched instead of the address.
      if (!onChat) { go(`/chat/?${DESKTOP_MODE_QUERY}=chat`); return; }
      if (list.current) list.current.open = false;
      window.dispatchEvent(new CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: 'chat' }));
      return;
    }
    const name = korean ? studio.name.ko ?? studio.name.en : studio.name.en;
    if (!isDesktopUserAgent(navigator.userAgent)) {
      setNotOpened(korean ? `«${name}» 스튜디오는 Elanous 데스크톱 앱에서 열립니다.` : `${name} opens in the Elanous desktop app.`);
      return;
    }
    const answer = await openFeatureWindow(window, studio.id);
    if (answer.ok) { if (list.current) list.current.open = false; return; }
    setNotOpened(answer.code === 'unknown-feature'
      ? (korean ? `이 판의 앱에는 «${name}» 화면이 아직 없습니다.` : `This version of the app has no ${name} screen yet.`)
      : (korean ? `«${name}» 스튜디오가 열리지 않았습니다. 한 번 더 눌러 주세요.` : `${name} did not open. Press it again.`));
  };
  return <details ref={list} className={inline ? 'relative shrink-0' : 'border-b px-3 py-2 text-sm'} onToggle={event => { if (event.currentTarget.open) void load(); }}>
    <summary className={inline ? 'cursor-pointer list-none rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground' : undefined}>{korean ? '스튜디오' : 'Studios'}</summary>
    <div className={inline ? 'absolute left-0 top-full z-50 mt-1 max-h-[70dvh] min-w-56 overflow-auto rounded-md border border-border bg-popover p-2 text-sm shadow-lg' : undefined}>
    {error && <p role="alert">{korean ? '스튜디오를 불러오지 못했습니다. 이 목록을 다시 열면 한 번 더 불러옵니다.' : 'Could not load studios. Open this list again to retry.'}</p>}
    {studios && <StudioList studios={studios} korean={korean} onOpen={(studio) => { void open(studio); }} onGet={() => go('/space/market')} />}
    {notOpened && <p role="alert">{notOpened}</p>}
    </div>
  </details>;
}
