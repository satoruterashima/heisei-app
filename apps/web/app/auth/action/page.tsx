import type { Metadata } from 'next';

import { ActionHandler } from '@/components/auth/action-handler';

// The address carries a one-time code: never index it, and never send it onward as a Referer.
export const metadata: Metadata = { title: 'アカウントの手続き', robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default function ActionPage() {
  return <ActionHandler />;
}
