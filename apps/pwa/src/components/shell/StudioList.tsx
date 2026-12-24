import React from 'react';

export interface StudioRow { id: string; name: { en: string }; missingPacks: string[] }

export function StudioList({ studios, korean = false }: { studios: StudioRow[]; korean?: boolean }) {
  return <ul>{studios.map(studio => <li key={studio.id}>
    <span>{studio.name.en}</span>
    {studio.missingPacks.length > 0 && <p>{korean ? '이 스튜디오에 필요한 팩이 아직 없습니다' : 'This studio needs a pack that is not installed'}: {studio.missingPacks.join(', ')}</p>}
  </li>)}</ul>;
}
