'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useKorean } from '@/lib/screen-words';
import { StudioList, type StudioRow } from './StudioList';

export function StudioSwitcher() {
  const { client } = useDaemon();
  const korean = useKorean();
  const [studios, setStudios] = useState<StudioRow[] | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    try {
      const response = await client.fetchResponse('/v1/studios');
      if (!response.ok) throw new Error('studio discovery failed');
      const body = await response.json() as { studios?: StudioRow[] };
      if (!Array.isArray(body.studios) || !body.studios.every(row => typeof row.id === 'string' && typeof row.name?.en === 'string' && Array.isArray(row.missingPacks) && row.missingPacks.every(pack => typeof pack === 'string'))) throw new Error('invalid studio list');
      setStudios(body.studios);
      setError(false);
    } catch { setError(true); }
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  return <details className="border-b px-3 py-2 text-sm" onToggle={event => { if (event.currentTarget.open) void load(); }}>
    <summary>{korean ? '스튜디오' : 'Studios'}</summary>
    {error && <p role="alert">{korean ? '스튜디오를 불러오지 못했습니다. 이 목록을 다시 열면 한 번 더 불러옵니다.' : 'Could not load studios. Open this list again to retry.'}</p>}
    {studios && <StudioList studios={studios} korean={korean} />}
  </details>;
}
