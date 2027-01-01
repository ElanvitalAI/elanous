// Browser-side fixture: the page and all chat state are the shipped implementation.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ChatPage from '../app/chat/page';
import { DaemonContext } from '../components/providers/DaemonProvider';

const device = window as typeof window & { sceneTurns: string[]; sceneAborted: boolean };
device.sceneTurns = [];
device.sceneAborted = false;
// The line to a daemon that takes a message and works on it until Stop. It answers nothing else, so the terminal keeps waiting for its shell.
const nothing = () => () => {};
const connection = {
  state: 'OPEN', readyState: 1, ready: Promise.resolve('scene-chat'), on: nothing, onAny: nothing, onRequest: nothing, onState: nothing, close() {},
  send: (method: string, params: { prompt?: { text?: string }[] }) => new Promise((resolve) => {
    if (method === 'session/prompt') { device.sceneTurns.push(params.prompt?.[0]?.text ?? ''); endTurn = resolve; }
    if (method === 'session/cancel') { device.sceneAborted = true; endTurn({ stopReason: 'cancelled' }); resolve({}); }
  }),
};
let endTurn: (answer: unknown) => void = () => {};
const client = {
  fetchJson: async (path: string, init?: RequestInit) => {
    if (path.startsWith('/v1/organs?')) return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    if (path === '/v1/organs') return { organs: [], version: 1 };
    if (path === '/v1/projects') return { projects: [] };
    return { messages: [], items: [], sessions: [], panes: [] };
  },
  fetchResponse: async () => Response.json({ items: [], decisions: [] }),
  connectAcp: () => connection,
  sessionStoreEventsUrl: () => '', voiceWsUrl: () => '', voiceCost: async () => ({}),
  subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
};
localStorage.setItem('elanous.pwa.debug.forward', 'off');
createRoot(document.getElementById('root')!).render(<DaemonContext.Provider value={{ client: client as never, config: { baseUrl: 'http://device.invalid', token: '', provider: 'anthropic' }, sessionId: 'scene-chat', setSessionId() {}, setConfig() {} }}><ChatPage /></DaemonContext.Provider>);
