import { expect, test } from 'bun:test';
import { desktopPaneWorldActor } from './pane-world-actor.js';

test('pane adapter declares identity, local placement and launcher capability', () => {
  const input = { terminalId: 'split-example', host: 'test-host', cwd: '/projects/sample/', owner: 'test-owner' };
  expect(desktopPaneWorldActor({ ...input, launcher: 'claude' })).toEqual({
    id: 'pane:desktop/split-example@test-host', kind: 'pane', host: 'test-host', owner: 'test-owner',
    purpose: 'claude · sample', placement: 'local', capabilities: { shell: 'claude' },
  });
  expect(desktopPaneWorldActor({ ...input, launcher: 'unknown' })).toMatchObject({
    purpose: 'unknown · sample', capabilities: { shell: 'unknown' },
  });
  expect(desktopPaneWorldActor(input)).toMatchObject({
    purpose: 'unknown · sample', capabilities: { shell: 'unknown' },
  });
});
