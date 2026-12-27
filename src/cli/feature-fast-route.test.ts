import { expect, test } from 'bun:test';
import { lightCliRoot, selectLightCliRoute } from './light-entry-route.js';
import { restrictedFeatureIds } from '../../scripts/generate-feature-access-index.js';
import { featureTable } from '../members/feature-access.js';
import { program } from '../index.js';

test('the selected root distinguishes a shared light registrar from true command aliases', () => {
  expect(selectLightCliRoute(['shell-init', '--help'])).toBe('q');
  expect(lightCliRoot(['--config-dir', '/tmp/example', 'shell-init', '--help'])).toBe('shell-init');
  const q = featureTable.find(row => row.id === 'q')!;
  const blockedQ = restrictedFeatureIds([{ ...q, state: 'hidden' }], program.commands);
  expect(blockedQ).toContain('q'); expect(blockedQ).not.toContain('shell-init');
  const tasks = featureTable.find(row => row.id === 'tasks')!;
  expect(restrictedFeatureIds([{ ...tasks, state: 'hidden' }], program.commands)).toContain('task');
});
