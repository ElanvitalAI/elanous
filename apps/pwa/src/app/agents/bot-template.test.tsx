import { expect, mock, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { existsSync, readFileSync } from 'node:fs';
import { FEATURE_MATURITY } from '../../../../../src/maturity/feature-maturity';
import { NON_MENU_SIDEBAR_ROUTES } from '../../components/shell/sidebar-non-menu-routes';

mock.module('@/components/agents/agents-list', () => ({ AgentsList: () => <div>Agent list</div> }));
mock.module('@/components/providers/DaemonProvider', () => ({ useDaemon: () => ({ client: {} }) }));
mock.module('@/lib/showroom/use-personas', () => ({ usePersonas: () => ({ personas: [], loading: false, error: null }) }));

const { default: AgentsPage } = await import('./page');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// «/bots» is a page of its own again since #59939 (the person's bots). The template maker is not on it.
test('the bots page does not hold the bot template', () => {
  const page = readFileSync(new URL('../bots/page.tsx', import.meta.url), 'utf8');
  expect(page).not.toMatch(/bot-template|BotTemplate/);
});

test('template entry opens in place instead of linking to the removed bots route', async () => {
  Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true });
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<AgentsPage />); });
  const entry = tree.root.findAllByType('button').find(button => button.children.includes('Make a bot template'))!;
  expect(entry.props.href).toBeUndefined();
  expect(tree.root.findAllByType('a').some(link => link.props.href === '/bots')).toBe(false);
  await act(async () => { entry.props.onClick(); });
  expect(JSON.stringify(tree.toJSON())).toContain('Choose a bot');
  await act(async () => { tree.unmount(); });
});

test('agents can reopen the template after returning to the list', async () => {
  Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true });
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<AgentsPage />); });
  for (let i = 0; i < 2; i++) {
    await act(async () => { tree.root.findAllByType('button').find(button => button.children.includes('Make a bot template'))!.props.onClick(); });
    expect(JSON.stringify(tree.toJSON())).toContain('Choose a bot');
    await act(async () => { tree.root.findAllByType('button').find(button => button.children.includes('Back to agents'))!.props.onClick(); });
    expect(JSON.stringify(tree.toJSON())).toContain('Agent list');
  }
  await act(async () => { tree.unmount(); });
});

test('agents opens and closes the real bot template without a new route', async () => {
  Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true });
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<AgentsPage />); });
  expect(JSON.stringify(tree.toJSON())).toContain('Agent list');
  await act(async () => { tree.root.findByType('button').props.onClick(); });
  expect(JSON.stringify(tree.toJSON())).toContain('Choose a bot');
  expect(JSON.stringify(tree.toJSON())).not.toContain('Agent list');
  await act(async () => { tree.root.findAllByType('button').find(button => button.children.includes('Review what leaves'))!.props.onClick(); });
  expect(JSON.stringify(tree.toJSON())).toContain('Choose a bot and enter a name, audience and example.');
  await act(async () => { tree.root.findAllByType('button').find(button => button.children.includes('Back to agents'))!.props.onClick(); });
  expect(JSON.stringify(tree.toJSON())).toContain('Agent list');
  await act(async () => { tree.unmount(); });
});

test('bot template stays embedded in agents: no route of its own is registered', () => {
  const routes = [...Object.keys(FEATURE_MATURITY.pwaRoute), ...NON_MENU_SIDEBAR_ROUTES.map(route => route.href)];
  expect(routes.filter(route => /template/.test(route))).toEqual([]);
});

test('bot template implementation stays beside agents instead of becoming a route', () => {
  expect(existsSync(new URL('./bot-template.tsx', import.meta.url))).toBe(true);
  expect(existsSync(new URL('../bots/bot-template.tsx', import.meta.url))).toBe(false);
});
