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
            controller.enqueue(Buffer.alloc(2049));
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
      const wrong = await auth.connectApiKey(`wrong-${key}`);
      check('invalid key', wrong, { ok: false, reason: 'invalid-credentials' });
      check('rejected key not stored', keys.size, 0);
      await auth.connectApiKey(key);
      const echoed = await client.generateImage({ prompt: 'echo' });
      const unsupported = await client.imageTo3d({ image });
      const oversized = await client.generateImage({ prompt: 'oversize' });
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
    const files = await Promise.all(results.map(result => result.ok ? readFile(result.file) : Buffer.alloc(0)));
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
    const failures: string[] = [];
    await exercise(ctx.seed, scene.edges, (name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
