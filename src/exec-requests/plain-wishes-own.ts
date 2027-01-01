// What Elanous itself does for a plain sentence of a guest (graphs/home).
import { GUEST_BOOK_GRAPH, guestBookWish } from './guest-book.js';
import { drawingWish, GUEST_DRAWING_GRAPH } from './guest-drawing.js';
import { TOAST_GRAPH, toastWish } from './guest-toast.js';
import { TRANSLATION_GRAPH, translationWish } from './guest-translation.js';
import type { GraphWish } from './plain-wishes.js';

export const guestBook: GraphWish = { rank: 10, wish: guestBookWish, graphId: GUEST_BOOK_GRAPH, seat: 'CMO', title: '방명록 한 줄 남기기' };
export const toast: GraphWish = { rank: 20, wish: toastWish, graphId: TOAST_GRAPH, seat: 'CMO', title: '함께 쓰는 건배사' };
export const translation: GraphWish = { rank: 30, wish: translationWish, graphId: TRANSLATION_GRAPH, seat: 'CMO', title: '한 문장 통역' };
export const drawing: GraphWish = { rank: 40, wish: drawingWish, graphId: GUEST_DRAWING_GRAPH, seat: 'CXO', title: '그림 그리기' };
