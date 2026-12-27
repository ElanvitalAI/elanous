'use client';

import { useContext, useEffect, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { NewsletterPreferencePanel } from './NewsletterPreferencePanel';

const START_KEY = 'kcb-qr-journey-started-at';
const EXAMPLES = [
  { id: 'article-brief', title: 'Article link → 30-second briefing', hint: 'Paste the article title and text or a link.' },
  { id: 'system-diagram', title: 'Three lines → system diagram', hint: 'Describe the system you want to build in three lines.' },
  { id: 'day-plan', title: 'Organize today’s schedule', hint: 'List what you need to do today.' },
] as const;
type ExampleId = typeof EXAMPLES[number]['id'];
const memberEndpoint = (path: string, baseUrl?: string) => baseUrl ? new URL(path, baseUrl).toString() : path;

export default function KcbTryPage() {
  const t = useWords();
  const daemon = useContext(DaemonContext);
  const baseUrl = daemon?.config.baseUrl;
  const [ready, setReady] = useState(false);
  const [generalMember, setGeneralMember] = useState(false);
  const [selected, setSelected] = useState<ExampleId>('article-brief');
  const [input, setInput] = useState('');
  const [first, setFirst] = useState<{ result: string; elapsedMs: number | null } | null>(null);
  const [additional, setAdditional] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void fetch(memberEndpoint('/v1/members', baseUrl), { credentials: 'include' }).then(async response => {
      const body = response.ok ? await response.json() as { member?: { eventCode?: string } } : null;
      const kcbMember = body?.member?.eventCode?.toUpperCase() === 'KCB1114';
      setReady(kcbMember);
      setGeneralMember(response.ok && !!body?.member && !kcbMember);
      if (!response.ok) setError('Sign-in was not completed. Please start again from the event QR code.');
      else if (!body?.member) setError('Could not check your membership.');
    }).catch(() => setError('Could not check your membership. Check your connection and refresh.'));
  }, [baseUrl]);

  const run = async () => {
    if (!ready || !input.trim() || busy) return;
    setBusy(true);
    setError('');
    setAdditional('');
    try {
      const response = await fetch(memberEndpoint('/v1/members/try', baseUrl), {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ exampleId: selected, input: input.trim() }),
      });
      if (!response.ok) throw new Error(response.status === 429
        ? 'Each account can try this up to three times.' : 'Could not generate a result. Please try again later.');
      const body = await response.json() as { result?: string };
      if (!body.result) throw new Error('The result is empty. Please try again.');
      const started = Number(sessionStorage.getItem(START_KEY));
      const elapsedMs = Number.isFinite(started) && started > 0 ? Date.now() - started : null;
      if (first === null) setFirst({ result: body.result, elapsedMs });
      else setAdditional(body.result);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not generate a result.'); }
    finally { setBusy(false); }
  };

  if (generalMember) return <main className="mx-auto max-w-lg space-y-4 px-5 py-12">
    <h1 className="text-3xl font-semibold">{t("Signup complete")}</h1>
    <p>{t("If a member key was shown, keep it somewhere safe. You can now view your invitation link.")}</p>
    <NewsletterPreferencePanel baseUrl={baseUrl} />
    <a href="/app/member/invite/" className="inline-block rounded bg-primary px-4 py-3 text-primary-foreground">{t("View my invitation link")}</a>
  </main>;
  return <main className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-5 py-12">
    <p className="text-sm text-muted-foreground">{t("KCB event experience")}</p>
    <h1 className="text-3xl font-semibold">{t("Try it now")}</h1>
    {ready && <NewsletterPreferencePanel baseUrl={baseUrl} />}
    <p>{t("Choose an example and enter a short prompt. Each account can run up to three times.")}</p>
    {ready && <a href="/app/member/invite/" className="text-sm font-medium underline">{t("View my referral link")}</a>}
    <div className="grid gap-3 sm:grid-cols-3" role="group" aria-label={t("Examples")}>
      {EXAMPLES.map(example => <button key={example.id} type="button" onClick={() => { setSelected(example.id); setAdditional(''); }}
        aria-pressed={selected === example.id} className="rounded-lg border p-4 text-left aria-pressed:border-primary">
        {t(example.title)}
      </button>)}
    </div>
    <label className="flex flex-col gap-2 text-sm">{t(EXAMPLES.find(example => example.id === selected)?.hint ?? '')}
      <textarea value={input} onChange={event => setInput(event.target.value)} maxLength={800} rows={4}
        className="rounded-md border bg-background p-3" aria-label={t("Example input")} />
    </label>
    <button type="button" disabled={!ready || !input.trim() || busy} onClick={() => void run()}
      className="rounded-md bg-primary px-4 py-3 text-primary-foreground disabled:opacity-50">
      {busy ? t("Generating result…") : t("View result")}
    </button>
    {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    {first && <section aria-label={t("First result")} className="whitespace-pre-wrap rounded-lg border p-4">
      <h2 className="mb-3 font-semibold">{t("First result")}</h2><p>{first.result}</p>
      {first.elapsedMs !== null && <p className="mt-4 text-sm text-muted-foreground">{t('Since the QR screen: {seconds} seconds · {duration}', { seconds: Math.ceil(first.elapsedMs / 1000), duration: t(first.elapsedMs <= 120_000 ? "within 2 minutes" : "over 2 minutes") })}</p>}
    </section>}
    {additional && <section aria-label={t("Additional result")} className="whitespace-pre-wrap rounded-lg border p-4">
      <h2 className="mb-3 font-semibold">{t("Additional result")}</h2><p>{additional}</p>
    </section>}
  </main>;
}
