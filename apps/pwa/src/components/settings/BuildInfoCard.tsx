'use client';

import { useEffect, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

/**
 * 빌드 정보 카드 (2026-07-08) — 우하단 fixed 배너를 Settings 정식 카드로 이관.
 * PWA 프론트 빌드(시각+SHA)와 데몬 시작(시각+SHA)을 나란히 = 배포 최신 여부 판별.
 * 프론트/데몬 SHA 불일치 시 경고.
 */
const BUILD_TIME = process.env.NEXT_PUBLIC_BUILD_TIME ?? '';
const BUILD_SHA = process.env.NEXT_PUBLIC_BUILD_SHA ?? '';

function fmtKst(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: '2-digit', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
  } catch {
    return iso;
  }
}

export function BuildInfoCard() {
  const t = useWords();
  const [daemon, setDaemon] = useState<{ startedAt: number; sha: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/v1/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d && typeof d.startedAt === 'number') {
          setDaemon({ startedAt: d.startedAt, sha: typeof d.daemonSha === 'string' ? d.daemonSha : '' });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const buildSha = BUILD_SHA && BUILD_SHA !== 'unknown' ? BUILD_SHA : '';
  const daemonSha = daemon?.sha && daemon.sha !== 'unknown' ? daemon.sha : '';
  const mismatch = !!daemonSha && !!buildSha && daemonSha !== buildSha;

  return (
    <SettingsCard title={t('Build information')} lead={t('If these do not change after you reload, the window still shows an old copy.')}>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">{t('This window was built')}</dt>
          <dd className="font-mono text-xs">
            {BUILD_TIME ? fmtKst(BUILD_TIME) : '—'}
            {buildSha ? ` · ${buildSha}` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('The daemon started')}</dt>
          <dd className={`font-mono text-xs ${mismatch ? 'text-amber-700 dark:text-amber-400' : ''}`}>
            {daemon ? fmtKst(new Date(daemon.startedAt).toISOString()) : '…'}
            {daemonSha ? ` · ${daemonSha}` : ''}
          </dd>
        </div>
      </dl>
      {mismatch && <p className="text-xs text-amber-700 dark:text-amber-400">{t('The window and the daemon are of different builds. Restart Elanous.')}</p>}
    </SettingsCard>
  );
}
