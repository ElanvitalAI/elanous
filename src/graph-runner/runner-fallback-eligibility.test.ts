import { expect, test } from 'bun:test';
import { selectNextEdge } from './runner-routing.js';
import type { GraphEdgeSpec } from '../self-implement/graph-yaml.js';

const edges: GraphEdgeSpec[] = [{ from: 'start', on: 'outcome', map: { ok: 'primary' }, fallback: [
  { node: 'primary', requires: ['first'] },
  { node: 'alternate', requires: ['second'] },
  { node: 'last', requires: [] },
] }];

test('fallback skips candidates whose required seams are absent', () => {
  expect(selectNextEdge(edges, 'start', 'ok', undefined, {}, new Set(['second'])).to).toBe('alternate');
  expect(selectNextEdge(edges, 'start', 'ok', undefined, {}, new Set()).to).toBe('last');
  expect(selectNextEdge(edges, 'start', 'ok', undefined, {}, new Set(['first'])).to).toBe('primary');
});

test('exhausted fallbacks are distinguished from ordinary missing routes', () => {
  const blocked: GraphEdgeSpec[] = [{ from: 'start', on: 'outcome', map: {}, fallback: [{ node: 'alternate', requires: ['second'] }] }];
  expect(selectNextEdge(blocked, 'start', 'ok', undefined, {}, new Set()).fallbackExhausted).toBe(true);
});

test('mapped and static targets respect fallback requirements with every capability representation', () => {
  const staticEdge: GraphEdgeSpec[] = [{ from: 'start', to: 'primary', fallback: [
    { node: 'primary', requires: ['first'] }, { node: 'alternate', requires: ['second'] },
  ] }];
  expect(selectNextEdge(staticEdge, 'start', 'ok', undefined, {}, ['second']).to).toBe('alternate');
  expect(selectNextEdge(staticEdge, 'start', 'ok', undefined, {}, { first: true }).to).toBe('primary');
  expect(selectNextEdge(edges, 'start', 'ok', undefined, {}, name => name === 'second').to).toBe('alternate');
  expect(selectNextEdge(staticEdge, 'start', 'ok', undefined, {}, {}).fallbackExhausted).toBe(true);
});

test('a failed static edge never routes through fallback', () => {
  const staticEdge: GraphEdgeSpec[] = [{ from: 'start', to: 'primary', fallback: [{ node: 'alternate', requires: [] }] }];
  expect(selectNextEdge(staticEdge, 'start', 'fail', undefined, {}, new Set()).to).toBeUndefined();
});
