'use client';

// DESIGN-RAIL-HOME — rail 🎨 Design → the Design home (ED1 · Figma xq2JyLt9 24:2). Its documents come first: Board and Check are no tabs (the CEO 12-28).
import { useRouter } from 'next/navigation';
import { DesignHome } from '@/components/design/DesignHome';

export default function DesignPage() {
  const router = useRouter();
  return (
    <DesignHome onOpen={(href) => router.push(href as never)} />
  );
}
