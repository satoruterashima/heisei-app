import type { Metadata } from 'next';

import { AuthPanel } from '@/components/auth/auth-panel';

export const metadata: Metadata = { title: '新規登録' };

export default function SignupPage() {
  return <AuthPanel mode="register" />;
}
