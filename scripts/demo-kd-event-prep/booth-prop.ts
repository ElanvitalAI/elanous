import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../src/graph-runner/in-process-registry.js';

type Policy = {
  blender: string;
  timeout_ms: number;
  scale_tolerance_mm: number;
  steps: number;
  render: { azimuth_deg: number[] };
  triposr: { checkout: string | null; python: string; entry: string; glb: string };
};

export const policy: Policy = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/kd-3d-demo.yaml'), 'utf8'));
const blenderScript = join(import.meta.dir, 'booth-preview.py');

function run(argv: [string, ...string[]], missing: string, log: string, cwd?: string): void {
  const [program, ...args] = argv;
  const result = spawnSync(program, args, { cwd, timeout: policy.timeout_ms, encoding: 'utf8' });
  writeFileSync(log, [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n'));
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') throw new Error(missing);
  if (result.status !== 0) throw new Error(`${program} failed (${result.error?.message ?? result.signal ?? result.status}). See ${log}`);
}

export function renderPreview(glb: string, sizeMm: number, directory: string, path = process.env.PATH): void {
  const blender = isAbsolute(policy.blender) ? policy.blender : Bun.which(policy.blender, { PATH: path });
  if (!blender || !existsSync(blender)) throw new Error('blender missing');
  mkdirSync(directory, { recursive: true });
  run([blender, '-b', '--python-exit-code', '1', '--python', blenderScript, '--', glb, String(sizeMm), directory],
    'blender missing', join(directory, 'blender.log'));
}

type Report = {
  bbox_m: number[];
  up_axis: string;
  scaled_bbox_mm: number[];
  floor_z_m: number;
  texture_count: number;
  renders: string[];
};

function verifiedReport(directory: string, sizeMm: number): Report {
  const report: Report = JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8'));
  const expectedRenders = policy.render.azimuth_deg.map((_, index) => `angle-${index + 1}.png`);
  if (report.up_axis !== '+Z' || report.scaled_bbox_mm.length !== 3 ||
      !report.scaled_bbox_mm.every(n => Number.isFinite(n) && n >= 0) ||
      Math.abs(Math.max(...report.scaled_bbox_mm) - sizeMm) > policy.scale_tolerance_mm ||
      !Number.isFinite(report.floor_z_m) || Math.abs(report.floor_z_m * 1000) > policy.scale_tolerance_mm ||
      JSON.stringify(report.renders) !== JSON.stringify(expectedRenders) ||
      expectedRenders.some(name => !statSync(join(directory, name)).size)) {
    throw new Error('The rendered model failed the size, floor placement, or angle checks.');
  }
  return report;
}

function html(report: Report, meshy: Report | undefined): string {
  const column = (name: string, directory: string, data: Report) => `<section><h2>${name}</h2>
<p>${data.scaled_bbox_mm.map(n => n.toFixed(1)).join(' × ')} mm · ${data.texture_count} textures · ${data.up_axis} up</p>
<a href="${directory}/report.json">Model measurements</a>
${data.renders.map((name, index) => `<img src="${directory}/${name}" alt="${name}: view ${index + 1}">`).join('\n')}</section>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Booth prop comparison</title><style>body{font:1rem system-ui;margin:2rem} main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem}img{display:block;width:100%;margin-block:1rem}</style>
<h1>Booth prop comparison</h1><p>Proposal drafts only — production dimensions come from real measurement.</p>
<main>${column('Booth Studio / TripoSR', 'booth', report)}
${meshy ? column('Meshy · CC BY 4.0', 'meshy', meshy) : '<section><h2>Meshy</h2><p>No model supplied.</p></section>'}</main></html>`;
}

export type PropInput = { photo: string; sizeMm: number; out: string; meshy?: string };

export function propHandlers(input?: PropInput): InProcessHandlerRegistry {
  const step = (action: (input: PropInput) => Record<string, unknown>): InProcessHandler => () => {
    try {
      if (!input) throw new Error('A photo, measured size, and output directory are required.');
      return { ok: true, outcome: 'ok', result: action(input) };
    } catch (error) {
      const reason = (error as Error).message;
      if (input) writeFileSync(join(input.out, 'failure.json'), JSON.stringify({ reason }));
      return { ok: false, outcome: 'fail', error: reason, result: { reason } };
    }
  };
  return {
    'prop-generate': step(({ photo, out }) => {
      const { checkout, python, entry, glb } = policy.triposr;
      if (!checkout) throw new Error('Booth Studio TripoSR checkout is not configured in the demo policy.');
      const cwd = resolve(checkout);
      const output = join(out, 'generation');
      const started = performance.now();
      run([python, join(cwd, entry), photo, '--output-dir', output, '--model-save-format', 'glb'],
        'TripoSR Python executable missing', join(out, 'triposr.log'), cwd);
      const artifact = join(output, glb);
      if (!statSync(artifact).size) throw new Error('TripoSR produced an empty GLB.');
      const result = { artifact, generation_ms: Math.round(performance.now() - started) };
      writeFileSync(join(out, 'generation.json'), JSON.stringify(result));
      return result;
    }),
    'prop-render': step(({ sizeMm, out, meshy }) => {
      const { artifact } = JSON.parse(readFileSync(join(out, 'generation.json'), 'utf8'));
      renderPreview(artifact, sizeMm, join(out, 'booth'));
      if (meshy) renderPreview(meshy, sizeMm, join(out, 'meshy'));
      return { booth: join(out, 'booth', 'report.json'), meshy: meshy ? join(out, 'meshy', 'report.json') : null };
    }),
    'prop-verify': step(({ sizeMm, out, meshy }) => {
      const boothReport = verifiedReport(join(out, 'booth'), sizeMm);
      const meshyReport = meshy ? verifiedReport(join(out, 'meshy'), sizeMm) : undefined;
      const artifact = join(out, 'index.html');
      writeFileSync(artifact, html(boothReport, meshyReport));
      return { artifact };
    }),
  };
}
