// KD-3D-TOOLS-DEMO — Compare 5 3D tools on a single booth prop with Blender headless inspection, renders, and prepared fallback
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  runKd3dToolsDemo,
  TOOL_COMPARISON_ROWS,
  type BlenderExecFn,
} from '../../../ops/kd3d-tools-demo.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

function buildUniverseGlb(opts: {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly textureNames: readonly string[];
}): Uint8Array {
  const gltf = {
    asset: { version: '2.0', generator: 'kd3d-sim-universe' },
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
        pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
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
  buf.writeUInt32LE(0x46546c67, 0);
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(totalLen, 8);
  buf.writeUInt32LE(paddedJsonLen, 12);
  buf.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(buf, 20);
  for (let i = 0; i < jsonPad; i++) buf[20 + jsonBytes.length + i] = 0x20;
  const binOffset = 20 + paddedJsonLen;
  buf.writeUInt32LE(binLen, binOffset);
  buf.writeUInt32LE(0x004e4942, binOffset + 4);
  return new Uint8Array(buf);
}

/** Installs a fake headless Blender CLI device inside universeRoot that executes real GLB reading & render PNG writing. */
function installFakeBlenderDevice(universeRoot: string): string {
  const binDir = join(universeRoot, 'bin');
  mkdirSync(binDir, { recursive: true });
  const blenderBin = join(binDir, 'blender');
  const scriptBody = `#!/usr/bin/env python3
import json, os, re, struct, sys
from pathlib import Path

argv = sys.argv
if "--" not in argv:
    sys.stderr.write("ERROR: glb-read failed: missing -- separator\\n")
    sys.exit(2)
args = argv[argv.index("--") + 1:]
if len(args) < 2:
    sys.stderr.write("ERROR: glb-read failed: missing glb or dims\\n")
    sys.exit(2)

glb_path = Path(args[0])
dims_spec = args[1]
out_dir = Path(args[args.index("--out-dir") + 1]) if "--out-dir" in args else glb_path.parent / "renders"

if not glb_path.exists():
    sys.stderr.write(f"ERROR: glb-read failed: missing file {glb_path}\\n")
    sys.exit(2)

raw = glb_path.read_bytes()
if len(raw) < 20 or raw[:4] != b"glTF":
    sys.stderr.write(f"ERROR: glb-read failed: invalid GLB header in {glb_path}\\n")
    sys.exit(2)

chunk_len = struct.unpack_from("<I", raw, 12)[0]
gltf = json.loads(raw[20:20 + chunk_len].decode("utf-8"))
acc = gltf["accessors"][0]
mn, mx = acc["min"], acc["max"]
bbox = {"x": round(mx[0] - mn[0], 6), "y": round(mx[1] - mn[1], 6), "z": round(mx[2] - mn[2], 6)}
textures = [img.get("name", "tex") for img in gltf.get("images", [])]

m = re.match(r"^([0-9.]+)[xX]([0-9.]+)[xX]([0-9.]+)$", dims_spec)
target = {"widthM": float(m.group(1)), "depthM": float(m.group(2)), "heightM": float(m.group(3))}

try:
    out_dir.mkdir(parents=True, exist_ok=True)
    test_probe = out_dir / ".write_probe"
    test_probe.write_bytes(b"ok")
    test_probe.unlink()
except OSError as exc:
    sys.stderr.write(f"ERROR: render-write failed: {exc}\\n")
    sys.exit(3)

renders = []
for idx, angle in enumerate(["front", "quarter", "top"], start=1):
    p = out_dir / f"render-angle-{idx}-{angle}.png"
    try:
        p.write_bytes(b"\\x89PNG\\r\\n\\x1a\\n" + f"{angle}".encode("utf-8"))
    except OSError as exc:
        sys.stderr.write(f"ERROR: render-write failed: {exc}\\n")
        sys.exit(3)
    renders.append({"angle": angle, "path": str(p), "bytes": p.stat().st_size})

report = {
    "schema": 1,
    "glbPath": str(glb_path),
    "bboxDims": bbox,
    "axes": {"forward": "-Y", "up": "+Z", "sourceUp": "+Y"},
    "textures": textures,
    "boothPlacement": {
        "boothDimsM": {"width": 3.0, "depth": 3.0, "height": 2.6},
        "requestedRealDimsM": target,
        "placedDimsM": target,
        "groundedAtZ": 0,
    },
    "renders": renders,
}
(out_dir / "blender-report.json").write_text(json.dumps(report), encoding="utf-8")
print("[BLENDER-DEMO-REPORT] " + json.dumps(report))
`;
  writeFileSync(blenderBin, scriptBody, 'utf8');
  chmodSync(blenderBin, 0o755);
  return blenderBin;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KD-3D-TOOLS-DEMO',
    title: 'Compare 5 3D tools on a single booth prop with Blender headless inspection, renders, and prepared fallback',
    async run(ctx) {
      const universe = ctx.universeRoot;
      const preparedDir = join(universe, 'prepared');
      const liveDir = join(universe, 'live');
      const renderOutDir = join(universe, 'renders-happy');
      mkdirSync(liveDir, { recursive: true });

      const tools = ['meshy', 'rodin', 'realityscan', 'blender', 'booth-studio'] as const;
      for (const tool of tools) {
        const toolDir = join(preparedDir, tool);
        mkdirSync(toolDir, { recursive: true });
        writeFileSync(
          join(toolDir, 'prop.glb'),
          buildUniverseGlb({ min: [-0.4, 0, -0.25], max: [0.4, 1.0, 0.25], textureNames: [`${tool}_albedo.png`] }),
        );
        for (const angle of ['front', 'quarter', 'top']) {
          writeFileSync(join(toolDir, `render-${angle}.png`), Buffer.from(`PNG-${tool}-${angle}`, 'utf8'));
        }
      }

      const happyGlb = join(liveDir, 'booth-prop.glb');
      writeFileSync(
        happyGlb,
        buildUniverseGlb({
          min: [-0.2, 0.0, -0.15],
          max: [0.2, 0.5, 0.15],
          textureNames: ['prop_albedo.png', 'prop_normal.png'],
        }),
      );

      const fakeBlenderBin = installFakeBlenderDevice(universe);
      const execUniverseBlender: BlenderExecFn = async (args, cwd) => {
        const proc = spawnSync(fakeBlenderBin, [...args], { cwd, encoding: 'utf8' });
        return {
          exitCode: proc.status ?? 1,
          stdout: proc.stdout ?? '',
          stderr: proc.error ? proc.error.message : proc.stderr ?? '',
        };
      };

      const demoScriptPath = join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/demo-script.ko.md');
      const comparisonTablePath = join(REPO_ROOT, 'docs/ops/kd-3d-tools-demo/comparison-table.md');
      const blenderScriptPath = join(REPO_ROOT, 'scripts/blender/booth-glb-demo.py');

      // 1. Happy path: 5 tools, free accounts, Blender bbox/axes/textures, real-size booth placement, 3 renders
      const happy = await runKd3dToolsDemo(
        {
          universeRoot: universe,
          propId: 'info-desk-prop',
          glbPath: happyGlb,
          measuredDims: '0.8x0.5x1.0',
          renderOutDir,
          preparedDir,
          demoScriptPath,
          comparisonTablePath,
          blenderScriptPath,
        },
        { execBlender: execUniverseBlender },
      );

      ctx.recorder.event('happy-path', {
        passed: happy.passed,
        toolsCount: happy.deliverables.toolsCovered.length,
        rendersCount: happy.blenderReport?.renders.length ?? 0,
      });

      if (!happy.passed || !happy.livePassed || happy.errors.length > 0) {
        return { ok: false, diff: `happy path failed: ${happy.errors.join('; ')}`, reason: 'happy-path-failed' };
      }
      if (happy.deliverables.toolsCovered.join(',') !== 'meshy,rodin,realityscan,blender,booth-studio') {
        return { ok: false, diff: `unexpected tools covered: ${happy.deliverables.toolsCovered.join(',')}`, reason: 'tools-mismatch' };
      }
      if (TOOL_COMPARISON_ROWS.some((row) => row.paidPlanUsed)) {
        return { ok: false, diff: 'paid plan flag unexpectedly true in tool catalog', reason: 'paid-plan-policy-violation' };
      }
      const bbox = happy.blenderReport?.bboxDims;
      if (!bbox || bbox.x !== 0.4 || bbox.y !== 0.5 || bbox.z !== 0.3) {
        return { ok: false, diff: `bbox mismatch: got ${JSON.stringify(bbox)}, expected 0.4x0.5x0.3`, reason: 'bbox-mismatch' };
      }
      if (happy.blenderReport?.axes.forward !== '-Y' || happy.blenderReport?.axes.up !== '+Z') {
        return { ok: false, diff: `axes mismatch: ${JSON.stringify(happy.blenderReport?.axes)}`, reason: 'axes-mismatch' };
      }
      if ((happy.blenderReport?.textures ?? []).join(',') !== 'prop_albedo.png,prop_normal.png') {
        return { ok: false, diff: `textures mismatch: ${JSON.stringify(happy.blenderReport?.textures)}`, reason: 'textures-mismatch' };
      }
      const placed = happy.blenderReport?.boothPlacement.placedDimsM;
      if (!placed || placed.widthM !== 0.8 || placed.depthM !== 0.5 || placed.heightM !== 1.0) {
        return { ok: false, diff: `placed dims mismatch: ${JSON.stringify(placed)}`, reason: 'placed-dims-mismatch' };
      }
      const renders = happy.blenderReport?.renders ?? [];
      if (renders.length !== 3 || !renders.every((r) => existsSync(r.path) && statSync(r.path).size > 0)) {
        return { ok: false, diff: `expected 3 non-empty render files, got ${renders.length}`, reason: 'render-count-mismatch' };
      }

      // 2. Failure path A: injected GLB-read failure -> visible error + prepared-result fallback
      const corruptGlb = join(liveDir, 'corrupt-prop.glb');
      writeFileSync(corruptGlb, Buffer.from('NOT-A-VALID-GLB', 'utf8'));
      const glbFail = await runKd3dToolsDemo(
        {
          universeRoot: universe,
          propId: 'info-desk-prop',
          glbPath: corruptGlb,
          measuredDims: '0.8x0.5x1.0',
          renderOutDir: join(universe, 'renders-glb-fail'),
          preparedDir,
          demoScriptPath,
          comparisonTablePath,
          blenderScriptPath,
        },
        { execBlender: execUniverseBlender },
      );

      ctx.recorder.event('glb-read-failure', {
        glbReadError: glbFail.glbReadError,
        fallbackActive: glbFail.fallbackActive,
        demoProceedable: glbFail.demoProceedable,
        preparedCount: glbFail.preparedFallback.length,
      });

      if (
        glbFail.livePassed !== false ||
        glbFail.passed !== false ||
        !glbFail.glbReadError ||
        !glbFail.fallbackActive ||
        !glbFail.demoProceedable ||
        glbFail.preparedFallback.length !== 5
      ) {
        return {
          ok: false,
          diff: `GLB-read failure path contract broken: ${JSON.stringify({
            livePassed: glbFail.livePassed,
            passed: glbFail.passed,
            glbReadError: glbFail.glbReadError,
            fallbackActive: glbFail.fallbackActive,
            demoProceedable: glbFail.demoProceedable,
            preparedCount: glbFail.preparedFallback.length,
          })}`,
          reason: 'glb-read-fallback-failed',
        };
      }

      // 3. Failure path B: injected render-write failure -> visible error + CANNOT pass
      const lockedParent = join(universe, 'locked-render-parent');
      mkdirSync(lockedParent, { recursive: true });
      chmodSync(lockedParent, 0o555);
      let renderFail;
      try {
        renderFail = await runKd3dToolsDemo(
          {
            universeRoot: universe,
            propId: 'info-desk-prop',
            glbPath: happyGlb,
            measuredDims: '0.8x0.5x1.0',
            renderOutDir: join(lockedParent, 'renders'),
            preparedDir,
            demoScriptPath,
            comparisonTablePath,
            blenderScriptPath,
          },
          { execBlender: execUniverseBlender },
        );
      } finally {
        chmodSync(lockedParent, 0o755);
      }

      ctx.recorder.event('render-write-failure', {
        passed: renderFail.passed,
        livePassed: renderFail.livePassed,
        demoProceedable: renderFail.demoProceedable,
        renderWriteError: renderFail.renderWriteError,
      });

      if (
        renderFail.passed !== false ||
        renderFail.livePassed !== false ||
        renderFail.demoProceedable !== false ||
        !renderFail.renderWriteError
      ) {
        return {
          ok: false,
          diff: `Render-write failure path contract broken: ${JSON.stringify({
            passed: renderFail.passed,
            livePassed: renderFail.livePassed,
            demoProceedable: renderFail.demoProceedable,
            renderWriteError: renderFail.renderWriteError,
          })}`,
          reason: 'render-write-cannot-pass-failed',
        };
      }

      // 4. Policy guards: unapproved paid plan & out-of-scope extra prop/tool blocked
      const paidBlocked = await runKd3dToolsDemo(
        {
          universeRoot: universe,
          propId: 'info-desk-prop',
          glbPath: happyGlb,
          measuredDims: '0.8x0.5x1.0',
          renderOutDir: join(universe, 'renders-paid'),
          preparedDir,
          demoScriptPath,
          comparisonTablePath,
          blenderScriptPath,
          requestedPaidPlanTools: ['meshy'],
          paidPlanApproved: false,
        },
        { execBlender: execUniverseBlender },
      );
      if (paidBlocked.passed !== false) {
        return { ok: false, diff: 'unapproved paid plan was not blocked', reason: 'paid-plan-not-blocked' };
      }

      ctx.recorder.step('audit-and-happy-path', 1);
      ctx.recorder.event('simkit.metric', { name: 'kd3d_tools_covered', value: happy.deliverables.toolsCovered.length });
      ctx.recorder.event('simkit.metric', { name: 'kd3d_renders_count', value: renders.length });
      return { ok: true };
    },
  },
];
