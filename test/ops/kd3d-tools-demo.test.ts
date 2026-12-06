import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  auditDeliverables,
  inspectGlbFile,
  parseMeasuredDimensions,
  runKd3dToolsDemo,
  TOOL_COMPARISON_ROWS,
  type BlenderExecFn,
} from '../../src/ops/kd3d-tools-demo.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function buildMinimalGlb(opts: {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly textureNames: readonly string[];
}): Uint8Array {
  const gltf = {
    asset: { version: '2.0', generator: 'kd3d-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'BoothProp' }],
    meshes: [
      {
        name: 'BoothPropMesh',
        primitives: [{ attributes: { POSITION: 0 }, material: 0 }],
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 8,
        type: 'VEC3',
        min: opts.min,
        max: opts.max,
      },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 96 }],
    buffers: [{ byteLength: 96 }],
    materials: [
      {
        name: 'PropMaterial',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
        },
      },
    ],
    textures: opts.textureNames.map((_, index) => ({ source: index })),
    images: opts.textureNames.map((name) => ({ name, mimeType: 'image/png' })),
  };

  const jsonBytes = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const paddedJsonLen = jsonBytes.length + jsonPad;
  const binLen = 96;
  const totalLen = 12 + 8 + paddedJsonLen + 8 + binLen;

  const buf = Buffer.alloc(totalLen, 0);
  // Header: magic 'glTF', version 2, length
  buf.writeUInt32LE(0x46546c67, 0);
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(totalLen, 8);
  // Chunk 0: JSON
  buf.writeUInt32LE(paddedJsonLen, 12);
  buf.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(buf, 20);
  for (let i = 0; i < jsonPad; i++) buf[20 + jsonBytes.length + i] = 0x20;
  // Chunk 1: BIN
  const binHeaderOffset = 20 + paddedJsonLen;
  buf.writeUInt32LE(binLen, binHeaderOffset);
  buf.writeUInt32LE(0x004e4942, binHeaderOffset + 4);
  return new Uint8Array(buf);
}

function seedPreparedArtifacts(preparedDir: string): void {
  for (const tool of ['meshy', 'rodin', 'realityscan', 'blender', 'booth-studio']) {
    const toolDir = join(preparedDir, tool);
    mkdirSync(toolDir, { recursive: true });
    writeFileSync(
      join(toolDir, 'prop.glb'),
      buildMinimalGlb({ min: [-0.4, 0, -0.25], max: [0.4, 1.0, 0.25], textureNames: [`${tool}_albedo.png`] }),
    );
    for (const angle of ['front', 'quarter', 'top']) {
      writeFileSync(join(toolDir, `render-${angle}.png`), Buffer.from(`PNG-${tool}-${angle}`, 'utf8'));
    }
  }
}

describe('KD-3D-TOOLS-DEMO', () => {
  test('tool catalog covers all 5 tools with free/phone account policy and no paid plans', () => {
    const ids = TOOL_COMPARISON_ROWS.map((row) => row.id);
    expect(ids).toEqual(['meshy', 'rodin', 'realityscan', 'blender', 'booth-studio']);
    for (const row of TOOL_COMPARISON_ROWS) {
      expect(row.paidPlanUsed).toBe(false);
    }
  });

  test('parseMeasuredDimensions parses meter and millimeter specs and rejects invalid input', () => {
    expect(parseMeasuredDimensions('0.8x0.5x1.0')).toEqual({ widthM: 0.8, depthM: 0.5, heightM: 1.0 });
    expect(parseMeasuredDimensions('800x500x1000mm')).toEqual({ widthM: 0.8, depthM: 0.5, heightM: 1.0 });
    expect(parseMeasuredDimensions('80x50x100cm')).toEqual({ widthM: 0.8, depthM: 0.5, heightM: 1.0 });
    expect(() => parseMeasuredDimensions('0x0.5x1.0')).toThrow();
    expect(() => parseMeasuredDimensions('bad-dims')).toThrow();
  });

  test('deliverables audit validates repo Korean script, comparison table, and prepared tool outputs', () => {
    const universe = makeTempDir('kd3d-audit-');
    const preparedDir = join(universe, 'prepared');
    seedPreparedArtifacts(preparedDir);

    const audit = auditDeliverables({
      demoScriptPath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/demo-script.ko.md'),
      comparisonTablePath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/comparison-table.md'),
      preparedDir,
      propId: 'info-desk-prop',
    });

    expect(audit.ok).toBe(true);
    expect(audit.errors).toEqual([]);
    expect(audit.toolsCovered).toEqual(['meshy', 'rodin', 'realityscan', 'blender', 'booth-studio']);
    expect(audit.hasRealMeasurementDisclaimer).toBe(true);
    expect(audit.hasFallbackFlow).toBe(true);
    expect(audit.preparedToolsCount).toBe(5);
  });

  test('happy path runs Blender headless demo against universe GLB and reports bbox, axes, textures, real-size booth placement, and 3-angle renders', async () => {
    const universe = makeTempDir('kd3d-happy-');
    const preparedDir = join(universe, 'prepared');
    const renderOutDir = join(universe, 'renders');
    const glbPath = join(universe, 'input-prop.glb');
    seedPreparedArtifacts(preparedDir);
    writeFileSync(
      glbPath,
      buildMinimalGlb({
        min: [-0.2, 0.0, -0.15],
        max: [0.2, 0.5, 0.15],
        textureNames: ['wood_albedo.png', 'wood_roughness.png'],
      }),
    );

    const inspected = inspectGlbFile(glbPath);
    expect(inspected.bboxDims).toEqual({ x: 0.4, y: 0.5, z: 0.3 });
    expect(inspected.textures).toEqual(['wood_albedo.png', 'wood_roughness.png']);

    const capturedArgs: string[] = [];
    const fakeBlender: BlenderExecFn = async (args) => {
      capturedArgs.push(...args);
      const outIdx = args.indexOf('--out-dir');
      const outDir = args[outIdx + 1]!;
      mkdirSync(outDir, { recursive: true });
      const angles = ['front', 'quarter', 'top'].map((angle, i) => {
        const filePath = join(outDir, `render-angle-${i + 1}-${angle}.png`);
        writeFileSync(filePath, Buffer.from(`FAKE-PNG-${angle}`, 'utf8'));
        return { angle, path: filePath, bytes: 16 };
      });
      const report = {
        schema: 1,
        glbPath,
        bboxDims: { x: 0.4, y: 0.5, z: 0.3 },
        axes: { forward: '-Y', up: '+Z', sourceUp: '+Y' },
        textures: ['wood_albedo.png', 'wood_roughness.png'],
        boothPlacement: {
          boothDimsM: { width: 3.0, depth: 3.0, height: 2.6 },
          requestedRealDimsM: { widthM: 0.8, depthM: 0.5, heightM: 1.0 },
          placedDimsM: { widthM: 0.8, depthM: 0.5, heightM: 1.0 },
          groundedAtZ: 0,
        },
        renders: angles,
      };
      writeFileSync(join(outDir, 'blender-report.json'), JSON.stringify(report));
      return {
        exitCode: 0,
        stdout: `[BLENDER-DEMO-REPORT] ${JSON.stringify(report)}\n`,
        stderr: '',
      };
    };

    const result = await runKd3dToolsDemo(
      {
        universeRoot: universe,
        propId: 'info-desk-prop',
        glbPath,
        measuredDims: '0.8x0.5x1.0',
        renderOutDir,
        preparedDir,
        demoScriptPath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/demo-script.ko.md'),
        comparisonTablePath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/comparison-table.md'),
        blenderScriptPath: join(REPO_ROOT, 'scripts/blender/booth-glb-demo.py'),
      },
      { execBlender: fakeBlender },
    );

    expect(capturedArgs).toContain('-b');
    expect(capturedArgs).toContain('--python');
    expect(capturedArgs).toContain('--');
    expect(capturedArgs).toContain(glbPath);
    expect(capturedArgs).toContain('0.8x0.5x1.0');
    expect(result.passed).toBe(true);
    expect(result.livePassed).toBe(true);
    expect(result.demoProceedable).toBe(true);
    expect(result.fallbackActive).toBe(false);
    expect(result.errors).toEqual([]);
    expect(result.blenderReport?.textures).toEqual(['wood_albedo.png', 'wood_roughness.png']);
    expect(result.blenderReport?.boothPlacement.placedDimsM).toEqual({ widthM: 0.8, depthM: 0.5, heightM: 1.0 });
    expect(result.blenderReport?.renders.length).toBe(3);
    expect(result.blenderReport?.renders.every((r) => existsSync(r.path))).toBe(true);
  });

  test('GLB-read failure visibly reports error and triggers prepared-result fallback', async () => {
    const universe = makeTempDir('kd3d-glb-fail-');
    const preparedDir = join(universe, 'prepared');
    const renderOutDir = join(universe, 'renders');
    const missingGlb = join(universe, 'missing-prop.glb');
    seedPreparedArtifacts(preparedDir);

    const result = await runKd3dToolsDemo({
      universeRoot: universe,
      propId: 'info-desk-prop',
      glbPath: missingGlb,
      measuredDims: '0.8x0.5x1.0',
      renderOutDir,
      preparedDir,
      demoScriptPath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/demo-script.ko.md'),
      comparisonTablePath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/comparison-table.md'),
      blenderScriptPath: join(REPO_ROOT, 'scripts/blender/booth-glb-demo.py'),
    });

    expect(result.livePassed).toBe(false);
    expect(result.passed).toBe(false);
    expect(result.glbReadError).toBeTruthy();
    expect(result.errors.some((e) => e.toLowerCase().includes('glb'))).toBe(true);
    expect(result.fallbackActive).toBe(true);
    expect(result.demoProceedable).toBe(true);
    expect(result.preparedFallback.length).toBe(5);
  });

  test('render-write failure visibly reports error and cannot pass', async () => {
    const universe = makeTempDir('kd3d-render-fail-');
    const preparedDir = join(universe, 'prepared');
    const glbPath = join(universe, 'input-prop.glb');
    const blockedOutParent = join(universe, 'readonly-parent');
    const renderOutDir = join(blockedOutParent, 'renders');
    seedPreparedArtifacts(preparedDir);
    writeFileSync(
      glbPath,
      buildMinimalGlb({ min: [-0.2, 0, -0.2], max: [0.2, 0.5, 0.2], textureNames: ['tex.png'] }),
    );
    mkdirSync(blockedOutParent, { recursive: true });
    chmodSync(blockedOutParent, 0o555);

    try {
      const result = await runKd3dToolsDemo(
        {
          universeRoot: universe,
          propId: 'info-desk-prop',
          glbPath,
          measuredDims: '0.8x0.5x1.0',
          renderOutDir,
          preparedDir,
          demoScriptPath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/demo-script.ko.md'),
          comparisonTablePath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/comparison-table.md'),
          blenderScriptPath: join(REPO_ROOT, 'scripts/blender/booth-glb-demo.py'),
        },
        {
          execBlender: async () => ({
            exitCode: 3,
            stdout: '',
            stderr: 'ERROR: render-write failed: permission denied',
          }),
        },
      );

      expect(result.passed).toBe(false);
      expect(result.livePassed).toBe(false);
      expect(result.demoProceedable).toBe(false);
      expect(result.renderWriteError).toBeTruthy();
      expect(result.errors.some((e) => e.toLowerCase().includes('render'))).toBe(true);
    } finally {
      chmodSync(blockedOutParent, 0o755);
    }
  });

  test('rejects unapproved paid plan and out-of-scope extra props or tools', async () => {
    const universe = makeTempDir('kd3d-policy-');
    const preparedDir = join(universe, 'prepared');
    const renderOutDir = join(universe, 'renders');
    const glbPath = join(universe, 'input-prop.glb');
    seedPreparedArtifacts(preparedDir);
    writeFileSync(
      glbPath,
      buildMinimalGlb({ min: [-0.2, 0, -0.2], max: [0.2, 0.5, 0.2], textureNames: ['tex.png'] }),
    );

    const paidResult = await runKd3dToolsDemo({
      universeRoot: universe,
      propId: 'info-desk-prop',
      glbPath,
      measuredDims: '0.8x0.5x1.0',
      renderOutDir,
      preparedDir,
      demoScriptPath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/demo-script.ko.md'),
      comparisonTablePath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/comparison-table.md'),
      blenderScriptPath: join(REPO_ROOT, 'scripts/blender/booth-glb-demo.py'),
      requestedPaidPlanTools: ['meshy'],
      paidPlanApproved: false,
    });
    expect(paidResult.passed).toBe(false);
    expect(paidResult.errors.some((e) => e.toLowerCase().includes('paid'))).toBe(true);

    const scopeResult = await runKd3dToolsDemo({
      universeRoot: universe,
      propId: 'info-desk-prop',
      extraPropIds: ['second-chair-prop'],
      extraToolIds: ['tripo3d'],
      glbPath,
      measuredDims: '0.8x0.5x1.0',
      renderOutDir,
      preparedDir,
      demoScriptPath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/demo-script.ko.md'),
      comparisonTablePath: join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/comparison-table.md'),
      blenderScriptPath: join(REPO_ROOT, 'scripts/blender/booth-glb-demo.py'),
    });
    expect(scopeResult.passed).toBe(false);
    expect(scopeResult.errors.some((e) => e.toLowerCase().includes('out of scope'))).toBe(true);
  });
});
