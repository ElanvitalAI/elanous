import { expect, test } from 'bun:test';
import { commandItems, filterCommands, nextAttention } from './desktop-command-k';

test('desktop scene: navigate from Home to a project and then the next decision', () => {
  const scene = commandItems(
    [{ label: 'Home', route: '/home', accelerator: 'CmdOrCtrl+0' }],
    [{ id: 'project-1', name: 'Orchard' }],
    [
      { id: 'decision-1', title: 'Release?', options: [{ id: 'yes', label: 'Release' }] },
      { id: 'decision-2', title: 'Publish?', options: [{ id: 'no', label: 'Wait' }] },
    ],
  );
  expect(filterCommands(scene, 'orchard')[0]?.href).toBe('/chat/?project=project-1');
  expect(nextAttention(scene, '/chat/')?.href).toBe('/home/#decision-decision-1');
  expect(nextAttention(scene, '/home/#decision-decision-1')?.href).toBe('/home/#decision-decision-2');
  expect(nextAttention(scene, '/home/#decision-decision-2')?.href).toBe('/home/#decision-decision-1');
});
