import { act, create } from 'react-test-renderer';
import { describe, expect, it } from 'bun:test';
import { PhoneLook } from '@/lib/phone-look';
import { TogetherCard } from './TogetherCard';

const members = ['아주긴한국어이름하나', '아주긴한국어이름둘', '아주긴한국어이름셋'].map(name => ({ name, role: '검토자', words: '의견', status: 'working' as const }));

describe('phone together card', () => {
  it('shows a compact running summary and opens the members', () => {
    let view: ReturnType<typeof create>;
    act(() => { view = create(<PhoneLook value><TogetherCard card={{ answer: '답', open: '남은 점', members, running: true }} /></PhoneLook>); });
    expect(view!.root.findAllByProps({ 'data-together-answer': true })).toHaveLength(0);
    act(() => view!.root.findByProps({ 'data-together-progress': true }).props.onClick());
    expect(view!.root.findAll(node => node.props['data-together-member'] !== undefined)).toHaveLength(3);
    act(() => view!.unmount());
  });
  it('shows answer and open points when finished', () => {
    let view: ReturnType<typeof create>;
    act(() => { view = create(<PhoneLook value><TogetherCard card={{ answer: '답', open: '남은 점', members, running: false }} /></PhoneLook>); });
    expect(view!.root.findByProps({ 'data-together-answer': true })).toBeTruthy();
    expect(view!.root.findByProps({ 'data-together-open': true })).toBeTruthy();
    act(() => view!.unmount());
  });
});
