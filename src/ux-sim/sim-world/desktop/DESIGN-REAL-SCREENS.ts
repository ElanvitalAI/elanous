// DESIGN-REAL-SCREENS — C1 picture drop -> reload + PNG, C2 shadow/corners/text parity, C3 Make it real, E1 bad/oversized picture refused.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { createDesignBoard, DESIGN_IMAGE_MAX_BYTES, type DesignBoard, type DesignLayer } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { drawFrame, drawText, frameSvg } from '../../../design/free-canvas.js';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import type { SimWorldScenario } from '../types.js';

const AT = '2026-12-28T00:00:00.000Z';
const fail = (reason: string) => ({ ok: false as const, diff: reason, reason });

function collectTexts(layers: readonly DesignLayer[]): string[] {
  const out: string[] = [];
  for (const l of layers) {
    if (l.text) out.push(l.text);
    if (l.children?.length) out.push(...collectTexts(l.children));
  }
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-REAL-SCREENS',
  title: 'Realistic screens: pictures, shadows/corners/text styles, and Make it real',
  run: async (ctx) => {
    const projectRoot = join(ctx.universeRoot, `project-${ctx.seed}`);
    const boardId = 'real-screens';
    const path = `${DESIGN_BOARDS_PATH}/${boardId}`;
    const store = createDesignStore({ projectRoot });

    // Seed a board with a login wireframe frame.
    const initial = applyCanvasOps(
      createDesignBoard({ id: boardId, projectId: 'project', title: 'Login Flow', updatedAt: AT }),
      [{
        op: 'add-frame',
        id: 'login-wire',
        title: 'Login Wireframe',
        width: 390,
        height: 844,
        fill: '#f5f5f5',
        layers: [
          { id: 'wire-title', kind: 'text', text: 'Sign in', at: { x: 24, y: 80, w: 342, h: 40 }, style: { font: 'Pretendard Bold 28', color: '#111111' } },
          { id: 'wire-email', kind: 'input', text: 'Email', at: { x: 24, y: 160, w: 342, h: 44 } },
          { id: 'wire-pass', kind: 'input', text: 'Password', at: { x: 24, y: 220, w: 342, h: 44 } },
          { id: 'wire-cta', kind: 'button', text: 'Continue', at: { x: 24, y: 290, w: 342, h: 48 }, style: { fill: '#d4d4d4', color: '#111111', radius: 8 } },
        ],
      }],
      AT,
    ).board;
    store.saveBoard(initial);

    let askCallCount = 0;
    const deps: Partial<DesignBoardsRouteDeps> = {
      resolveRepository: () => ({ repoRoot: projectRoot, repoSource: 'config' }),
      now: () => AT,
      askEdit: async () => {
        askCallCount += 1;
        return JSON.stringify({
          say: 'Created a realistic login screen beside the wireframe.',
          ops: [{
            op: 'add-frame',
            id: 'login-real',
            title: 'Login Real',
            width: 390,
            height: 844,
            fill: '#0f172a',
            layers: [
              { id: 'real-card', kind: 'container', at: { x: 20, y: 60, w: 350, h: 320 }, style: { fill: '#1e293b', radius: 16, shadow: { x: 0, y: 12, blur: 24, colour: '#000000' } } },
              { id: 'real-title', kind: 'text', text: 'Sign in', at: { x: 40, y: 90, w: 310, h: 40 }, style: { font: 'Pretendard Bold 28', color: '#f8fafc', lineHeight: 36, letterSpacing: -0.5 } },
              { id: 'real-email', kind: 'input', text: 'Email', at: { x: 40, y: 160, w: 310, h: 44 }, style: { fill: '#0f172a', color: '#e2e8f0', radius: 10, stroke: '#334155', strokeWidth: 1 } },
              { id: 'real-pass', kind: 'input', text: 'Password', at: { x: 40, y: 220, w: 310, h: 44 }, style: { fill: '#0f172a', color: '#e2e8f0', radius: 10, stroke: '#334155', strokeWidth: 1 } },
              { id: 'real-cta', kind: 'button', text: 'Continue', at: { x: 40, y: 290, w: 310, h: 48 }, style: { fill: '#3b82f6', color: '#ffffff', radius: 10, shadow: { x: 0, y: 4, blur: 12, colour: '#1d4ed8' } } },
              { id: 'real-caption', kind: 'text', text: 'Welcome back', at: { x: 40, y: 500, w: 240, h: 36 }, style: { font: 'Pretendard Regular 14', color: '#94a3b8', lineHeight: 22, letterSpacing: 1.5, italic: true } },
            ],
          }],
        });
      },
    };

    const post = (body: unknown) => handleDesignBoards(
      new Request(`http://sim${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      path,
      deps,
    );
    const get = () => handleDesignBoards(new Request(`http://sim${path}`, { method: 'GET' }), path, deps);

    // Policy check: 8 MB limit lives in policy file
    if (DESIGN_IMAGE_MAX_BYTES !== 8 * 1024 * 1024) {
      return fail(`expected DESIGN_IMAGE_MAX_BYTES to be 8 MB (8388608), got ${DESIGN_IMAGE_MAX_BYTES}`);
    }

    // E1: Oversized (> 8 MB) or non-picture upload is refused in words and adds nothing
    const oversizedBuf = Buffer.alloc(DESIGN_IMAGE_MAX_BYTES + 128, 0x41);
    const oversizedRes = await post({ action: 'upload-asset', name: 'huge.png', dataUrl: `data:image/png;base64,${oversizedBuf.toString('base64')}` });
    if (oversizedRes.status === 200) return fail('oversized picture should be refused');
    const oversizedBody = await oversizedRes.json() as { ok?: boolean; why?: string };
    if (oversizedBody.ok !== false || !oversizedBody.why || oversizedBody.why.trim().length < 4) {
      return fail('oversized picture refusal must explain why in words');
    }

    const notPicRes = await post({ action: 'upload-asset', name: 'notes.txt', dataUrl: `data:text/plain;base64,${Buffer.from('hello world').toString('base64')}` });
    if (notPicRes.status === 200) return fail('non-picture should be refused');
    const notPicBody = await notPicRes.json() as { ok?: boolean; why?: string };
    if (notPicBody.ok !== false || !notPicBody.why || notPicBody.why.trim().length < 4) {
      return fail('non-picture refusal must explain why in words');
    }

    const assetsDir = join(projectRoot, '.elanous', 'design');
    if (existsSync(assetsDir) && readdirSync(assetsDir).some((f) => f.endsWith('.png'))) {
      return fail('refused uploads must not write any asset file');
    }

    // C1: Drop/upload a real picture -> kept as project asset, survives reload, and renders in exported PNG
    const samplePng = await sharp({ create: { width: 120, height: 80, channels: 4, background: { r: 220, g: 38, b: 38, alpha: 1 } } }).png().toBuffer();
    const uploadRes = await post({ action: 'upload-asset', name: `hero-${ctx.seed}.png`, dataUrl: `data:image/png;base64,${samplePng.toString('base64')}` });
    if (uploadRes.status !== 200) return fail(`upload-asset failed with ${uploadRes.status}`);
    const uploadBody = await uploadRes.json() as { ok?: boolean; asset?: string; dataUrl?: string };
    if (!uploadBody.ok || !uploadBody.asset || !uploadBody.dataUrl?.startsWith('data:image/png;base64,')) {
      return fail('upload-asset must return asset name and PNG dataUrl');
    }
    if (!existsSync(join(assetsDir, uploadBody.asset))) {
      return fail('uploaded picture must be kept in .elanous/design as a project asset');
    }

    // Add the image layer + C2 shadow/corners/blur/text styles onto login-wire (or a new frame)
    const addImgRes = await post({
      action: 'canvas-ops',
      ops: [
        {
          op: 'add-layer',
          frame: 'login-wire',
          layer: {
            id: 'hero-pic',
            name: 'Hero Picture',
            kind: 'image',
            imageSrc: uploadBody.dataUrl,
            at: { x: 24, y: 360, w: 180, h: 120 },
            style: {
              fit: 'contain',
              radius: 16,
              shadow: { x: 0, y: 8, blur: 16, colour: '#0f172a' },
              blur: 2,
            },
          },
        },
        {
          op: 'add-layer',
          frame: 'login-wire',
          layer: {
            id: 'caption-text',
            name: 'Caption',
            kind: 'text',
            text: 'Welcome back',
            at: { x: 24, y: 500, w: 240, h: 36 },
            style: {
              font: 'Pretendard Regular 14',
              color: '#334155',
              lineHeight: 22,
              letterSpacing: 1.5,
              italic: true,
            },
          },
        },
      ],
    });
    if (addImgRes.status !== 200) return fail(`canvas-ops add image/style failed with ${addImgRes.status}`);

    // Reload board and verify image + style survived
    const reloadRes = await get();
    if (reloadRes.status !== 200) return fail(`reload failed with ${reloadRes.status}`);
    const reloaded = (await reloadRes.json() as { board: DesignBoard }).board;
    const wireFrame = reloaded.frames.find((f) => f.id === 'login-wire');
    if (!wireFrame) return fail('login-wire missing after reload');
    const heroLayer = wireFrame.layers.find((l) => l.id === 'hero-pic');
    if (!heroLayer?.imageSrc || heroLayer.style?.fit !== 'contain' || heroLayer.style?.radius !== 16 || !heroLayer.style?.shadow) {
      return fail('image layer or its fit/radius/shadow style did not survive reload');
    }

    // C2: Page drawFrame and export frameSvg must match and render into PNG
    const pageSvg = drawText(drawFrame(reloaded, wireFrame));
    const exportSvgText = frameSvg(reloaded, wireFrame);
    if (pageSvg !== exportSvgText) return fail('page drawFrame and export frameSvg diverge');
    if (!exportSvgText.includes('feDropShadow') || !exportSvgText.includes('feGaussianBlur') || !exportSvgText.includes('font-style="italic"') || !exportSvgText.includes('letter-spacing="1.5"')) {
      return fail('SVG output missing shadow, blur, italic, or letter-spacing');
    }

    const expRes = await post({ action: 'export-frame', frameId: 'login-wire' });
    if (expRes.status !== 200) return fail(`export-frame failed with ${expRes.status}`);
    const expBody = await expRes.json() as { files?: string[] };
    const pngRel = expBody.files?.find((f) => f.endsWith('.png'));
    if (!pngRel || !existsSync(join(projectRoot, pngRel))) return fail('exported PNG missing');
    const stats = await sharp(readFileSync(join(projectRoot, pngRel))).stats();
    if (!(stats.channels[0]!.min < stats.channels[0]!.max)) return fail('exported PNG is blank');

    // C3: Make it real on login-wire adds one frame beside it with every text of the wireframe, leaving wireframe unchanged
    const beforeWire = JSON.stringify(wireFrame);
    const realRes = await post({
      action: 'canvas-ask',
      frame: 'login-wire',
      text: 'Make it real: create a realistic copy of this frame beside it using a bundled theme, keeping every text and place, adding shadows and icons.',
    });
    if (realRes.status !== 200) return fail(`make it real failed with ${realRes.status}`);
    if (askCallCount !== 1) return fail(`expected 1 canvas-ask call, got ${askCallCount}`);
    const realBody = await realRes.json() as { ok?: boolean; board?: DesignBoard };
    const afterBoard = realBody.board!;
    if (afterBoard.frames.length !== 2) return fail(`expected 2 frames after Make it real, got ${afterBoard.frames.length}`);
    const wireAfter = afterBoard.frames.find((f) => f.id === 'login-wire');
    const realFrame = afterBoard.frames.find((f) => f.id !== 'login-wire');
    if (!wireAfter || !realFrame) return fail('expected both wireframe and real frame');
    if (JSON.stringify(wireAfter) !== beforeWire) return fail('wireframe was modified by Make it real');
    if ((realFrame.at?.x ?? 0) <= (wireAfter.at?.x ?? 0)) return fail('real frame must be placed beside the wireframe');
    const wireTexts = collectTexts(wireAfter.layers);
    const realTexts = new Set(collectTexts(realFrame.layers));
    for (const txt of wireTexts) {
      if (!realTexts.has(txt)) return fail(`real frame missing wireframe text: ${txt}`);
    }

    ctx.recorder.event('design.real-screens', { seed: ctx.seed, ok: true });
    return { ok: true as const };
  },
}];
