import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html>');
Object.assign(globalThis, { document: dom.window.document, DOMParser: dom.window.DOMParser });
import { describe, expect, it } from 'bun:test';
import { deflateRawSync } from 'node:zlib';
import { readDrawio } from './drawio-read';
import { unknownShapes } from './drawio-svg';

const model = '<mxGraphModel><root><mxCell id="1" vertex="1" value="&lt;script&gt;alert(1)&lt;/script&gt;" style="shape=unusual"><mxGeometry x="10" y="20" width="100" height="40"/></mxCell></root></mxGraphModel>';
describe('read-only drawio', () => {
  it('reads a plain page, keeps scripts as text and counts unknown shapes', async () => {
    const [page] = await readDrawio(`<mxfile><diagram name="One">${model}</diagram></mxfile>`);
    expect(page.cells[0].label).toBe('<script>alert(1)</script>');
    expect(page.cells[0].x).toBe(10);
    expect(unknownShapes(page)).toBe(1);
  });
  it('rejects entity declarations', async () => {
    await expect(readDrawio('<!DOCTYPE mxfile [<!ENTITY x "x">]><mxfile/>')).rejects.toThrow();
  });
  it('reads compressed and plain pages alike when raw deflate is available', async () => {
    // Node's implementation may not support deflate-raw; use the browser implementation where available.
    try { new DecompressionStream('deflate-raw' as CompressionFormat); } catch { return; }
    const packed = deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64');
    const pages = await readDrawio(`<mxfile><diagram name="One">${model}</diagram><diagram name="Two">${packed}</diagram></mxfile>`);
    expect(pages[0].cells).toEqual(pages[1].cells);
  });
});
