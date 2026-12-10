import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lintAgentYaml } from '../../loop-agent/v3/agent-yaml.js';
import { handleLlmHostsConfig } from './llm-hosts-config.js';
import { getHostsOverride, setHostsOverride } from './llm-hosts.js';

const repo = resolve(import.meta.dir, '../../..');
const dir = resolve(repo, 'graphs/loop-agents/_templates/land-repair-task');
const text = readFileSync(resolve(dir, 'agent.yaml'), 'utf8');
const env = { triggersDir: resolve(repo, 'graphs/triggers'), fleetDrivers: ['subagent', 'hand', 'child-harness', 'ta', 'elan'] };

test('existing template retains its unspecified brain and weight policy', () => {
  const r = lintAgentYaml(text, dir, env);
  expect([r.ok, r.errors, r.compiled?.brain]).toEqual([true, [], null]);
  expect([r.compiled?.task?.weight.classes.feather.organMax, r.compiled?.task?.weight.classes.normal.organMax, r.compiled?.task?.weight.classes.heavy.organMax]).toEqual(['subagent', 'child-harness', 'ta']);
});

test('host configuration preserves array response for unspecified grade', async () => {
  const hosts = [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434/' }];
  const put = (body: unknown) => handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts', { method: 'PUT', body: JSON.stringify(body) }));
  try {
    const array = await put(hosts);
    expect(array.status).toBe(200);
    const expected = { ok: true, source: 'override', count: 1, hosts: [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434' }] };
    expect(await array.json()).toEqual(expected);
    const object = await put({ hosts, body: { weight: 'heavy' } });
    expect(object.status).toBe(400);
    expect(await object.json()).toEqual({ error: 'invalid-body', detail: 'body must be a JSON array of host configs' });
    for (const brain of [null, 'apex', {}, { judge: null }, { judge: {} }]) {
      const malformed = await put({ hosts, brain });
      expect(malformed.status).toBe(400);
      expect(await malformed.json()).toEqual({ error: 'invalid-body', detail: 'body must be a JSON array of host configs' });
    }
    expect(await (await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts'))).json()).toEqual(expected);
  } finally {
    setHostsOverride(null);
  }
});

test('invalid grade preserves an existing legacy host override', async () => {
  const hosts = [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434' }];
  const put = (body: unknown) => handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts', { method: 'PUT', body: JSON.stringify(body) }));
  try {
    expect((await put(hosts)).status).toBe(200);
    const response = await put({ hosts: [{ name: 'other', kind: 'ollama', endpoint: 'http://other' }], brain: { judge: { grade: 'invalid' } } });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid-body', detail: 'body must be a JSON array of host configs' });
    expect(await (await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts'))).json()).toEqual({ ok: true, source: 'override', count: 1, hosts });
  } finally {
    setHostsOverride(null);
  }
});

test('invalid grade does not change the host override', async () => {
  const hosts = [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434' }];
  const put = (body: unknown) => handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts', { method: 'PUT', body: JSON.stringify(body) }));
  try {
    await put({ hosts, brain: { judge: { grade: 'apex' } } });
    const response = await put({ hosts: [{ name: 'other', kind: 'ollama', endpoint: 'http://other' }], brain: { judge: { grade: 'invalid' } } });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid-body', detail: 'body must be a JSON array of host configs' });
    const get = await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts'));
    const effective = await get.json();
    expect(effective.hosts).toEqual(hosts);
    expect(effective.brain).toEqual({ judge: { grade: 'apex' } });
    expect((await put(hosts)).status).toBe(200);
    const reset = await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts'));
    expect((await reset.json()).brain).toBeUndefined();
  } finally {
    setHostsOverride(null);
  }
});

for (const weight of ['feather', 'normal', 'heavy']) {
  test(`host configuration accepts apex independently of ${weight} body weight`, async () => {
    const req = new Request('http://localhost/v1/llm/hosts', {
      method: 'PUT',
      body: JSON.stringify({ hosts: [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434' }], body: { weight }, brain: { judge: { grade: 'apex' } } }),
    });
    try {
      const response = await handleLlmHostsConfig(req);
      expect(response.status).toBe(200);
      const expected = {
        ok: true,
        source: 'override',
        count: 1,
        hosts: [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434' }],
        brain: { judge: { grade: 'apex' } },
      };
      expect(await response.json()).toEqual(expected);
      const get = await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts'));
      expect(get.status).toBe(200);
      expect(await get.json()).toEqual(expected);
      await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts', { method: 'DELETE' }));
      const cleared = await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts'));
      expect((await cleared.json()).brain).toBeUndefined();
    } finally {
      setHostsOverride(null);
    }
  });
}

test('apex configuration survives rejected host updates and clears on delete', async () => {
  const hosts = [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434' }];
  const request = (method: string, body?: unknown) => new Request('http://localhost/v1/llm/hosts', {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const put = await handleLlmHostsConfig(request('PUT', { hosts, brain: { judge: { grade: 'apex' } } }));
    expect(put.status).toBe(200);
    const expected = { ok: true, source: 'override', count: 1, hosts, brain: { judge: { grade: 'apex' } } };
    expect(await put.json()).toEqual(expected);
    const rejected = await handleLlmHostsConfig(request('PUT', { hosts: [], brain: { judge: { grade: 'apex' } } }));
    expect(rejected.status).toBe(400);
    expect(await (await handleLlmHostsConfig(request('GET'))).json()).toEqual(expected);
    await handleLlmHostsConfig(request('DELETE'));
    expect((await (await handleLlmHostsConfig(request('GET'))).json()).brain).toBeUndefined();
  } finally {
    setHostsOverride(null);
  }
});


test('replacing the host override cannot transfer apex through a reused first host', async () => {
  const hosts = [{ name: 'local', kind: 'ollama', endpoint: 'http://localhost:11434' }];
  try {
    const put = await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts', {
      method: 'PUT', body: JSON.stringify({ hosts, brain: { judge: { grade: 'apex' } } }),
    }));
    expect(put.status).toBe(200);
    const existing = getHostsOverride();
    expect(existing).not.toBeNull();
    setHostsOverride([existing![0]!, { name: 'other', kind: 'ollama', endpoint: 'http://other' }]);
    const result = await (await handleLlmHostsConfig(new Request('http://localhost/v1/llm/hosts'))).json();
    expect(result.brain).toBeUndefined();
    expect(result.count).toBe(2);
  } finally {
    setHostsOverride(null);
  }
});
