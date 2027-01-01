import { afterEach, describe, expect, it } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { HandOutButton } from './HandOutButton';

const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
afterEach(() => { if (original) Object.defineProperty(globalThis, 'navigator', original); else Reflect.deleteProperty(globalThis, 'navigator'); });
const text = '# Title\n\n- Read [guide](https://example.com)';

describe('send text to another app', () => {
  it('calls the phone sheet on the press with plain text', async () => {
    const sent: unknown[] = [];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', share: (value: unknown) => { sent.push(value); return Promise.resolve(); } } });
    let view: ReturnType<typeof create>;
    await act(() => { view = create(<HandOutButton text={text} />); });
    await act(async () => { view!.root.findByType('button').props.onClick(); expect(sent).toEqual([{ text: 'Title\n\n- Read guide (https://example.com)' }]); });
  });
  it('copies on a computer and says so', async () => {
    const copied: string[] = [];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', clipboard: { writeText: async (value: string) => { copied.push(value); } } } });
    let view: ReturnType<typeof create>;
    await act(() => { view = create(<HandOutButton text={text} />); });
    await act(async () => { view!.root.findByType('button').props.onClick(); });
    expect(copied).toEqual(['Title\n\n- Read guide (https://example.com)']);
    expect(view!.root.findByProps({ role: 'status' }).children).toEqual(['Text copied. Paste it into another app.']);
  });
  it('does not copy or show an error when the sheet is closed', async () => {
    const copied: string[] = [];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', share: async () => { throw new DOMException('Cancelled', 'AbortError'); }, clipboard: { writeText: async (value: string) => { copied.push(value); } } } });
    let view: ReturnType<typeof create>;
    await act(() => { view = create(<HandOutButton text={text} />); });
    await act(async () => { view!.root.findByType('button').props.onClick(); });
    expect(copied).toEqual([]);
    expect(view!.root.findAllByProps({ role: 'status' })).toHaveLength(0);
  });
});
