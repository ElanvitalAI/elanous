// Thin scene driver over the repository's CDP transport. It only owns the browser and tabs it starts.
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { createCdpClientFromEndpoint, resolveDebuggerUrl, type CdpClient } from '../../../browser-cdp/client.js';
import { simkitPorts } from '../../simkit/isolation.js';

const timeoutMs = 120_000;
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const literal = (value: unknown) => JSON.stringify(value ?? null, (_key, item) => item instanceof Uint8Array ? Array.from(item) : item);

type Handler = (_source: unknown, ...args: any[]) => unknown;
export class PavilionSceneBrowser {
  private constructor(private readonly child: ChildProcess, private readonly port: number) {}
  static async launch(binary: string, root: string, seed: number): Promise<PavilionSceneBrowser> {
    const ports = simkitPorts();
    const port = ports[seed - 1];
    if (port === undefined) throw new Error('No isolated browser port for this seed');
    const child = spawn(binary, [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${join(root, 'chrome-profile')}`, '--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
    try { await resolveDebuggerUrl(port, { attachTimeoutMs: timeoutMs }); return new PavilionSceneBrowser(child, port); }
    catch (error) { child.kill('SIGKILL'); throw error; }
  }
  async newPage(): Promise<PavilionScenePage> {
    const client = await createCdpClientFromEndpoint(this.port, { timeoutMs });
    await client.send!('Page.enable'); await client.send!('Runtime.enable');
    await client.send!('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    return new PavilionScenePage(client);
  }
  async close() { this.child.kill('SIGTERM'); await Promise.race([new Promise<void>(resolve => this.child.once('exit', () => resolve())), delay(5000)]); if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL'); }
}

export class PavilionScenePage {
  private handlers = new Map<string, Handler>();
  private init: string[] = [];
  private unsubscribe?: () => void;
  private closed = false;
  constructor(private readonly c: CdpClient) {}
  async exposeBinding(name: string, handler: Handler) { this.handlers.set(name, handler); }
  async addInitScript(fn: () => void) { this.init.push(`(${fn.toString()})()`); }
  async goto(url: string) {
    await this.c.send!('Runtime.addBinding', { name: '__pavilionBinding' });
    this.unsubscribe = this.c.on!('Runtime.bindingCalled', event => {
      const params = event.params as { name?: string; payload?: string };
      if (this.closed || params.name !== '__pavilionBinding' || !params.payload) return;
      let request: { id: number; name: string; args: unknown[] };
      try { request = JSON.parse(params.payload, (_key, value) => value && typeof value === 'object' && typeof value.__pavilionBytes === 'string' ? new Uint8Array(Buffer.from(value.__pavilionBytes, 'base64')) : value); } catch { return; }
      const handler = this.handlers.get(request.name);
      void Promise.resolve().then(() => { if (!handler) throw new Error('Unknown scene binding'); return handler(undefined, ...request.args); }).then(
        value => this.closed ? undefined : this.eval(`globalThis.__pavilionResolve(${request.id}, true, ${literal(value)})`),
        error => this.closed ? undefined : this.eval(`globalThis.__pavilionResolve(${request.id}, false, ${literal(String(error))})`),
      ).catch(() => {});
    });
    const names = [...this.handlers.keys()];
    const source = `(() => { let next=0; const pending=new Map(); globalThis.__pavilionResolve=(id,ok,value)=>{const p=pending.get(id); if(!p)return; pending.delete(id); ok?p.resolve(value):p.reject(new Error(value));}; for(const name of ${literal(names)}) globalThis[name]=(...args)=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});globalThis.__pavilionBinding(JSON.stringify({id,name,args},(_k,v)=>{if(!(v instanceof Uint8Array))return v; let binary=''; for(let offset=0;offset<v.length;offset+=0x8000) binary+=String.fromCharCode(...v.subarray(offset,offset+0x8000)); return {__pavilionBytes:btoa(binary)};}));}); ${this.init.join(';')} })();`;
    await this.c.send!('Page.addScriptToEvaluateOnNewDocument', { source });
    await this.c.navigate(url);
  }
  async eval(expression: string): Promise<any> { return this.c.evaluate(expression); }
  async evaluate(fn: (arg: any) => unknown, arg?: unknown) { return this.eval(`(${fn.toString()})(${literal(arg)})`); }
  async waitForFunction(fn: (arg: any) => unknown, arg?: unknown, opts?: { timeout?: number }) {
    const end = Date.now() + (opts?.timeout ?? timeoutMs);
    while (Date.now() < end) { try { if (await this.evaluate(fn, arg)) return; } catch { /* page may be loading */ } await delay(100); }
    throw new Error('Scene condition timed out');
  }
  async waitForTimeout(ms: number) { await delay(ms); }
  locator(selector: string) { return new PavilionLocator(this, `Array.from(document.querySelectorAll(${literal(selector)}))`); }
  getByText(text: string) { return new PavilionLocator(this, `Array.from(document.querySelectorAll('button')).filter(e=>e.textContent.trim()===${literal(text)})`); }
  async close() { this.closed = true; this.unsubscribe?.(); await this.c.close(); }
  async send(method: string, params: Record<string, unknown>) { return this.c.send!(method, params) as Promise<any>; }
}

class PavilionLocator {
  constructor(private readonly page: PavilionScenePage, private readonly expression: string) {}
  nth(index: number) { return new PavilionLocator(this.page, `[(${this.expression})[${index}]].filter(Boolean)`); }
  first() { return this.nth(0); }
  filter(options: { hasText: string }) { return new PavilionLocator(this.page, `(${this.expression}).filter(e=>e.textContent.includes(${literal(options.hasText)}))`); }
  locator(selector: string) { return new PavilionLocator(this.page, `(${this.expression}).flatMap(e=>Array.from(e.querySelectorAll(${literal(selector)})))`); }
  private async element() { await this.waitFor(); return `(${this.expression})[0]`; }
  async waitFor() { const end = Date.now() + timeoutMs; while (Date.now() < end) { try { if (await this.page.eval(`!!(${this.expression})[0]`)) return; } catch {} await delay(100); } throw new Error(`Scene element unavailable: ${this.expression}`); }
  async count() { return this.page.eval(`(${this.expression}).length`); }
  async isEnabled() { const e = await this.element(); return this.page.eval(`!${e}.disabled`); }
  async click() { const e = await this.element(); await this.page.eval(`${e}.click()`); }
  async fill(value: string) { const e = await this.element(); await this.page.eval(`(() => {const e=${e}; e.value=${literal(value)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));})()`); }
  async selectOption(option: { index: number }) { const e = await this.element(); await this.page.eval(`(() => {const e=${e}; e.selectedIndex=${option.index}; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); }
  async inputValue() { const e = await this.element(); return this.page.eval(`${e}.value`); }
  async setInputFiles(files: string | string[]) {
    const e = await this.element();
    await this.page.send('DOM.enable', {});
    await this.page.send('DOM.getDocument', {});
    const result = await this.page.send('Runtime.evaluate', { expression: e, returnByValue: false });
    const node = await this.page.send('DOM.requestNode', { objectId: result.result.objectId });
    await this.page.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: Array.isArray(files) ? files : [files] });
  }
  async screenshot() {
    const e = await this.element();
    const rect = await this.page.eval(`(() => {const r=${e}.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()`);
    const shot = await this.page.send('Page.captureScreenshot', { format: 'png', clip: rect });
    return Buffer.from(shot.data, 'base64');
  }
}
