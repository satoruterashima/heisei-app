import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { AccountActions } from '@/components/auth/account-actions';
import { AgeDeclarationCard } from '@/components/auth/age-declaration-card';
import { EmailVerificationCard } from '@/components/auth/email-verification-card';
import { PhoneCard } from '@/components/auth/phone-card';
import { Card } from '@/components/ui/card';
import { getSessionService } from '@/lib/auth/runtime';
import type { Authenticated } from '@/lib/auth/session-service';
import { sessionCookieName } from '@/lib/session-cookie';

export const metadata: Metadata = { title: 'アカウント' };
// Depends on the session cookie: never prerendered or cached.
export const dynamic = 'force-dynamic';

export default async function AccountPage() {
  const sessionId = (await cookies()).get(sessionCookieName())?.value;
  let session: Authenticated | null;
  let held: { authLevel: number; evidence: string[] } | null = null;
  try {
    const service = await getSessionService();
    session = (await service?.authenticate(sessionId, { touch: false })) ?? null;
    // What the database holds. If it cannot be read the page falls back to the sign-in snapshot.
    held = session ? await service!.verificationStatus(sessionId).catch(() => null) : null;
  } catch {
    // Fail closed: nothing about the account is shown when it cannot be checked.
    return <p role="alert" className="text-sm text-heisei-secondary">ログイン状態を確認できませんでした。時間をおいて再読み込みしてください。</p>;
  }
  if (!session) redirect(sessionId ? '/login?reason=expired' : '/login');

  const evidence = new Set(held?.evidence ?? [...(session.emailVerified ? ['email_verified'] : []), ...(session.phoneVerified ? ['phone_verified'] : [])]);
  // Inline so that the bundler removes the test branch from production output.
  const mockPhone = process.env.NODE_ENV !== 'production' && process.env.HEISEI_TEST_AUTH === '1';

  return (
    <div className="mx-auto flex max-w-md flex-col gap-4">
      <h1 className="text-lg font-bold text-heisei-secondary">アカウント</h1>

      <Card className="flex flex-col gap-2">
        <p className="text-sm font-bold text-heisei-secondary">確認の状況</p>
        <dl className="flex flex-col gap-1 text-sm text-heisei-secondary">
          <Status label="メールアドレス" done={evidence.has('email_verified')} />
          <Status label="電話番号（SMS）" done={evidence.has('phone_verified')} />
          <Status label="18歳以上の自己申告" done={evidence.has('age_self_declared')} />
        </dl>
        <p className="text-xs text-gray-500">年齢確認と本人確認は、自己申告とは別の手続きです。受付を開始していません。</p>
      </Card>

      {!evidence.has('email_verified') && <EmailVerificationCard />}
      {evidence.has('email_verified') && !evidence.has('age_self_declared') && <AgeDeclarationCard />}
      {evidence.has('email_verified') && !evidence.has('phone_verified') && <PhoneCard mock={mockPhone} />}

      <AccountActions />
    </div>
  );
}

function Status({ label, done }: { label: string; done: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <dt>{label}</dt>
      <dd className="font-bold">{done ? '確認済み' : '未確認'}</dd>
    </div>
  );
}
