import React from 'react';

export interface StudioRow {
  id: string;
  name: { en: string; ko?: string };
  missingPacks: string[];
  accessDecision?: {
    state?: string;
    allowed?: boolean;
    reason?: string;
  };
}

function koreanReason(reason: string): string {
  const known: Record<string, string> = {
    'This studio opens in a company workspace.': '이 스튜디오는 회사 작업 공간에서 열립니다.',
    'Company workspace only.': '회사 작업 공간에서만 열립니다.',
    'This studio is not open yet.': '이 스튜디오는 아직 공개되지 않았습니다.',
    'Not open yet.': '아직 공개되지 않았습니다.',
    'Membership required.': '멤버십이 필요합니다.',
    'The plan this needs is not known.': '필요한 요금제를 확인할 수 없습니다.',
    'Feature policy is invalid.': '기능 정책을 확인할 수 없습니다.',
  };
  const plan = /^This needs the (pro|advanced) plan\.( Your plan could not be read, so only the free part is open\.)?$/.exec(reason);
  if (plan) return `이 스튜디오에는 ${plan[1]} 요금제가 필요합니다.${plan[2] ? ' 요금제를 읽을 수 없어 무료 부분만 열립니다.' : ''}`;
  return known[reason] ?? '이 스튜디오를 열 수 없습니다. 이유를 확인해 주세요.';
}

/** A press opens the studio, or goes to it when it is open; a studio that is not complete leads to the marketplace instead. */
export function StudioList({ studios, korean = false, onOpen, onGet }: {
  studios: StudioRow[];
  korean?: boolean;
  onOpen?: (studio: StudioRow) => void;
  onGet?: (studio: StudioRow) => void;
}) {
  return <ul className="mt-1 space-y-1">{studios.map(studio => {
    const name = korean ? studio.name.ko ?? studio.name.en : studio.name.en;
    const missing = studio.missingPacks.length > 0;
    const denied = studio.accessDecision?.allowed === false;
    return <li key={studio.id}>
      {studio.id === 'finance' && !denied && !missing ? <a href="/finance" className="rounded px-2 py-1 text-left underline hover:bg-accent focus-visible:outline focus-visible:outline-2" data-studio={studio.id}>
        <span>{name}</span>
      </a> : <button type="button" className="rounded px-2 py-1 text-left hover:bg-accent focus-visible:outline focus-visible:outline-2" data-studio={studio.id}
        disabled={denied} onClick={() => { if (!denied) (missing ? onGet : onOpen)?.(studio); }}>
        <span>{name}</span>
      </button>}
        {studio.accessDecision?.state === 'preview' && <span> · {korean ? '미리 보기' : 'Preview'}</span>}
        {studio.accessDecision?.state === 'hidden' && <span> · {korean ? '공개 전' : 'Not yet public'}</span>}
        {missing && <span> · {korean ? '받기' : 'Get'}</span>}
      {missing && <p className="px-2">{korean ? '이 스튜디오에 필요한 팩이 아직 없습니다' : 'This studio needs a pack that is not installed'}: {studio.missingPacks.join(', ')}</p>}
      {denied && studio.accessDecision?.reason && (
        <p className="px-2 text-xs" role="status">{korean ? koreanReason(studio.accessDecision.reason) : studio.accessDecision.reason}</p>
      )}
    </li>;
  })}</ul>;
}
