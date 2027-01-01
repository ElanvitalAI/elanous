import { mkdtemp, open, readdir, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import pack from '../../../../graphs/policies/booth-studio-gen3d.yaml';
import { checkCodexLogin, isCodexMissingError, runCodexCli } from '../../../../src/kit/codex-exec/index.js';
import { codexHomeDir } from '../../../../src/kit/compute-grant/codex-setup.js';
import { gen3dPolicy } from './gen3d-progress.js';

export function parseGen3dTextPolicy(raw: unknown) {
  const config = (raw as { gen3d?: { text?: Record<string, unknown> } })?.gen3d?.text;
  function positiveInt(key: string): number {
    const value = config?.[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`booth-studio-gen3d.yaml: invalid text.${key}`);
    }
    return value;
  }
  const template = config?.prompt_template;
  if (typeof template !== 'string' || template.split('{{description}}').length !== 2) {
    throw new Error('booth-studio-gen3d.yaml: invalid text.prompt_template');
  }
  const maxBytes = positiveInt('max_image_mb') * 1_000_000;
  const timeoutMs = positiveInt('timeout_s') * 1000;
  if (maxBytes > gen3dPolicy.maxPhotoBytes || timeoutMs > 2 ** 31 - 1) {
    throw new Error('booth-studio-gen3d.yaml: text limits exceed transport limits');
  }
  return { template, maxBytes, timeoutMs, maxDescriptionChars: positiveInt('max_description_chars') };
}

export const textPolicy = parseGen3dTextPolicy(pack);
type Failure = 'missing' | 'login' | 'failed' | 'timeout' | 'oversize' | 'cancelled';
type Picture = { status: 'ready'; bytes: Uint8Array };
type Result = Picture | { status: Failure };
export type CodexRunner = (prompt: string, signal: AbortSignal) => Promise<Result>;
export type TextCommand =
  | { type: 'booth.gen3d.text.requested'; description: string }
  | { type: 'booth.gen3d.text.cancelled' }
  | { type: 'booth.gen3d.text.approved' };

export function createGen3dTextSession() {
  let current: { id: string; controller: AbortController; bytes?: Uint8Array } | undefined;
  return {
    begin(id: string) {
      current?.controller.abort();
      current = { id, controller: new AbortController() };
      return current;
    },
    cancel(id?: string) {
      if (id !== undefined && current?.id !== id) return;
      current?.controller.abort();
      current = undefined;
    },
    take(id: string) {
      if (current?.id !== id || !current.bytes) return undefined;
      const { bytes } = current;
      current = undefined;
      return bytes;
    },
    /** The cost question was answered with «no»: the picture can be used again. */
    putBack(id: string, bytes: Uint8Array) {
      current ??= { id, controller: new AbortController(), bytes };
    },
  };
}

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

export async function handleGen3dTextEvent(
  event: { type: 'booth.gen3d.text.requested'; id: string; description: string },
  session: ReturnType<typeof createGen3dTextSession>,
  run: CodexRunner,
  deadline = AbortSignal.timeout(textPolicy.timeoutMs),
): Promise<Result> {
  const pending = session.begin(event.id);
  const description = typeof event.description === 'string' ? event.description.trim() : '';
  if (event.type !== 'booth.gen3d.text.requested' || !description || description.length > textPolicy.maxDescriptionChars) {
    session.cancel(event.id);
    return { status: 'failed' };
  }
  const signal = AbortSignal.any([pending.controller.signal, deadline]);
  const interrupted = (): Result => ({ status: pending.controller.signal.aborted ? 'cancelled' : 'timeout' });
  if (signal.aborted) return interrupted();
  let abort: () => void = () => {};
  const stopped = new Promise<Result>(resolve => {
    abort = () => resolve(interrupted());
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const prompt = textPolicy.template.replace('{{description}}', () => description);
    const result = await Promise.race([stopped, Promise.resolve().then(() => signal.aborted ? interrupted() : run(prompt, signal))]);
    if (signal.aborted) return interrupted();
    if (result.status !== 'ready') return result;
    if (result.bytes.byteLength > textPolicy.maxBytes) return { status: 'oversize' };
    if (!Buffer.from(result.bytes.subarray(0, pngSignature.length)).equals(pngSignature)) return { status: 'failed' };
    pending.bytes = new Uint8Array(result.bytes);
    return { status: 'ready', bytes: pending.bytes };
  } catch {
    return signal.aborted ? interrupted() : { status: 'failed' };
  } finally {
    signal.removeEventListener('abort', abort);
    if (!pending.bytes && !pending.controller.signal.aborted) session.cancel(event.id);
  }
}

/** Resolve the CLI and its generated-image directory from the desktop process settings. */
export const runCodexPicture: CodexRunner = async (prompt, signal) => {
  const imageRoot = process.env.ELANOUS_BOOTH_CODEX_IMAGE_DIR?.trim()
    || join(codexHomeDir(homedir(), process.env), 'generated_images');
  const cwd = await mkdtemp(join(tmpdir(), 'booth-text-'));
  try {
    const login = await checkCodexLogin({ cwd, signal });
    if (login === 'missing') return { status: 'missing' };
    if (login === 'cancelled') return { status: 'failed' };
    if (login !== 'logged-in') return { status: 'login' };
    const { stdout } = await runCodexCli([
      '--enable', 'image_generation', '-a', 'never', 'exec', '--json',
      '--skip-git-repo-check', '--sandbox', 'read-only', '--', prompt,
    ], { cwd, signal });
    let thread: string | undefined;
    for (const line of stdout.split('\n')) {
      if (!line.startsWith('{')) continue;
      const event = JSON.parse(line);
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') thread = event.thread_id;
    }
    if (!thread || !/^[\da-f-]+$/i.test(thread)) return { status: 'failed' };
    const directory = join(imageRoot, thread);
    const candidates = (await readdir(directory, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.png'));
    // Drawn twice, the last one is the answer.
    const drawn = await Promise.all(candidates.map(async ({ name }) => ({ name, at: (await stat(join(directory, name))).mtimeMs })));
    const last = drawn.sort((left, right) => right.at - left.at)[0];
    if (!last) return { status: 'failed' };
    const file = await open(join(directory, last.name), 'r');
    try {
      if ((await file.stat()).size > textPolicy.maxBytes) return { status: 'oversize' };
      const buffer = Buffer.alloc(textPolicy.maxBytes + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return bytesRead > textPolicy.maxBytes
        ? { status: 'oversize' }
        : { status: 'ready', bytes: buffer.subarray(0, bytesRead) };
    } finally {
      await file.close();
    }
  } catch (error) {
    return { status: isCodexMissingError(error, signal) ? 'missing' : 'failed' };
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
};
