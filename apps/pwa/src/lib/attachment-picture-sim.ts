import { createElement, act } from 'react';
import { create } from 'react-test-renderer';
import { ImageGallery } from '../components/chat/blocks/ImageGallery';
import type { ChatBlock } from './chat-message-types';

/** Exercise the shipped gallery after the synthetic device removes the file. */
export async function observeDeletedPicture(block: Extract<ChatBlock, { kind: 'image' }>, remove: () => void): Promise<{ src: string; error: string }> {
  let tree: ReturnType<typeof create>;
  await act(async () => { tree = create(createElement(ImageGallery, { images: [block] })); });
  try {
    const src = tree!.root.findByType('img').props.src as string;
    remove();
    // Let the attachment probe and its JSON response settle before reading the rendered error.
    await act(async () => { tree!.root.findByType('img').props.onError(); await new Promise(resolve => setTimeout(resolve, 0)); });
    return { src, error: tree!.root.findAllByProps({ role: 'status' })[0]?.children.join('') ?? '' };
  } finally { await act(async () => tree!.unmount()); }
}
