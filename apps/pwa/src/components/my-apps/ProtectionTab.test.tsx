import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { DaemonClient } from '@/lib/daemon-client';
import { ProtectionTab } from './ProtectionTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('owner sets and clears separate protections and sees lockout', async () => {
  const calls: { path: string; body?: Record<string, unknown> }[] = [];
  const status = (environment: 'preview' | 'live', enabled: boolean, lockedVisitors = 0) => ({ environment, enabled, lockedVisitors, lockoutMs: 60000 });
  const client = { async fetchJson(path: string, init?: RequestInit) {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, ...(body ? { body } : {}) });
    if (!body) return { app: { protection: { preview: status('preview', false, 1), live: status('live', true) } } };
    return { protection: status(body.environment as 'preview' | 'live', body.enabled !== false) };
  } } as unknown as DaemonClient;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<ProtectionTab slug="notes" client={client} />); });
  try {
    const sections = tree.root.findAllByType('section');
    expect(sections).toHaveLength(2);
    expect(JSON.stringify(sections[0]!.findAllByType('p').map(p => p.children))).toContain('Locked visitors: 1');
    expect(JSON.stringify(sections[1]!.findAllByType('p').map(p => p.children))).toContain('Protection is on.');
    await act(async () => { sections[0]!.findByType('input').props.onChange({ target: { value: 'test word' } }); });
    await act(async () => { sections[0]!.findByType('form').props.onSubmit({ preventDefault() {} }); });
    expect(calls[1]).toEqual({ path: '/v1/my-apps/hosted%3Anotes/protect', body: { environment: 'preview', password: 'test word' } });
    expect(sections[0]!.findByType('input').props.value).toBe('');
    expect(JSON.stringify(sections[0]!.findAllByType('p').map(p => p.children))).toContain('Protection is on.');
    await act(async () => { sections[1]!.findAllByType('button')[1]!.props.onClick(); });
    expect(calls[2]).toEqual({ path: '/v1/my-apps/hosted%3Anotes/protect', body: { environment: 'live', enabled: false } });
    expect(JSON.stringify(sections[1]!.findAllByType('p').map(p => p.children))).toContain('Protection is off.');
  } finally { await act(async () => tree.unmount()); }
});

test('failed or incomplete owner reads are not displayed as off', async () => {
  for (const response of [null, { app: {} }]) {
    const client = { fetchJson: async () => response } as unknown as DaemonClient;
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<ProtectionTab slug="notes" client={client} />); });
    try {
      expect(JSON.stringify(tree.toJSON())).toContain('Could not load protection.');
      expect(JSON.stringify(tree.toJSON())).not.toContain('Protection is off.');
    } finally { await act(async () => tree.unmount()); }
  }
});
