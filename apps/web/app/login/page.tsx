import type { Metadata } from 'next';

import { AuthPanel } from '@/components/auth/auth-panel';

export const metadata: Metadata = { title: 'ログイン' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  return <AuthPanel mode="login" expired={(await searchParams).reason === 'expired'} />;
}
