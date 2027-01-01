// DESIGN-PICTURES-MANY — several pictures dropped at once on the shipped board page, over the real board door and real files: upright, beside each
// other, one undo for all, what cannot come in named; an iPhone photo where this computer can read it and where it cannot; a name that points outside.
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { createDesignBoard, type DesignBoard } from '../../../design/design-model.js';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { pagePart, screen } from './docs-screen.js';

const AT = '2026-12-31T00:00:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PICTURES-MANY',
  title: 'Several pictures dropped on a board come in together, upright and beside each other, iPhone photos too',
  async run(ctx) {
    const failures: string[] = [], root = join(ctx.universeRoot, 'trip'), kept = globalThis.FileReader;
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.pictures', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    mkdirSync(root, { recursive: true });
    const store = createDesignStore({ projectRoot: root });
    store.saveBoard(applyCanvasOps(createDesignBoard({ id: 'trip', projectId: 'p', title: '여행', updatedAt: AT }), [{ op: 'add-frame', id: 'page', title: '여행', width: 1200, height: 800 }], AT).board);
    const board = (): DesignBoard => store.loadBoard('trip')!;
    let reads = true; // whether this computer has a reader for iPhone photos
    const photo = (width: number, height: number, turned = false) => sharp({ create: { width, height, channels: 3, background: { r: 40, g: 90, b: 160 } } }).withMetadata(turned ? { orientation: 6 } : {}).jpeg().toBuffer();
    const upright = await photo(300, 200), turned = await photo(400, 200, true);
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(64)]);
    const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' as const }), now: () => AT, heic: async () => (reads ? turned : null) };
    const door = async (path: string, init?: RequestInit): Promise<Response> => handleDesignBoards(new Request(`http://pc${path}`, init), path.split('?')[0]!, deps);
    const page = await screen('http://pc/app/design/studio/?board=trip');
    globalThis.FileReader = class { result = ''; onload: (() => void) | null = null; readAsDataURL(f: File): void { void f.arrayBuffer().then((b) => { this.result = `data:${f.type || 'application/octet-stream'};base64,${Buffer.from(b).toString('base64')}`; this.onload?.(); }); } } as never;
    try {
      const { DesignStudio } = await pagePart('components/design/DesignStudio'), { studioDoor } = await pagePart('lib/design/studio-door') as { studioDoor: (c: unknown, id: string) => { look(): Promise<unknown> } };
      const studio = studioDoor({ fetchResponse: door }, 'trip');
      await page.show(DesignStudio, { board: await studio.look(), door: studio });
      const stage = page.all('[data-el="design.studio.stage"]')[0]!;
      const file = (bytes: Buffer, name: string, type: string): File => new File([new Uint8Array(bytes)], name, { type });
      /** Lets files go over the middle of the frame, wherever the page has put it. */
      const drop = async (files: File[]): Promise<void> => {
        const seen = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/u.exec(page.all('[data-el="design.studio.stage"] > div').map((d) => d.getAttribute('style') ?? '').join(' '))!;
        const [x, y, zoom] = [Number(seen[1]), Number(seen[2]), Number(seen[3])] as const, box = (stage as unknown as { getBoundingClientRect(): { left: number; top: number } }).getBoundingClientRect();
        await page.send(stage, 'onDrop', { preventDefault: () => undefined, clientX: box.left + x + 600 * zoom, clientY: box.top + y + 400 * zoom, dataTransfer: { files, types: ['Files'], getData: () => '' } });
      };
      const layers = () => board().frames[0]!.layers;
      await drop([file(upright, '바다.jpg', 'image/jpeg'), file(turned, '../../산.jpg', 'image/jpeg'), file(Buffer.from('words'), '메모.txt', 'text/plain'), file(heic, 'IMG_7.HEIC', '')]);
      check('all pictures of one drop are kept', await page.until(() => layers().length === 3), true);
      const at = layers().map((l) => l.at!);
      check('the photo held upright stands upright', at.map((a) => (a.w > a.h ? 'wide' : 'tall')), ['wide', 'tall', 'tall']);
      check('beside each other, inside the frame', at.every((a, i) => a.x >= 0 && a.y >= 0 && a.x + a.w <= 1200 && a.y + a.h <= 800 && at.slice(i + 1).every((b) => b.x >= a.x + a.w || b.y >= a.y + a.h || b.x + b.w <= a.x)), true);
      check('what did not come in is named', page.all('[role="status"]').some((s) => s.textContent?.includes('메모.txt')), true);
      check('a name with .. stays inside', [readdirSync(join(root, '.elanous', 'design')).filter((f) => f.endsWith('.png')).sort(), existsSync(join(root, '산.png')), existsSync(join(ctx.universeRoot, '산.png'))], [['IMG_7.png', '바다.png', '산.png'], false, false]);
      check('no half-written file is left', readdirSync(join(root, '.elanous', 'design')).filter((f) => f.includes('.tmp')), []);

      await drop([file(upright, '하나.jpg', 'image/jpeg')]);
      check('one picture comes in where it is let go', await page.until(() => layers().length === 4), true);
      check('its middle is there', [layers()[3]!.at!.x + layers()[3]!.at!.w / 2, layers()[3]!.at!.y + layers()[3]!.at!.h / 2].map((n) => Math.round(n / 10) * 10), [600, 400]);
      const undo = page.all('[data-el="design.studio.undo"]')[0]!;
      await page.press(undo); check('undo takes the last one', await page.until(() => layers().length === 3), true);
      await page.press(undo); check('one undo takes back the whole drop', await page.until(() => layers().length === 0), true);

      reads = false;
      await drop([file(heic, 'IMG_8.HEIC', 'image/heic')]);
      check('a computer that cannot read an iPhone photo says what to do', await page.until(() => /HEIC/u.test(page.all('[role="status"]')[0]?.textContent ?? '')), true);
      check('and nothing is added', layers().length, 0);
    } finally { globalThis.FileReader = kept; await page.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
