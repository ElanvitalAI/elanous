import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const path = '/v1/design/boards';
const fail = (reason: string) => simWorldFailure(reason, reason);
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STYLE-KIT-BY-USE-REST-E1', title: 'Draft a style guide from readable old works',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'style-guide');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'red.png'), await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ff0000' } }).png().toBuffer());
    await writeFile(join(root, 'blue.png'), await sharp({ create: { width: 2, height: 2, channels: 3, background: '#0000ff' } }).png().toBuffer());
    await writeFile(join(root, 'broken.png'), 'not an image');
    const works = await Promise.all(['red.png', 'broken.png', 'blue.png'].map(async name => ({ name, imageBase64: (await readFile(join(root, name))).toString('base64') })));
    let prompt = '';
    const request = (body: object, ask: (system: string, user: string) => Promise<string>) => handleDesignBoards(new Request(`http://sim${path}`, { method: 'POST', body: JSON.stringify(body) }), path, { ask });
    const res = await request({ action: 'draft-style-guide', works }, async (_system, user) => { prompt = user; return JSON.stringify({ Colour: 'Use red and blue.', 'Format and layout': 'Both works are square.', Typography: 'Not measured.', Imagery: 'Not measured.', 'Do and avoid': 'Do not copy logos or people.' }); });
    const body = await res.json() as { ok: boolean; status: string; guide: string; sources: string[]; unreadable: string[] };
    if (res.status !== 200 || !body.ok || body.status !== 'draft' || body.guide !== '## Colour\nUse red and blue.\n\n## Format and layout\nBoth works are square.\n\n## Typography\nNot measured.\n\n## Imagery\nNot measured.\n\n## Do and avoid\nDo not copy logos or people.\n\nUnreadable works (not used as sources): broken.png' || JSON.stringify(body.sources) !== '["red.png","blue.png"]' || JSON.stringify(body.unreadable) !== '["broken.png"]') return fail(`guide incorrect: ${JSON.stringify(body)}`);
    if (prompt !== '[{"name":"red.png","width":2,"height":2,"colours":["#FF0000"]},{"name":"blue.png","width":2,"height":2,"colours":["#0000FF"]}]') return fail(`wrong sources sent to brain: ${prompt}`);
    const empty = await request({ action: 'draft-style-guide', works: [works[1]] }, async () => 'unexpected');
    if (empty.status !== 422) return fail('unreadable-only works were accepted');
    const failed = await request({ action: 'draft-style-guide', works }, async () => { throw new Error('offline'); });
    if (failed.status !== 422) return fail('brain failure was accepted');
    const pixels = Buffer.from([255,0,0, 0,255,0, 0,0,255, 255,255,255, 0,0,0]);
    const png = await sharp(pixels, { raw: { width: 5, height: 1, channels: 3 } }).png().toBuffer();
    const existing = await request({ action: 'extract-palette', source: 'image', imageBase64: png.toString('base64') }, async () => 'unexpected');
    const palette = await existing.json() as { palette?: { hex: string; share: number }[] };
    if (existing.status !== 200 || JSON.stringify(palette.palette) !== '[{"hex":"#000000","share":0.2},{"hex":"#0000FF","share":0.2},{"hex":"#00FF00","share":0.2},{"hex":"#FF0000","share":0.2},{"hex":"#FFFFFF","share":0.2}]') return fail(`existing palette changed: ${JSON.stringify(palette)}`);
    ctx.recorder.event('style-guide.draft', { sources: 2, unreadable: 1 });
    return { ok: true };
  },
}];
