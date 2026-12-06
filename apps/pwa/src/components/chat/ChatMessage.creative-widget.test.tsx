import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ChatMessageView } from './ChatMessage';
import { pushToolCards, type ChatBlock } from '@/lib/chat-runtime';
import { CREATIVE_WIDGET_ROUTE, type CreativeWidget } from '../../../../../src/creative/widget-contract';

test('the main chat bubble shows approval, then the gallery and project save state', async () => {
  const runtime = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = runtime.IS_REACT_ACT_ENVIRONMENT;
  runtime.IS_REACT_ACT_ENVIRONMENT = true;
  const id = '98f8df42-df45-424a-a8b8-18d08ace97ec';
  const received: Array<{ operation: string; estimated?: number }> = [];
  const pending: CreativeWidget = {
    id, status: 'approval', estimated: 45, pollMs: 1500, assets: [],
    thumbnail: true, project: true, saved: false, canCancel: true, actions: ['rerun'],
  };
  const daemon = {
    config: { baseUrl: 'https://creative.example.test', token: '', provider: '' },
    sessionId: 'chat', setSessionId: () => {}, setConfig: () => {},
    client: {
      async fetchJson(path: string, init: RequestInit) {
        expect(path).toBe(CREATIVE_WIDGET_ROUTE);
        const body = JSON.parse(String(init.body));
        received.push(body);
        return body.operation === 'approve' ? {
          ...pending, status: 'done', actual: 44, saved: true,
          assets: [{ id: 'cover', type: 'image/png', url: 'https://creative.example.test/cover.png' }],
        } : pending;
      },
    } as never,
  };
  let tree: ReactTestRenderer | undefined;
  try {
    const blocks: ChatBlock[] = [];
    pushToolCards(blocks, { creativeWidgetId: id });
    await act(async () => {
      tree = create(<DaemonContext.Provider value={daemon}>
        <ChatMessageView message={{ id: 'turn', role: 'assistant', text: '', timestamp: 0, blocks }} />
      </DaemonContext.Provider>);
    });
    const root = tree!.root;
    expect(root.findByProps({ 'data-elanous-creative-widget': 'approval' })).toBeDefined();
    expect(received.map((request) => request.operation)).toEqual(['poll']);
    const confirm = root.findAllByType('button').find((button) => button.children.join('') === 'Generate');
    await act(async () => { confirm!.props.onClick(); });
    expect(received.at(-1)).toMatchObject({ operation: 'approve', estimated: 45 });
    expect(root.findByProps({ 'data-elanous-creative-widget': 'done' })).toBeDefined();
    expect(root.findByProps({ 'data-elanous-image-gallery': '' })).toBeDefined();
    expect(root.findAllByType('button').map((button) => button.children.join('')))
      .toEqual(expect.arrayContaining(['Choose thumbnail', 'Run this prompt again']));
    expect(JSON.stringify(tree!.toJSON())).toContain('Saved to project');
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    runtime.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
