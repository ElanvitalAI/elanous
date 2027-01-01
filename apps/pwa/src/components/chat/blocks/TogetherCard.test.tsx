import { act, create } from 'react-test-renderer';
import { describe, expect, it } from 'bun:test';
import { TogetherCard } from './TogetherCard';
import { PhoneDebateLook, PhoneLook } from '@/lib/phone-look';

const card = { answer: 'One answer', open: 'One open question', running: true, members: [
  { name: 'Mina', role: 'researcher', words: 'Mina words', status: 'done' as const },
  { name: 'Joon', role: 'reviewer', words: 'Joon words', status: 'waiting' as const },
] };

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(text).join('');
  if (value && typeof value === 'object' && 'children' in value) return text((value as { children?: unknown }).children);
  return '';
}

describe('TogetherCard', () => {
  it('shows stopped words and sends the summary only when pressed', () => {
    let called = 0;
    let renderer: ReturnType<typeof create>;
    act(() => { renderer = create(<TogetherCard card={{ ...card, running: false, stopped: true }} onSummary={() => { called++; }} />); });
    expect(text(renderer!.root)).toContain('멈춤 · 여기까지');
    expect(renderer!.root.findAllByProps({ 'data-together-words': true })).toHaveLength(2);
    expect(called).toBe(0);
    act(() => { renderer!.root.findByProps({ 'data-together-summary': true }).props.onClick(); });
    expect(called).toBe(1);
  });

  it('does not invent a participant count when progress has none', () => {
    let renderer: ReturnType<typeof create>;
    act(() => { renderer = create(<PhoneLook value><TogetherCard card={{ ...card, running: true, members: [] }} /></PhoneLook>); });
    expect(text(renderer!.root.findByProps({ 'data-together-progress': true }))).toBe('Debate in progress');
  });

  it('uses the phone card in a compact unfolded chat without changing the phone look for other blocks', () => {
    let renderer: ReturnType<typeof create>;
    act(() => { renderer = create(<PhoneDebateLook value><TogetherCard card={card} /></PhoneDebateLook>); });
    expect(renderer!.root.findAllByProps({ 'data-together-phone': true })).toHaveLength(1);
  });

  it('shows phone progress, then a finished card with a stacked member sheet', () => {
    let renderer: ReturnType<typeof create>;
    const draw = (running: boolean) => <PhoneLook value><TogetherCard card={{ ...card, running }} /></PhoneLook>;
    act(() => { renderer = create(draw(true)); });
    expect(text(renderer!.root.findByProps({ 'data-together-progress': true }))).toBe('2 members talking · 0 working');
    expect(renderer!.root.findAllByProps({ 'data-together-answer': true })).toHaveLength(0);
    act(() => { renderer!.update(draw(false)); });
    expect(text(renderer!.root.findByProps({ 'data-together-answer': true }))).toContain('One answer');
    expect(text(renderer!.root.findByProps({ 'data-together-open': true }))).toContain('One open question');
    act(() => { renderer!.root.findByType('button').props.onClick(); });
    expect(renderer!.root.findByProps({ role: 'dialog' })).toBeDefined();
    expect(renderer!.root.findAllByProps({ 'data-together-words': true }).map(text)).toEqual(['Mina words', 'Joon words']);
  });
  it('shows one answer, open questions, folded members, and expands words in place', () => {
    let renderer: ReturnType<typeof create>;
    act(() => { renderer = create(<TogetherCard card={card} />); });
    expect(text(renderer!.root.findByProps({ 'data-together-answer': true }))).toContain('One answer');
    expect(text(renderer!.root.findByProps({ 'data-together-open': true }))).toContain('One open question');
    expect(renderer!.root.findAllByProps({ 'data-together-words': true })).toHaveLength(0);
    const buttons = renderer!.root.findAllByType('button');
    act(() => { buttons[0]!.props.onClick(); });
    expect(text(renderer!.root.findAllByProps({ 'data-together-words': true })[0])).toContain('Mina words');
  });
});
