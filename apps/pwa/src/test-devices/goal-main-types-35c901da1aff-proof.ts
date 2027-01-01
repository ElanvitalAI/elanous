// Exercise the document viewer through its real client with a refused save from a fake daemon.
import React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import TextDoc from '../components/design/docs/TextDoc';
import type { DocsClient } from '../lib/design/design-docs-client';

function words(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(words).join('');
}

export async function observeRefusedSave() {
    const requests: string[] = [];
    const client: DocsClient = { fetchResponse: async (_address, init) => {
      requests.push(init?.method ?? 'GET');
      return init?.method === 'PUT'
        ? Response.json({ ok: false, reason: 'invalid-state-metadata' }, { status: 400 })
        : Response.json({ ok: true, path: 'test.md', kind: 'markdown', text: 'Original', version: 'v1' });
    } };
    const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = flags.IS_REACT_ACT_ENVIRONMENT;
    flags.IS_REACT_ACT_ENVIRONMENT = true;
    let root!: ReturnType<typeof create>;
    let dirty = false;
    try {
      await act(async () => { root = create(React.createElement(TextDoc, { client, path: 'test.md', onDirty: (value: boolean) => { dirty = value; }, onOpen: () => {} })); });
      await act(async () => { root.root.findByType('textarea').props.onChange({ target: { value: 'Edited' } }); });
      await act(async () => { root.root.findByProps({ 'data-el': 'design.docs.text' }).props.onKeyDown({ metaKey: false, ctrlKey: true, key: 's', preventDefault: () => {} }); });
      const alert = root.root.findByProps({ role: 'alert' });
      const message = words(alert);
      const text = root.root.findByType('textarea').props.value;
      return { requests, message, text, dirty };
    } finally {
      if (root) await act(async () => root.unmount());
      if (before === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT; else flags.IS_REACT_ACT_ENVIRONMENT = before;
    }
}
