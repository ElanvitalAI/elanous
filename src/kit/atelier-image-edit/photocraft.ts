import { execFile } from 'node:child_process';
import { copyFile, link, lstat, mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import {
  photoCraftPolicy as policy, PsdFailure, type ImageEdit, type Point, type PsdError,
  type PsdLayer, type PsdResult, type PsdSnapshot,
} from './contract.js';

const exec = promisify(execFile);

export type PhotoCraftRun = (binary: string, args: string[], cwd: string, signal: AbortSignal) => Promise<string>;
export const runPhotoCraft: PhotoCraftRun = async (binary, args, cwd, signal) => {
  const process = exec(binary, args, {
    cwd, signal, timeout: policy.timeout_ms, maxBuffer: policy.max_receipt_bytes, windowsHide: true, encoding: 'buffer', shell: false,
  });
  const closed = new Promise<void>(resolve => process.child.once('close', () => resolve()));
  try {
    return (await process).stdout.toString('utf8');
  } finally {
    await closed;
  }
};

type Step = { id: string; params: object };

// PhotoCraft 0.24.6 `type.create` accepts numeric CSS weights 1..1000 (crates/engine-core/src/cmd/type_cmds.rs).
const cssWeightKeywords: Readonly<Record<string, number>> = { normal: 400, bold: 700 };

function resolveWeight(value: string): number | undefined {
  const trimmed = value.trim().toLowerCase();
  if (Object.hasOwn(cssWeightKeywords, trimmed)) return cssWeightKeywords[trimmed];
  if (/^\d+$/u.test(trimmed)) {
    const numeric = Number(trimmed);
    if (numeric >= 1 && numeric <= 1000) return numeric;
  }
  return undefined;
}

function parseReportedWeight(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 1000) return Math.round(value);
  if (typeof value === 'string') return resolveWeight(value);
  return undefined;
}

function finitePoint(point: Point) {
  return Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
}

function validate({ width, height, dpi, layers }: PsdSnapshot) {
  const dims = [width, height];
  if (!dims.every(n => Number.isSafeInteger(n) && n > 0 && n <= policy.max_edge_px)
      || (dpi !== undefined && (!Number.isFinite(dpi) || dpi <= 0 || dpi > policy.max_edge_px))
      || width * height > policy.max_pixels || !layers?.length || layers.length > policy.max_layers
      || layers.at(-1)?.kind !== 'image') {
    throw new PsdFailure('input', 'Unsupported PSD dimensions or layer count');
  }
  for (const layer of layers) {
    if (!layer.name?.trim() || layer.name.length > policy.max_text_characters
        || (layer.kind !== 'image' && layer.kind !== 'text')) {
      throw new PsdFailure('input', 'Invalid layer');
    }
    if (layer.kind === 'image' && layer.center && !finitePoint(layer.center)) {
      throw new PsdFailure('input', 'Invalid image placement');
    }
    if (layer.kind === 'text' && (!layer.text?.trim() || layer.text.length > policy.max_text_characters
        || !layer.font?.trim() || layer.font.length > policy.max_text_characters
        || !Number.isFinite(layer.pt) || layer.pt <= 0 || layer.pt > policy.max_edge_px
        || !/^#[a-f\d]{6}$/iu.test(layer.color) || !finitePoint(layer.baseline) || !finitePoint(layer.raster?.center)
        || (layer.weight !== undefined && (typeof layer.weight !== 'string' || resolveWeight(layer.weight) === undefined)))) {
      throw new PsdFailure('input', 'Invalid text layer');
    }
  }
}

function normalizeFont(font: string) {
  return font.replace(/\s+/gu, '').toLowerCase();
}

interface ReceiptLayer {
  name: string;
  kind: string;
  text?: {
    text: string;
    font: string;
    weight?: number | string;
    runs?: ReadonlyArray<{ len?: number; style?: { weight?: number | string } }>;
  };
}

function reportedWeightCheck(text: ReceiptLayer['text']): { reported: boolean; matches: (expected: number) => boolean } {
  if (text?.weight !== undefined && text.weight !== null) {
    const parsed = parseReportedWeight(text.weight);
    return { reported: true, matches: expected => parsed === expected };
  }
  if (Array.isArray(text?.runs)) {
    const weighted = text.runs.filter(run => run?.style?.weight !== undefined && run.style.weight !== null);
    if (weighted.length > 0) {
      const parsed = weighted.map(run => parseReportedWeight(run.style!.weight));
      return { reported: true, matches: expected => parsed.every(weight => weight === expected) };
    }
  }
  return { reported: false, matches: () => true };
}

interface PhotoCraftDeps {
  executable(signal: AbortSignal): Promise<string | undefined>;
  run?: PhotoCraftRun;
  platform?: NodeJS.Platform;
  log?: (line: string) => void;
}

export function createPhotoCraft(deps: PhotoCraftDeps): ImageEdit {
  // The measured Windows CLI preserves a Type layer when it substitutes a rendering face.
  const allowsFallbackFace = policy.fallback_face_platforms.includes(deps.platform ?? process.platform);
  return {
    kind: 'image-edit',
    async exportLayeredPsd(snapshot, dest, signal): Promise<PsdResult> {
      const began = performance.now();
      const stages: Record<string, number> = {};
      let stage = 'engine';
      let started = began;
      const next = (name: string) => {
        const now = performance.now();
        stages[stage] = (now - started) / 1000;
        started = now;
        stage = name;
      };
      let temp: string | undefined;
      let code: PsdError = 'engine-missing';
      let saved = false;
      let layers: Extract<PsdResult, { ok: true }>['layers'] = [];
      try {
        signal.throwIfAborted();
        const binary = await deps.executable(signal);
        if (!binary) throw new PsdFailure('engine-missing', 'PSD engine is missing');
        if (!isAbsolute(binary)) throw new PsdFailure('engine-integrity', 'Engine path must be absolute');
        next('input');
        code = 'input';
        validate(snapshot);
        if (!isAbsolute(dest) || extname(dest).toLowerCase() !== '.psd') throw new PsdFailure('input', 'Invalid PSD destination');
        code = 'save';
        const cwd = temp = await mkdtemp(join(dirname(dest), '.psd-'));
        const dimensions = { width: snapshot.width, height: snapshot.height };
        const run = (...args: string[]) => (deps.run ?? runPhotoCraft)(binary, args, cwd, signal);

        next('fonts');
        code = 'cli';
        const fonts = new Set<string>();
        if (snapshot.layers.some(layer => layer.kind === 'text')) {
          const receipt = JSON.parse(await run('run', '--no-gpu', '--new', JSON.stringify(dimensions), '--cmd', 'type.fonts'));
          if (receipt.command !== 'type.fonts' || !Array.isArray(receipt.result?.families)) throw new Error();
          for (const font of receipt.result.families) if (typeof font === 'string') fonts.add(normalizeFont(font));
        }
        layers = snapshot.layers.map(layer => ({
          name: layer.name,
          kind: layer.kind === 'text' && (allowsFallbackFace || fonts.has(normalizeFont(layer.font))) ? 'Type' : 'Pixel',
        }));

        next('generate');
        const stageImage = async (source: string, index: number) => {
          const ext = extname(source).toLowerCase();
          if (!isAbsolute(source) || !/^\.[a-z\d]+$/u.test(ext)) throw new PsdFailure('input', 'Invalid image path');
          const info = await lstat(source);
          if (!info.isFile() || !info.size || info.size > policy.max_image_bytes) throw new PsdFailure('input', 'Invalid layer image');
          const file = join(cwd, `layer-${index}${ext}`);
          await copyFile(source, file);
          return basename(file);
        };
        const bottom = snapshot.layers.at(-1) as Extract<PsdLayer, { kind: 'image' }>;
        const input = await stageImage(bottom.path, snapshot.layers.length - 1);
        const steps: Step[] = [
          { id: 'image.imageSize', params: { ...dimensions, resolution: snapshot.dpi } },
          { id: 'layer.renameLayer', params: { name: bottom.name } },
        ];
        for (let index = snapshot.layers.length - 2; index >= 0; index--) {
          const layer = snapshot.layers[index]!;
          if (layer.kind === 'text' && layers[index]?.kind === 'Type') {
            const [x, y] = layer.baseline;
            const color = layer.color.slice(1).match(/../gu)!.map(channel => Number.parseInt(channel, 16) / 255);
            const weight = layer.weight !== undefined ? resolveWeight(layer.weight) : undefined;
            steps.push({ id: 'type.create', params: { name: layer.name, text: layer.text, font: layer.font, size: layer.pt, color, x, y, align: layer.alignment, weight } });
          } else {
            const image = layer.kind === 'text' ? layer.raster : layer;
            const path = await stageImage(image.path, index);
            const center = image.center ?? [snapshot.width / 2, snapshot.height / 2];
            steps.push({ id: 'file.placeEmbedded', params: { path, center, fit: false, smartObject: false } },
              { id: 'layer.renameLayer', params: { name: layer.name } });
          }
        }
        const output = join(cwd, 'panel.psd');
        const args = steps.flatMap(step => ['--cmd', step.id, '--params', JSON.stringify(step.params)]);
        signal.throwIfAborted();
        const receipts = (await run('run', '--no-gpu', input, ...args, '--out', basename(output))).trim().split(/\r?\n/u)
          .map(line => JSON.parse(line) as { command: string; result?: unknown; error?: unknown });
        if (receipts.length !== steps.length || receipts.some((r, i) =>
          r.command !== steps[i]?.id || !Object.hasOwn(r, 'result') || r.error)) throw new Error();

        next('reopen');
        code = 'verify';
        const file = await lstat(output);
        if (!file.isFile() || !file.size) throw new Error();
        const info = JSON.parse(await run('info', '--detail', basename(output))) as {
          width: number; height: number; layers: ReceiptLayer[];
        };
        let weightCheckSkipped = false;
        if (info.width !== snapshot.width || info.height !== snapshot.height || info.layers?.length !== layers.length
            || !layers.every((expected, index) => {
              const actual = info.layers[index];
              const source = snapshot.layers[index];
              if (actual?.name !== expected.name || actual.kind !== expected.kind) return false;
              if (expected.kind !== 'Type') return true;
              if (source?.kind !== 'text' || actual.text?.text !== source.text
                  || typeof actual.text.font !== 'string' || normalizeFont(actual.text.font) !== normalizeFont(source.font)) {
                return false;
              }
              if (source.weight === undefined) return true;
              const requestedWeight = resolveWeight(source.weight)!;
              const reported = reportedWeightCheck(actual.text);
              if (!reported.reported) {
                weightCheckSkipped = true;
                return true;
              }
              if (!reported.matches(requestedWeight)) {
                throw new PsdFailure('verify', `Type weight mismatch: ${expected.name}`);
              }
              return true;
            })) throw new Error();

        next('save');
        code = 'save';
        signal.throwIfAborted();
        // Publish the complete file atomically without replacing an existing destination.
        await link(output, dest);
        saved = true;
        const detail = weightCheckSkipped ? 'weight check skipped: engine did not report Type layer weight on reopen' : undefined;
        return detail
          ? { ok: true, path: dest, layers, seconds: (performance.now() - began) / 1000, detail }
          : { ok: true, path: dest, layers, seconds: (performance.now() - began) / 1000 };
      } catch (error) {
        if (signal.aborted) code = 'cancelled';
        else if (error instanceof PsdFailure) code = error.code;
        return { ok: false, code, detail: error instanceof PsdFailure ? error.message : code };
      } finally {
        await (temp && rm(temp, { recursive: true, force: true }).catch(() => undefined));
        next('done');
        deps.log?.(`[atelier] psd-export ${JSON.stringify({ version: policy.version, seconds: stages, count: layers.length, kinds: layers.map(layer => layer.kind), code: saved ? 'ok' : code })}`);
      }
    },
  };
}
