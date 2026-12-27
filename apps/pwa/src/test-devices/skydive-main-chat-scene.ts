import { createElement, useState } from 'react';
import { act, create } from 'react-test-renderer';
import { parse, stringify } from 'yaml';
import { readFileSync } from 'node:fs';
import { DaemonContext } from '../components/providers/DaemonProvider';
import { ChatLayout } from '../components/chat/ChatLayout';
import { ChatInput } from '../components/chat/ChatInput';
import { ChatHistory } from '../components/chat/ChatHistory';
import { authorWeaveFromChat } from '../../../../src/graph-v2/author/chat-weave';

function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

/** Mount the main chat and feed its normal tool result without a server or a model. */
export async function exerciseMainChat(rootDir: string): Promise<void> {
  const fixture = readFileSync(new URL('../../../../src/graph-v2/author/fixtures/scenarios/telegram-link-to-slack.yaml', import.meta.url), 'utf8');
  const original = parse(fixture) as { nodes: Array<{ id: string; label?: string }> };
  original.nodes[0]!.label = 'Send';
  const base = stringify(original);
  const changed = structuredClone(original);
  changed.nodes[0]!.label = 'Send later';
  let authorReply = base;
  const opts = { root: rootDir, deps: { callLLM: async () => `\`\`\`yaml\n${authorReply}\n\`\`\``, existingIds: () => new Set<string>(), maxAttempts: 1 } };
  const seed = await authorWeaveFromChat({ request: 'Create flow' }, opts);
  check('weave' in seed, 'Main chat fixture could not be authored');
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  const g = globalThis as Record<string, any>;
  Object.assign(g.window, { sessionStorage: storage, localStorage: storage, location: { search: '' }, dispatchEvent: () => true });
  g.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  let initialDraft: unknown = seed;
  const calls: Array<{ path: string; body: any }> = [];
  const client = {
    voiceWsUrl: () => '', voiceCost: async () => ({}), connectAcp: () => { throw new Error('Unexpected ACP connection'); },
    subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
    fetchResponse: async () => Response.json({ items: [], decisions: [], seats: [], messages: [] }),
    fetchJson: async (path: string, init?: RequestInit) => {
      if (path === '/v1/graphs/author/chat') {
        const body = JSON.parse(String(init?.body)); calls.push({ path, body });
        return authorWeaveFromChat(body, opts);
      }
      return { messages: [] };
    },
    promptStream: async (_body: unknown, handlers: any) => {
      handlers.onToolResult({ id: 'draft', name: 'author_weave', ok: true, rawOutput: initialDraft });
      return { sessionId: 'scene', text: '', stopReason: 'end_turn' };
    },
  };
  function Host() {
    const [sessionId, setSessionId] = useState('scene');
    return createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '/', token: '', provider: '' }, sessionId, setSessionId, setConfig: () => {} } as never }, createElement(ChatLayout));
  }
  let view: ReturnType<typeof create> | undefined;
  const realTimeout = globalThis.setTimeout;
  const realInterval = globalThis.setInterval;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => { const timer = realTimeout(...args); timers.add(timer); return timer; }) as typeof setTimeout;
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => { const timer = realInterval(...args); timers.add(timer); return timer; }) as typeof setInterval;
  g.window.setTimeout = globalThis.setTimeout;
  // The chat finishes its own short timers and answers before the scene looks at it.
  const settle = () => Bun.sleep(30);
  const sent = () => calls.length;
  try {
    await act(async () => { view = create(createElement(Host)); await settle(); });
    const send = async (sentence: string) => { await act(async () => { await view!.root.findByType(ChatInput).props.onSubmit(sentence); await settle(); }); };
    const messages = () => view!.root.findByType(ChatHistory).props.messages as any[];
    await send('Create flow');
    check(messages().some(message => message.blocks?.some((block: any) => block.kind === 'weave_draft')), 'Main chat did not show the draft');
    authorReply = stringify(changed);
    await send('Make the Send card wait ten minutes');
    check(sent() === 1 && calls[0]!.body.cardName === 'Send', 'Main chat did not route the named card');
    const cards = messages().flatMap(message => message.blocks ?? []).filter((block: any) => block.kind === 'weave_draft');
    const result = cards.at(-1)?.draft;
    const expectedNodes = structuredClone(seed.weave.nodes);
    expectedNodes[0]!.label = 'Send later';
    check(JSON.stringify(result?.nodes) === JSON.stringify(expectedNodes), `Main chat edit: expected cards ${JSON.stringify(expectedNodes)}, observed ${JSON.stringify(result?.nodes)}`);
    check(result?.nodes[0]?.label === 'Send later' && result.nodes[1].label === seed.weave.nodes[1].label, 'Main chat did not change only the named card');
    await send('Undo.');
    const shown = messages().flatMap(message => message.blocks ?? []).filter((block: any) => block.kind === 'weave_draft');
    check(shown.length === 3 && shown.at(-1).draft.draftId === seed.weave.draftId && sent() === 1, 'Undo in the main chat did not show the draft before the change');
    await act(async () => { view!.unmount(); }); view = undefined;
    const duplicate = structuredClone(original); duplicate.nodes[1]!.label = 'Send'; authorReply = stringify(duplicate);
    initialDraft = await authorWeaveFromChat({ request: 'Create duplicate flow' }, opts);
    check('weave' in (initialDraft as object), 'Duplicate fixture could not be authored');
    await act(async () => { view = create(createElement(Host)); await settle(); });
    await send('Create duplicate flow');
    await send('Make the Send card wait ten minutes');
    const choices = view!.root.findAllByProps({ 'data-weave-card-choice': true });
    check(choices.length === 1 && choices[0]!.findAllByType('button').length === 2, 'Duplicate names did not produce two choice buttons');
    check(sent() === 2, 'Main chat sent an unexpected author request');
    const picked = structuredClone(duplicate); picked.nodes[1]!.label = 'Send later'; authorReply = stringify(picked);
    await act(async () => { choices[0]!.findAllByType('button')[1]!.props.onClick(); await settle(); });
    const drafts = () => messages().flatMap(message => message.blocks ?? []).filter((block: any) => block.kind === 'weave_draft').map((block: any) => block.draft.nodes[1].label);
    check(drafts().join() === 'Send,Send later', `The chosen card did not become the changed draft: ${drafts().join()}`);
    await send('undo');
    check(drafts().join() === 'Send,Send later,Send' && sent() === 3, `Undo right after a choice did not show the draft before it: ${drafts().join()}`);
  } finally {
    if (view) await act(async () => { view!.unmount(); });
    globalThis.setTimeout = realTimeout;
    globalThis.setInterval = realInterval;
    for (const timer of timers) { clearTimeout(timer); clearInterval(timer); }
  }
}
