import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalogRouteModelId } from '../resource-facts/llm-catalog.js';
import { memoryKeyStore } from '../provider-pick/key-store.js';
import { loadProviderPickPolicy } from '../provider-pick/model.js';
import { createCodexBrain, directorPolicy, pickBrain, resolveDirectorRoute } from './brain-codex.js';

const schema = { type: 'object', additionalProperties: false, required: ['scenes'], properties: { scenes: { type: 'array' } } };

test('resolveDirectorRoute uses catalogRouteModelId and rejects missing or forbidden routes; Claude may direct', () => {
  const resolved = resolveDirectorRoute(directorPolicy.codex_route, directorPolicy.forbidden_families);
  expect(resolved.modelId).toBe(catalogRouteModelId(directorPolicy.codex_route));
  expect(directorPolicy.forbidden_families).not.toContain(resolved.family);

  expect(() => resolveDirectorRoute('nonexistent-route-xyz', directorPolicy.forbidden_families)).toThrow(/nonexistent-route-xyz/);
  expect(resolveDirectorRoute('claude-acp', directorPolicy.forbidden_families).family).toBe('claude');
  expect(() => resolveDirectorRoute('glm', directorPolicy.forbidden_families)).toThrow(/glm/i);
  expect(() => resolveDirectorRoute('or-glm', directorPolicy.forbidden_families)).toThrow(/glm/i);
});

test('createCodexBrain builds args from policy and catalog, passes --image, reads only last message, and removes temp dir', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'brain-codex-test-'));
  try {
    const photo = join(scratch, 'product.png');
    writeFileSync(photo, Buffer.from('89504e470d0a1a0a', 'hex'));
    let execArgs: readonly string[] = [];
    let schemaDir = '';
    let seenEnv: NodeJS.ProcessEnv = {};

    const brain = createCodexBrain({
      env: {
        ELANOUS_BOOTH_CODEX_BIN: '/fake/codex',
        OPENAI_API_KEY: 'secret-1',
        CODEX_API_KEY: 'secret-2',
        OPENAI_BASE_URL: 'https://secret.example.invalid',
      },
      exec: async (_file, args, opts) => {
        seenEnv = opts.env;
        if (args.includes('login') && args.includes('status')) {
          return { stdout: 'Logged in using ChatGPT\n', stderr: '' };
        }
        execArgs = args;
        const schemaIdx = args.indexOf(directorPolicy.codex_flags.schema);
        const outIdx = args.indexOf(directorPolicy.codex_flags.output);
        expect(schemaIdx !== -1).toBe(true);
        expect(outIdx !== -1).toBe(true);
        schemaDir = opts.cwd ?? '';
        expect(existsSync(args[schemaIdx + 1]!)).toBe(true);
        writeFileSync(args[outIdx + 1]!, '{"scenes":[]}');
        return { stdout: '{"type":"noise","text":"ignore stdout"}\n', stderr: '' };
      },
    });

    const result = await brain('make a board', schema, photo, new AbortController().signal);
    expect(result).toEqual({ status: 'ready', text: '{"scenes":[]}' });
    expect(seenEnv.OPENAI_API_KEY).toBeUndefined();
    expect(seenEnv.CODEX_API_KEY).toBeUndefined();
    expect(seenEnv.OPENAI_BASE_URL).toBeUndefined();

    const modelIdx = execArgs.indexOf(directorPolicy.codex_flags.model);
    expect(execArgs[modelIdx + 1]).toBe(catalogRouteModelId(directorPolicy.codex_route));
    const imageIdx = execArgs.indexOf(directorPolicy.codex_flags.image);
    expect(imageIdx !== -1).toBe(true);
    expect(execArgs[imageIdx + 1]).toBe(photo);
    expect(schemaDir).toBeTruthy();
    expect(existsSync(schemaDir)).toBe(false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('createCodexBrain omits --image when no photo, enforces max_output_bytes, handles login/missing/cancelled/timeout', async () => {
  let noImageArgs: readonly string[] = [];
  const oversizeBrain = createCodexBrain({
    exec: async (_file, args) => {
      if (args.includes('login') && args.includes('status')) {
        return { stdout: 'Logged in using ChatGPT\n', stderr: '' };
      }
      noImageArgs = args;
      const outIdx = args.indexOf(directorPolicy.codex_flags.output);
      writeFileSync(args[outIdx + 1]!, 'x'.repeat(directorPolicy.max_output_bytes + 1)); // Source: First byte count over the policy limit.
      return { stdout: '', stderr: '' };
    },
  });
  expect(await oversizeBrain('prompt', schema, null, new AbortController().signal)).toEqual({ status: 'failed' });
  expect(noImageArgs).not.toContain(directorPolicy.codex_flags.image);

  const loginBrain = createCodexBrain({
    exec: async () => ({ stdout: 'Not logged in', stderr: '' }),
  });
  expect(await loginBrain('prompt', schema, null, new AbortController().signal)).toEqual({ status: 'login' });

  const missingBrain = createCodexBrain({
    exec: async () => {
      throw Object.assign(new Error('not found'), { code: 'ENOENT', syscall: 'spawn codex' });
    },
  });
  expect(await missingBrain('prompt', schema, null, new AbortController().signal)).toEqual({ status: 'missing' });

  const ac = new AbortController();
  const slowBrain = createCodexBrain({
    exec: async (_file, args, opts) => {
      if (args.includes('login') && args.includes('status')) {
        return { stdout: 'Logged in using ChatGPT\n', stderr: '' };
      }
      return await new Promise((_resolve, reject) => {
        opts.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    },
  });
  const pendingCancel = slowBrain('prompt', schema, null, ac.signal);
  setTimeout(() => ac.abort(), 15);
  expect(await pendingCancel).toEqual({ status: 'cancelled' });

  const timeoutResult = await slowBrain('prompt', schema, null, AbortSignal.timeout(20));
  expect(timeoutResult).toEqual({ status: 'timeout' });
});

test('a Codex that never answers counts as not signed in, and is told to stop', async () => {
  let stopped = false;
  const none = { has: async () => false, get: async () => null, list: async () => [], set: async () => {}, delete: async () => {} };
  const picked = await pickBrain({
    keys: none, seatsFile: join(tmpdir(), 'no-seats-here'), locale: 'ko', policy: { ...directorPolicy, check_s: 0.05 },
    exec: (_file, _args, opts) => new Promise(() => { opts.signal?.addEventListener('abort', () => { stopped = true; }, { once: true }); }),
  });
  expect([picked.status, stopped]).toEqual(['none', true]);
});

test('pickBrain selects Codex subscription when signed in, reports pending when only OpenRouter key exists, or none with llm guidance', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'pick-brain-test-'));
  try {
    const llmPolicy = loadProviderPickPolicy().capabilities.llm;
    const orRef = llmPolicy.providers.find((p) => p.id === 'openrouter')!.keyRef!;
    const seatsFile = join(scratch, 'seats.json');

    const ready = await pickBrain({
      keys: memoryKeyStore({}),
      seatsFile,
      locale: 'ko',
      codexLogin: async () => 'logged-in',
    });
    expect(ready.status).toBe('ready');
    if (ready.status === 'ready') expect(ready.provider).toBe('codex-subscription');

    const none = await pickBrain({
      keys: memoryKeyStore({}),
      seatsFile,
      locale: 'ko',
      codexLogin: async () => 'login',
    });
    expect(none).toEqual({ status: 'none', guidance: llmPolicy.guidance.ko });

    const onlyOpenRouter = await pickBrain({
      keys: memoryKeyStore({ [orRef]: 'sk-or-fixture' }),
      seatsFile,
      locale: 'ko',
      codexLogin: async () => 'login',
    });
    expect(onlyOpenRouter.status).toBe('pending');
    if (onlyOpenRouter.status === 'pending') {
      expect(onlyOpenRouter.provider).toBe('openrouter');
      expect(onlyOpenRouter.source).toBe('own-key');
      expect(onlyOpenRouter.guidance).toBe(llmPolicy.guidance.ko);
    }

    writeFileSync(
      seatsFile,
      JSON.stringify({
        seats: [
          {
            grant: 'grant_0123456789ab',
            seat: 'seat-fixture',
            relay: 'https://relay.test.invalid',
            jobs: ['llm-key'],
            until: '2099-01-01T00:00:00Z',
          },
        ],
      }),
    );
    const seatOnly = await pickBrain({
      keys: memoryKeyStore({}),
      seatsFile,
      locale: 'ko',
      codexLogin: async () => 'login',
    });
    expect(seatOnly.status).toBe('pending');
    if (seatOnly.status === 'pending') {
      expect(seatOnly.provider).toBe('openrouter');
      expect(seatOnly.source).toBe('seat');
      expect(seatOnly.guidance).toBe(llmPolicy.guidance.ko);
    }

    expect(
      pickBrain({
        keys: memoryKeyStore({}),
        seatsFile,
        locale: 'en',
        policy: { ...directorPolicy, codex_route: 'glm' },
        codexLogin: async () => 'logged-in',
      }),
    ).rejects.toThrow(/glm/i);
    expect(readdirSync(scratch)).toEqual(['seats.json']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
