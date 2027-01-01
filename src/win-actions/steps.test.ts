import { expect, test } from 'bun:test';
import { validateSteps } from './steps.js';

const actions = new Set(['read', 'write']);
test('ordered descriptors accept earlier references and reject unknown or forward references', () => {
  expect(() => validateSteps([{ id: 'a', do: 'read', input: {} }, { id: 'b', do: 'write', input: { file: '${a.file}' } }], actions)).not.toThrow();
  expect(() => validateSteps([{ id: 'a', do: 'missing', input: {} }], actions)).toThrow('unknown action');
  expect(() => validateSteps([{ id: 'a', do: 'read', input: '${b.file}' }, { id: 'b', do: 'read', input: {} }], actions)).toThrow('invalid step reference');
  expect(() => validateSteps([{ id: 'a', do: 'read', input: {} }, { id: 'a', do: 'read', input: {} }], actions)).toThrow('invalid step');
  expect(() => validateSteps([], actions)).toThrow('non-empty');
  expect(() => validateSteps([{ id: 'a', do: 'read', input: {}, loop: true }], actions)).toThrow('invalid step');
});
