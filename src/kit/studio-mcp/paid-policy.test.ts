import { expect, test } from 'bun:test';
import { studioCommandPaid, studioCommandPrice } from './paid-policy.js';
import policy from '../../../graphs/policies/studio-mcp.yaml';
import { createStudioRegistry } from './registry.js';

test('only explicitly free commands are free; prices come from the compute policy', () => {
  expect(studioCommandPaid('open.in_atelier')).toBe(false);
  expect(studioCommandPaid('booth.place')).toBe(false);
  expect(studioCommandPaid('booth.render')).toBe(false);
  expect(studioCommandPaid('export.psd')).toBe(false);
  expect(studioCommandPaid('panel.generate')).toBe(false);
  expect(studioCommandPaid('gen3d')).toBe(true);
  expect(studioCommandPaid('not-yet-marked')).toBe(true);
  expect(studioCommandPrice('gen3d')).toBe(0.6);
  expect(studioCommandPrice('video')).toBe(0.4);
  expect(studioCommandPrice('not-yet-marked')).toBeUndefined();
  expect(createStudioRegistry().get('gen3d')?.paid).toBe(true);
  expect(createStudioRegistry().get('booth.place')?.paid).toBe(false);
});

test('a command outside the list asks; the project commands are on it and take a name, never a path', () => {
  const registry = createStudioRegistry();
  const free = Object.keys(policy.chat);
  for (const id of registry.keys()) expect([id, studioCommandPaid(id)]).toEqual([id, !free.includes(id)]);
  for (const id of ['project.save', 'project.open', 'project.list']) expect(studioCommandPaid(id)).toBe(false);
  for (const id of ['project.delete', 'project.export']) expect(studioCommandPaid(id)).toBe(true);
  expect(registry.get('project.open')!.validate!({ path: '/somewhere/else.pavilion' })).toBe(false);
  expect(registry.get('project.open')!.validate!({ name: 'Spring fair' })).toBe(true);
});

test('the proposal PDF is free and takes no place to save; a command outside the list asks', () => {
  expect(studioCommandPaid('proposal.make')).toBe(false);
  expect(studioCommandPaid('proposal.send')).toBe(true);
  const facts = { title: 'Fair', client: 'Example', language: 'en' };
  expect(createStudioRegistry().get('proposal.make')!.validate!(facts)).toBe(true);
  for (const extra of ['path', 'folder', 'out_dir']) expect(createStudioRegistry().get('proposal.make')!.validate!({ ...facts, [extra]: '/elsewhere' })).toBe(false);
});

test('the booth is changed and read without a question, but no step makes a picture or a model; a command outside the list asks', () => {
  for (const id of ['booth.edit', 'booth.state']) expect(studioCommandPaid(id)).toBe(false);
  expect(studioCommandPaid('booth.generate')).toBe(true);
  const edit = createStudioRegistry().get('booth.edit')!;
  for (const type of ['size', 'light', 'view', 'move', 'turn', 'height', 'remove', 'text', 'clear', 'undo', 'redo']) expect(edit.validate!({ steps: [{ type }] })).toBe(true);
});
