// Browser fixture: the real answer of the chat and the real daemon context; only the outside transport and the two answers are supplied by the scene.
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DaemonContext } from '../providers/DaemonProvider';
import { AnswerWords } from './ChatMessage';

const client = { fetchResponse: (path: string, init?: RequestInit) => fetch(path, { ...init, headers: { ...init?.headers, authorization: 'Bearer scene-owner-key' } }) };
const answer = (text: string, name: string) => createElement('article', { 'data-answer': name, className: 'p-4' }, createElement(AnswerWords, { text, by: 'bot' }));
createRoot(document.getElementById('root')!).render(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '' } } as never },
  answer(`고래를 그렸어요.\n\n![고래](${location.origin}/whale.svg)`, 'drawing'), answer('내일 오후 3시에 회의를 잡을까요?', 'question')));
