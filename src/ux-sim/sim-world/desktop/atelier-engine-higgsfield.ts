import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HiggsfieldAuth, loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import type { SpawnCli } from '../../../kit/higgsfield/subscription-cli.js';
import { HiggsfieldClient } from '../../../kit/higgsfield/client.js';
import type { SimWorldScenario } from '../types.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64');
const mp4 = await readFile(new URL('./fixtures/higgsfield.mp4', import.meta.url));
const glb = Buffer.from('676c544602000000300000001c0000004a534f4e7b226173736574223a7b2276657273696f6e223a22322e30227d7d20', 'hex');

function fixture(seed: number, edges: boolean, output: string) {
  const key = `fixture-key-${seed}`;
  const token = `fixture-token-${seed}`;
  const api = 'https://api.test.invalid';
  const media = 'https://media.test.invalid';
  const image = `${media}/input.png`;
  const policy = {
    ...loadHiggsfieldPolicy(), apiBase: api, pollIntervalMs: 1,
    glbPath: '/fixture/glb', maxResultBytes: 2048,
  };
  const keys = new Map<string, string>();
  const keyStore = {
    get: async (slot: string) => keys.get(slot),
    set: async (slot: string, value: string) => { keys.set(slot, value); },
  };
  const calls: string[] = [];
  const logs: unknown[] = [];
  const fetchFixture = async (url: URL, init: RequestInit) => {
    const auth = new Headers(init.headers).get('authorization');
    if (url.origin === media && !auth) {
      calls.push('download');
      switch (url.pathname) {
        case '/input.png': return new Response(png);
        case '/image': return new Response(png);
        case '/video': return new Response(mp4);
        case '/glb': return new Response(glb);
        case '/oversize': return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.concat([png, Buffer.alloc(2049 - png.length)]));
            controller.close();
          },
        }));
        default: return new Response(null, { status: 404 });
      }
    }
    if (url.origin !== api || auth !== `Key ${key}`) return new Response(auth, { status: 401 });
    if (url.pathname === policy.estimatePath && init.method === 'POST') {
      calls.push('check');
      return Response.json({ usd: '0.040' });
    }
    if (init.method === 'GET' && url.pathname.startsWith(policy.statusPrefix)) {
      const id = url.pathname.split('/')[2];
      calls.push(`poll:${id}`);
      switch (id) {
        case 'image': return Response.json({ status: 'completed', images: [{ url: `${media}/image` }] });
        case 'video': return Response.json({ status: 'completed', video: { url: `${media}/video` } });
        case 'glb': return Response.json({ status: 'completed', model: { url: `${media}/glb` } });
        case 'oversize': return Response.json({ status: 'completed', images: [{ url: `${media}/oversize` }] });
      }
    }
    const input = JSON.parse(String(init.body));
    if (edges && input.prompt === 'echo') return new Response(key, { status: 500 });
    if (edges && url.pathname === policy.glbPath) return Response.json({ status: 'unsupported' });
    const id = url.pathname === policy.glbPath ? 'glb'
      : url.pathname === policy.video.path && input.image_url === image && input.duration === 10 ? 'video'
      : url.pathname === policy.image.path && input.resolution === '1k' ? (edges ? 'oversize' : 'image')
      : undefined;
    if (init.method !== 'POST' || !id) return new Response(null, { status: 400 });
    calls.push(`submit:${id}`);
    return Response.json({ request_id: id, status: 'queued', status_url: `${api}/requests/${id}/status` });
  };
  let loggedIn = false;
  const spawnCli: SpawnCli = async ({ policy: cli, args, capture }) => {
    const match = (expected: string[]) => JSON.stringify(args) === JSON.stringify(expected);
    if (match(cli.status) && capture) {
      calls.push('cli:check');
      return { code: 0, stdout: JSON.stringify(loggedIn
        ? { email: 'fixture@example.invalid', subscription_plan_type: 'fixture', credits: 7, token }
        : { logged_in: false }) };
    }
    if (match(cli.login) && !capture) {
      calls.push('cli:login');
      loggedIn = !edges;
      return { code: edges ? 1 : 0, stdout: token };
    }
    if (!loggedIn || !capture) throw new Error('Unexpected CLI invocation');
    const imageArgs = [...cli.generate, cli.image.model, cli.promptFlag, 'Wall panel',
      cli.image.resolutionFlag, policy.image.defaultSize, ...cli.wait];
    const videoArgs = [...cli.generate, cli.video.model, cli.promptFlag, 'Tour the booth',
      ...cli.video.args, cli.video.durationFlag, String(policy.video.defaultSeconds), cli.video.referenceFlag];
    const reference = args[videoArgs.length];
    const video = reference && match([...videoArgs, reference, ...cli.wait]) && (await readFile(reference)).equals(png);
    const kind = match(imageArgs) ? 'image' : video ? 'video' : undefined;
    if (!kind) throw new Error('Unexpected generation arguments');
    calls.push(`cli:${kind}`);
    return { code: 0, stdout: JSON.stringify({ status: 'completed', result_url: `${media}/${kind}`, token }) };
  };
  const options = { policy, keyStore, fetch: fetchFixture };
  const auth = new HiggsfieldAuth(options);
  const subscription = new HiggsfieldAuth({
    ...options, mode: 'subscription', spawnCli,
    keyStore: {
      get: async () => { throw new Error('Unexpected subscription KeyStore read'); },
      set: async () => { throw new Error('Unexpected subscription KeyStore write'); },
    },
  });
  const missingCli = new HiggsfieldAuth({ ...options, mode: 'subscription', spawnCli: async () => null });
  const client = new HiggsfieldClient(auth, output, event => logs.push(event));
  const subscriptionClient = new HiggsfieldClient(subscription, output, event => logs.push(event));
  return { auth, client, missingCli, subscription, subscriptionClient, key, token, image, calls, keys, logs };
}

type Check = (name: string, actual: unknown, expected: unknown) => void;

async function exercise(seed: number, edges: boolean, check: Check) {
  const output = await mkdtemp(join(tmpdir(), 'higgsfield-sim-'));
  try {
    const { auth, client, missingCli, subscription, subscriptionClient, key, token, image, calls, keys, logs } = fixture(seed, edges, output);
    if (edges) {
      const wrongKey = `wrong-${key}`;
      const wrong = await auth.connectApiKey(wrongKey);
      const wrongFiles = await readdir(output);
      const wrongLogs = JSON.stringify(logs);
      check('invalid key', wrong, { ok: false, reason: 'invalid-credentials' });
      check('rejected key not stored', keys.size, 0);
      await auth.connectApiKey(key);
      const echoed = await client.generateImage({ prompt: 'echo' });
      const echoFiles = await readdir(output);
      const echoLogs = JSON.stringify(logs);
      const unsupported = await client.imageTo3d({ image });
      const unsupportedFiles = await readdir(output);
      const unsupportedLogs = JSON.stringify(logs);
      const oversized = await client.generateImage({ prompt: 'oversize' });
      const oversizedFiles = await readdir(output);
      const oversizedLogs = JSON.stringify(logs);
      const cases = [
        { part: 'C2.1 Incorrect key', result: wrong, files: wrongFiles, logs: wrongLogs, secret: wrongKey, reason: 'invalid-credentials', edge: 'E1.1 Incorrect key' },
        { part: 'C2.2 Provider echoes key', result: echoed, files: echoFiles, logs: echoLogs, secret: key, reason: 'provider-rejected', edge: 'E1.2 Provider echoes key' },
        { part: 'C2.3 Unsupported feature', result: unsupported, files: unsupportedFiles, logs: unsupportedLogs, secret: key, reason: 'unsupported', edge: 'E1.3 Unsupported 3D' },
        { part: 'C2.4 Result limit', result: oversized, files: oversizedFiles, logs: oversizedLogs, secret: key, reason: 'file-too-large', edge: 'E1.4 Result limit' },
      ];
      for (const item of cases) {
        const event = { result: item.result, exposures: (JSON.stringify(item.result) + item.logs).split(item.secret).length - 1 };
        const expect = { result: { ok: false, reason: item.reason }, exposures: 0 };
        check(item.part, event, expect);
        check(item.edge, { ...event, files: item.files }, { ...expect, files: [] });
      }
      check('echoed error', echoed, { ok: false, reason: 'provider-rejected' });
      check('3D unavailable', unsupported, { ok: false, reason: 'unsupported' });
      check('streaming size limit', oversized, { ok: false, reason: 'file-too-large' });
      check('output directory empty', await readdir(output), []);
      check('key absent from results and logs', [wrong, echoed, unsupported, oversized, logs]
        .every(value => !JSON.stringify(value).includes(key)), true);
      check('missing CLI prompts installation', await missingCli.check(), {
        ok: false, reason: 'cli-install-required', installCommand: auth.policy.cli.installCommand,
      });
      const cancelled = await subscription.connectSubscription();
      check('cancelled login fails', cancelled, { ok: false, reason: 'login-failed' });
      check('still signed out', await subscription.check(), { ok: false, reason: 'not-connected' });
      check('login failure hides CLI output', !JSON.stringify([cancelled, logs]).includes(token), true);
      return;
    }
    check('connect key', await auth.connectApiKey(key), { ok: true });
    check('check key', await auth.check(), { ok: true });
    const results = [
      await client.generateImage({ prompt: 'Wall panel', size: '1k' }),
      await client.editImage({ image, instruction: 'Edit the composition' }),
      await client.imageToVideo({ image, prompt: 'Tour the booth', seconds: 10 }),
      await client.imageTo3d({ image }),
    ];
    check('subscription initially signed out', await subscription.check(), { ok: false, reason: 'not-connected' });
    check('subscription login', await subscription.connectSubscription(), { ok: true, mode: 'subscription' });
    check('subscription check', await subscription.check(), { ok: true, mode: 'subscription' });
    results.push(await subscriptionClient.generateImage({ prompt: 'Wall panel' }));
    results.push(await subscriptionClient.imageToVideo({ image, prompt: 'Tour the booth' }));
    check('saved formats', results.map(result => result.ok ? result.format : result.reason), ['png', 'png', 'mp4', 'glb', 'png', 'mp4']);
    const files = await Promise.all(results.map(result => result.ok ? readFile(result.file).catch(() => Buffer.alloc(0)) : Buffer.alloc(0)));
    const jobs = [
      { part: 'C1.3 Image generation', index: 0, kind: 'image', bytes: png },
      { part: 'C1.4 Image to video', index: 2, kind: 'video', bytes: mp4 },
      { part: 'C1.5 Image to 3D', index: 3, kind: 'glb', bytes: glb },
    ];
    for (const item of jobs) {
      const event = {
        submitted: calls.filter(call => call === `submit:${item.kind}`).length,
        polled: calls.filter(call => call === `poll:${item.kind}`).length,
        saved: files[item.index].equals(item.bytes),
      };
      const expect = { submitted: item.kind === 'image' ? 2 : 1, polled: item.kind === 'image' ? 2 : 1, saved: true };
      check(item.part, event, expect);
    }
    check('C1.1 API key stored', { slots: [...keys.entries()] }, { slots: [['higgsfield/api-key', key]] });
    // C1.2 PRODUCT GAP: subscription login is owned by the CLI, not this KeyStore.
    const readme = await readFile(new URL('../../../kit/higgsfield/README.md', import.meta.url), 'utf8');
    const docRows = readme.split('\n').filter(line => line.startsWith('|'));
    const documentation = [
      { topic: '공개 API', row: '공개 API · 키 발급' },
      { topic: 'CLI', row: 'Windows · 로그인' },
      { topic: '인증', row: '공개 API · 키 발급' },
      { topic: 'Windows', row: 'Windows · 로그인' },
      { topic: '3D', row: '이미지→3D GLB' },
      { topic: '영상 모델', row: '이미지→영상' },
      { topic: '요금', row: '구독·API 과금' },
      { topic: '약관', row: '앱의 대리 호출' },
    ];
    const observed = documentation.map(({ topic, row }) => {
      const text = docRows.find(line => line.includes(row)) ?? '';
      return { topic, dated: /\b\d{4}-\d{2}-\d{2}\b/.test(text), primaryLink: /\]\(https:\/\/(?:[^/]+\.)?higgsfield\.ai\/|\]\(https:\/\/github\.com\/higgsfield-ai\//.test(text) };
    });
    check('C3 README coverage', { rows: observed, unknownMarked: readme.includes('미확인') },
      { rows: documentation.map(({ topic }) => ({ topic, dated: true, primaryLink: true })), unknownMarked: true });
    check('saved bytes', files.every((file, index) => file.equals([png, png, mp4, glb, png, mp4][index])), true);
    check('GLB magic', files[3].toString('ascii', 0, 4), 'glTF');
    check('only API key stored', keys.size === 1 && keys.get('higgsfield/api-key') === key, true);
    check('secret absent from logs and files', [key, token].every(secret =>
      !JSON.stringify([logs, results]).includes(secret) && files.every(file => !file.includes(secret))), true);
    check('provider request order', calls, [
      'check', 'check', 'submit:image', 'poll:image', 'download', 'submit:image', 'poll:image', 'download',
      'submit:video', 'poll:video', 'download', 'submit:glb', 'poll:glb', 'download',
      'cli:check', 'cli:login', 'cli:check', 'cli:check', 'cli:image', 'download', 'download', 'cli:video', 'download',
    ]);

    // The U1 sequence is independent: exactly one integration check and one of each job.
    const sequenceDir = await mkdtemp(join(output, 'sequence-'));
    const sequence = fixture(seed, false, sequenceDir);
    const connected = await sequence.auth.connectApiKey(sequence.key);
    check('U1.1 Credential integration check',
      { connected, calls: [...sequence.calls], slots: [...sequence.keys.entries()] },
      { connected: { ok: true }, calls: ['check'], slots: [['higgsfield/api-key', sequence.key]] });
    const sequenceJobs = [
      { part: 'U1.2 Fake image job', kind: 'image', bytes: png, run: () => sequence.client.generateImage({ prompt: 'Wall panel', size: '1k' }) },
      { part: 'U1.3 Fake video job', kind: 'video', bytes: mp4, run: () => sequence.client.imageToVideo({ image: sequence.image, prompt: 'Tour the booth', seconds: 10 }) },
      { part: 'U1.4 Fake 3D job', kind: 'glb', bytes: glb, run: () => sequence.client.imageTo3d({ image: sequence.image }) },
    ];
    for (const item of sequenceJobs) {
      const start = sequence.calls.length;
      const result = await item.run();
      const data = result.ok ? await readFile(result.file).catch(() => Buffer.alloc(0)) : Buffer.alloc(0);
      check(item.part, { calls: sequence.calls.slice(start), saved: data.equals(item.bytes) },
        { calls: [`submit:${item.kind}`, `poll:${item.kind}`, 'download'], saved: true });
    }
    check('U1.5 Fake receives operations in order', sequence.calls, [
      'check', 'submit:image', 'poll:image', 'download', 'submit:video', 'poll:video', 'download',
      'submit:glb', 'poll:glb', 'download',
    ]);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ATELIER-ENGINE-HIGGSFIELD', title: 'Higgsfield connection and media jobs', edges: false },
  { id: 'ATELIER-ENGINE-HIGGSFIELD-EDGES', title: 'Higgsfield errors and download bounds', edges: true },
].map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const table: { part: string; event: unknown; expect: unknown }[] = [];
    await exercise(ctx.seed, scene.edges, (part, event, expect) => {
      table.push({ part, event, expect });
    });
    const failures: string[] = [];
    for (const { part, event, expect } of table) {
      ctx.recorder.event('desktop.check', { name: part, actual: event, expected: expect });
      if (JSON.stringify(event) !== JSON.stringify(expect)) {
        failures.push(`${part}: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(event)}`);
      }
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}));
