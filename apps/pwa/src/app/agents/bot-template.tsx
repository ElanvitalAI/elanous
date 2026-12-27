'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { usePersonas } from '@/lib/showroom/use-personas';
import { buildTemplate, type Preview, type TemplateInput } from '../../../../../src/bot-template/core';

const TEXT = {
  en: { title: 'Make a bot template', bot: 'Bot', name: 'Template name', audience: 'Audience', questions: 'First questions, one per line', knowledge: 'Choose public knowledge files', example: 'Write an invented example', review: 'Review what leaves', never: 'Never leaves: notes, connection values and conversations.', warning: 'The check is not a guarantee. Review every line before making.', blocked: 'Making stopped. Review these lines:', make: 'Make template', back: 'Back', changed: 'The content changed. Review it again.', missing: 'Choose a bot and enter a name, audience and example.', error: 'Could not read a file.', loading: 'Loading bots…', download: 'Download template', select: 'Choose a bot' },
  ko: { title: '봇 템플릿 만들기', bot: '봇', name: '템플릿 이름', audience: '대상', questions: '첫 질문, 한 줄에 하나씩', knowledge: '공개할 지식 파일 선택', example: '새로 만든 예시 작성', review: '나가는 내용 확인', never: '나가지 않는 것: 메모, 연결 값, 대화.', warning: '검사는 보장하지 않습니다. 만들기 전에 모든 줄을 확인하세요.', blocked: '만들기를 중단했습니다. 다음 줄을 확인하세요:', make: '템플릿 만들기', back: '뒤로', changed: '내용이 바뀌었습니다. 다시 확인하세요.', missing: '봇을 선택하고 이름, 대상, 예시를 입력하세요.', error: '파일을 읽지 못했습니다.', loading: '봇 불러오는 중…', download: '템플릿 내려받기', select: '봇 선택' },
} as const;

export default function BotTemplate() {
  const { client } = useDaemon();
  const { personas, loading, error } = usePersonas(client);
  const [locale, setLocale] = useState<'en' | 'ko'>('en');
  useEffect(() => { if (navigator.language.startsWith('ko')) setLocale('ko'); }, []);
  const t = TEXT[locale];
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [audience, setAudience] = useState('');
  const [questions, setQuestions] = useState('');
  const [example, setExample] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [stage, setStage] = useState<1 | 2 | 3>(1);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState('');
  const selected = personas.find(p => p.personaId === id && p.bot);
  const read = async (): Promise<Preview> => {
    if (!selected?.bot || !name.trim() || !audience.trim() || !example.trim()) throw new Error(t.missing);
    const knowledge = await Promise.all(files.map(async file => new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())));
    const input: TemplateInput = { name, audience, bot: { persona: selected.systemPrompt ?? selected.description ?? '', questions: questions.split('\n').filter(Boolean), connections: selected.bot.connections, automations: selected.bot.automations }, knowledge, example };
    return buildTemplate(input);
  };
  const review = async () => {
    try { setMessage(''); setPreview(await read()); setStage(2); } catch (e) { setMessage(e instanceof Error ? e.message : t.error); }
  };
  const make = async () => {
    try {
      const current = await read();
      if (!current.ok || !preview?.ok || current.bytes !== preview.bytes) { setPreview(current); setMessage(t.changed); setStage(2); return; }
      setMessage(''); setPreview(current); setStage(3);
    } catch { setMessage(t.error); setStage(1); }
  };
  const download = () => {
    if (!preview?.ok) return;
    const url = URL.createObjectURL(new Blob([preview.bytes], { type: 'application/json;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'bot-template.json'; a.click(); URL.revokeObjectURL(url);
  };
  return <main className="p-6 space-y-4 max-w-4xl">
    <h1>{t.title}</h1><p>1 / 3 · {stage}</p>
    {loading && <p>{t.loading}</p>}{error && <p role="alert">{error}</p>}{message && <p role="alert">{message}</p>}
    {stage === 1 && <div className="grid gap-3">
      <label>{t.bot}<select value={id} onChange={e => setId(e.target.value)}><option value="">{t.select}</option>{personas.filter(p => p.bot).map(p => <option key={p.personaId} value={p.personaId}>{p.displayName}</option>)}</select></label>
      <label>{t.name}<input value={name} onChange={e => setName(e.target.value)} /></label>
      <label>{t.audience}<input value={audience} onChange={e => setAudience(e.target.value)} /></label>
      <label>{t.questions}<textarea value={questions} onChange={e => setQuestions(e.target.value)} /></label>
      <label>{t.knowledge}<input type="file" multiple onChange={e => setFiles(Array.from(e.target.files ?? []))} /></label>
      <label>{t.example}<textarea value={example} onChange={e => setExample(e.target.value)} /></label>
      <button type="button" onClick={() => void review()}>{t.review}</button>
    </div>}
    {stage === 2 && <section className="space-y-3"><p>{t.never}</p><p>{t.warning}</p>
      {preview?.ok ? <pre className="whitespace-pre-wrap break-all">{preview.bytes}</pre> : <><p>{t.blocked}</p><ul>{preview?.hits.map((hit, i) => <li key={i}>{hit.file}:{hit.line} ({hit.marker}) <pre>{hit.text}</pre></li>)}</ul></>}
      <button type="button" onClick={() => setStage(1)}>{t.back}</button>{preview?.ok && <button type="button" onClick={() => void make()}>{t.make}</button>}
    </section>}
    {stage === 3 && <section><button type="button" onClick={download}>{t.download}</button><button type="button" onClick={() => setStage(2)}>{t.back}</button></section>}
  </main>;
}
