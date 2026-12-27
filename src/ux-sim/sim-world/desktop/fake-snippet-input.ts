// Fake renderer device: Electron evaluates the real isolated-world script here.
import { createContext, runInContext } from 'node:vm';

export class FakeInput {
  type = 'text'; autocomplete = ''; disabled = false; readOnly = false; maxLength = -1;
  selectionStart = 0; selectionEnd = 0; events: string[] = [];
  private text = '';
  get value() { return this.text; }
  set value(value: string) { this.text = value; }
  setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
  dispatchEvent(event: { type: string }) { this.events.push(event.type); return true; }
}
export class FakeTextarea extends FakeInput {
  get value() { return super.value; }
  set value(value: string) { super.value = value; }
}
export class FakeSnippetRenderer {
  private listeners = new Set<(event: any) => void>();
  private context = createContext({
    document: {
      addEventListener: (_type: string, listener: (event: any) => void) => this.listeners.add(listener),
      removeEventListener: (_type: string, listener: (event: any) => void) => this.listeners.delete(listener),
    },
    HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeTextarea,
    InputEvent: class { constructor(public type: string) {} },
  });
  executeJavaScriptInIsolatedWorld = async (_world: number, scripts: Array<{ code: string }>) => {
    for (const { code } of scripts) runInContext(code, this.context);
  };
  space(field: FakeInput, trusted = true, composing = false): boolean {
    let prevented = false;
    const event = { target: field, key: ' ', isTrusted: trusted, isComposing: composing, ctrlKey: false, altKey: false, metaKey: false, preventDefault: () => { prevented = true; } };
    for (const listener of this.listeners) listener(event);
    return prevented;
  }
}
