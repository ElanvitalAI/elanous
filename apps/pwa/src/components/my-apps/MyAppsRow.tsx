'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { writeSharePrefill } from '@/lib/share-prefill';
import { actOnApp, askGrade, confirmGrade, getAppPlace, listMyApps, type AppCard } from '@/lib/my-apps/client';
import { MyAppCard, useMyAppWords } from './MyAppCard';

export function MyAppsRow() {
  const { client } = useDaemon();
  const t = useMyAppWords();
  const [apps, setApps] = useState<AppCard[] | null>(null), [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try { const result = await listMyApps(client); if (request === generation.current) { setApps(result.apps); setFailed(false); } }
    catch { if (request === generation.current) setFailed(true); }
  }, [client]);
  useEffect(() => {
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { generation.current++; window.removeEventListener('focus', refresh); };
  }, [refresh]);
  const act = async (app: AppCard, action: string) => {
    try { const result = await actOnApp(client, app.id, action, app.previewVersion); if (!result.ok) throw new Error('Action not completed'); }
    finally { await refresh(); }
  };
  const changeGrade = async (app: AppCard, grade: 'private' | 'link') => {
    try {
      const question = await askGrade(client, app.id, grade);
      if (window.confirm(question.question)) {
        const result = await confirmGrade(client, app.id, grade, question.questionId);
        if (!result.ok) throw new Error('Grade not changed');
      }
    } finally { await refresh(); }
  };
  return <section aria-label={t('My apps')} className="space-y-3 pb-6">
    <h2 className="text-sm font-semibold">{t('My apps')}</h2>
    {failed && <div role="alert"><p>{t('Could not load my apps. Try again.')}</p><button className="min-h-11" type="button" onClick={() => void refresh()}>{t('Try again')}</button></div>}
    {!apps && !failed && <p role="status">{t('Loading my apps…')}</p>}
    {apps?.length === 0 && !failed && <div><p>{t('No apps yet.')}</p><a href="/chat" className="inline-flex min-h-11 items-center rounded-md border border-border px-4" onClick={() => writeSharePrefill(t('Make me an app'))}>{t('Make me an app')}</a></div>}
    {!!apps?.length && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{apps.map(app => <MyAppCard key={app.id} app={app} act={act} changeGrade={changeGrade} loadPlace={app.kind === 'page' ? () => getAppPlace(client, app.id) : undefined} />)}</div>}
  </section>;
}
