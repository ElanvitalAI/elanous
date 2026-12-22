import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import policy from '../../../graphs/policies/motion-editable-source.yaml';
import { validateProvenancePlan } from '../../ad-pipeline/provenance.js';
import { hyperframesRender } from './hyperframes.js';
import { ffmpeg, probeDuration } from './ffmpeg.js';
import type { Recipe, RecipeCtx } from './types.js';

/** Self-contained HTML scenes: tokens use {{brandColor}}; no runtime token lookup. */
export interface MotionProject {
  schema: 'motion-project@1';
  engine: string;
  rights: 'own' | 'consenting';
  tokens: Record<string, string>;
  scenes: { id: string; file: string; seconds: number }[];
  shotlist: Record<string, unknown>;
}
export interface MotionRenderer {
  /** Bump when the rendering environment changes; participates in cache identity. */
  revision: string;
  scene(html: string, seconds: number, dir: string, log: RecipeCtx['log']): Promise<string>;
  compose(clips: string[], dir: string): Promise<string>;
}
const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const tokenPattern = /\{\{([A-Za-z][\w-]*)\}\}/g;
const maxScenes = Math.max(1, Math.min(1000, Number(policy.max_scenes) || 1));

function resolveScenes(project: MotionProject, root: string) {
  if (project.schema !== 'motion-project@1' || !['own', 'consenting'].includes(project.rights)) {
    throw new Error('Only own or explicitly consenting content can be delivered.');
  }
  const engine = project.engine.toLowerCase().replace(/[ _.]/g, '-');
  if (policy.denied.includes(engine) || !Object.hasOwn(policy.allowed, engine)) {
    throw new Error(`Engine license refused: ${engine}`);
  }
  if (engine !== 'hyperframes') throw new Error(`Allowed engine needs a renderer adapter: ${engine}`);
  if (!project.shotlist || !Object.keys(project.shotlist).length || !project.tokens ||
      !Array.isArray(project.scenes) || !project.scenes.length || project.scenes.length > maxScenes) {
    throw new Error('A shotlist, tokens and scenes are required.');
  }
  const ids = new Set<string>();
  return project.scenes.map(scene => {
    if (!/^[A-Za-z0-9_-]+$/.test(scene.id) || ids.has(scene.id) ||
        !Number.isFinite(scene.seconds) || scene.seconds <= 0 || scene.file !== `${scene.id}.html`) {
      throw new Error('Scene IDs must be unique and safe; duration and source must be present.');
    }
    ids.add(scene.id);
    const path = join(root, scene.file);
    if (dirname(realpathSync(path)) !== realpathSync(root)) throw new Error('Scene source escapes the project.');
    const template = readFileSync(path, 'utf8');
    if (!template.trim()) throw new Error('Empty scene source.');
    if (/<script\b|\b(?:src|href)\s*=|url\s*\(|@import/i.test(template)) {
      throw new Error('Scenes must be self-contained: external resources and scripts are not supported.');
    }
    const used: Record<string, string> = {};
    const html = template.replace(tokenPattern, (_, name: string) => {
      const value = Object.hasOwn(project.tokens, name) ? project.tokens[name] : undefined;
      // Color tokens cannot inject HTML, code or additional asset dependencies.
      if (!value || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`Missing or invalid color token: ${name}`);
      used[name] = value;
      return value;
    });
    return { ...scene, html, template, used };
  });
}

const localRenderer: MotionRenderer = {
  revision: 'hyperframes-self-contained@1',
  async scene(html, seconds, dir, log) {
    writeFileSync(join(dir, 'index.html'), html);
    const result = await hyperframesRender()({ workdir: dir, state: { hyperframes_project: dir }, log });
    const path = result.produced?.hf_render_path;
    if (result.outcome !== 'ok' || typeof path !== 'string') throw new Error(result.note ?? 'Scene QC failed.');
    const measured = probeDuration(path);
    if (measured.dur === null || Math.abs(measured.dur - seconds) > 0.1) throw new Error('Scene duration differs from the EDL.');
    return path;
  },
  async compose(clips, dir) {
    // Relative, generated names keep concat independent of the original project location.
    const list = join(dir, 'concat.txt');
    clips.forEach((clip, i) => copyFileSync(clip, join(dir, `clip-${i}.mp4`)));
    writeFileSync(list, clips.map((_, i) => `file 'clip-${i}.mp4'`).join('\n'));
    const master = join(dir, 'master.mp4');
    const result = ffmpeg(['-f', 'concat', '-safe', '1', '-i', list, '-c', 'copy', master]);
    if (!result.ok || probeDuration(master).dur === null) throw new Error('Master composition/QC failed.');
    return master;
  },
};

/** Independent readback: missing, empty or modified package files never count as delivered. */
export function validateMotionDelivery(dir: string): void {
  const manifest = json(join(dir, 'delivery.json')) as { files: Record<string, string> };
  const required = ['master.mp4', 'source/project.json', 'source/edl.json',
    'source/shotlist.json', 'provenance.json', 'cost.json'];
  for (const name of required) if (!manifest.files?.[name]) throw new Error(`Delivery is missing ${name}`);
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (!/^(?:source\/)?[A-Za-z0-9_.-]+$/.test(name)) throw new Error('Unsafe delivery path.');
    const bytes = readFileSync(join(dir, name));
    if (!bytes.length || digest(bytes) !== hash) throw new Error(`Delivery integrity failed: ${name}`);
  }
  const project = json(join(dir, 'source/project.json')) as MotionProject;
  resolveScenes(project, join(dir, 'source'));
  for (const scene of project.scenes) {
    const name = `source/${scene.id}.html`;
    if (!manifest.files[name]) throw new Error(`Missing editable scene: ${scene.id}`);
  }
}

/** Live recipe. Each successful call publishes a complete, immutable delivery folder. */
export function motionEditableDelivery(renderer: MotionRenderer = localRenderer): Recipe {
  return async ctx => {
    let stage: string | undefined;
    try {
      const input = String(ctx.state.motion_project);
      const project = json(input) as MotionProject;
      const scenes = resolveScenes(project, dirname(input));
      const cache = join(ctx.workdir, 'motion-cache');
      mkdirSync(cache, { recursive: true });
      const clips: string[] = [], rendered: string[] = [], reused: string[] = [];
      const records: Record<string, unknown>[] = [];
      for (const scene of scenes) {
        const key = digest(JSON.stringify([renderer.revision, project.engine, scene.html, scene.seconds]));
        const dir = join(cache, key), clip = join(dir, 'scene.mp4'), receipt = join(dir, 'receipt.json');
        let hit = false;
        try { hit = existsSync(clip) && digest(readFileSync(clip)) === json(receipt).hash; } catch { /* Repair incomplete cache. */ }
        const start = performance.now();
        if (!hit) {
          mkdirSync(dir, { recursive: true });
          const output = await renderer.scene(scene.html, scene.seconds, dir, ctx.log);
          if (!readFileSync(output).length) throw new Error(`Empty rendered scene: ${scene.id}`);
          if (output !== clip) copyFileSync(output, clip);
          save(receipt, { hash: digest(readFileSync(clip)) });
        }
        (hit ? reused : rendered).push(scene.id);
        const record = { scene: scene.id, key, reused: hit, elapsedMs: performance.now() - start, tokens: Object.keys(scene.used) };
        records.push(record);
        ctx.log('motion.scene', record);
        clips.push(clip);
      }
      // A private staging folder prevents a failed rerender from corrupting an earlier delivery.
      stage = join(ctx.workdir, `motion-stage-${crypto.randomUUID()}`);
      mkdirSync(join(stage, 'source'), { recursive: true });
      const master = await renderer.compose(clips, stage);
      if (master !== join(stage, 'master.mp4')) copyFileSync(master, join(stage, 'master.mp4'));
      save(join(stage, 'source/project.json'), project);
      save(join(stage, 'source/shotlist.json'), project.shotlist);
      let time = 0;
      save(join(stage, 'source/edl.json'), scenes.map(scene => {
        const row = { scene: scene.id, start: time, seconds: scene.seconds }; time += scene.seconds; return row;
      }));
      for (const scene of scenes) writeFileSync(join(stage, 'source', scene.file), scene.template);
      const provenance = { provenance: 'generated' as const,
        disclosure: { step: 'delivery', text: 'Includes code-rendered visuals.' },
        engine: project.engine, license: policy.allowed.hyperframes, rights: project.rights,
        renderer: renderer.revision, scenes: records, review: 'not-performed' };
      validateProvenancePlan(provenance);
      save(join(stage, 'provenance.json'), provenance);
      save(join(stage, 'cost.json'), { currency: 'USD', apiUsd: 0, localCompute: 'unmetered', rendered, reused });
      const files = ['master.mp4', 'source/project.json', 'source/edl.json',
        'source/shotlist.json', 'provenance.json', 'cost.json', ...scenes.map(s => `source/${s.id}.html`)];
      save(join(stage, 'delivery.json'), { schema: 'motion-delivery@1',
        files: Object.fromEntries(files.map(name => [name, digest(readFileSync(join(stage!, name)))])) });
      validateMotionDelivery(stage);
      const destination = join(ctx.workdir, `motion-delivery-${crypto.randomUUID()}`);
      renameSync(stage, destination);
      ctx.log('motion.delivery', { destination, rendered, reused });
      return { outcome: 'ok', produced: { motion_delivery: destination, rendered_scenes: rendered, reused_scenes: reused } };
    } catch (error) {
      if (stage) rmSync(stage, { recursive: true, force: true });
      const note = `Motion delivery needs repair: ${String(error)}`;
      ctx.log('motion.needs-human', { note });
      return { outcome: 'needs-human', note };
    }
  };
}
export const MOTION_EDITABLE = { 'motion-editable-deliver': motionEditableDelivery() };
