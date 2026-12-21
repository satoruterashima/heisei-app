import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { AccountActions } from '@/components/auth/account-actions';
import { Button } from '@/components/ui/button';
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
  try {
    session = (await (await getSessionService())?.authenticate(sessionId, { touch: false })) ?? null;
  } catch {
    // Fail closed: nothing about the account is shown when it cannot be checked.
    return <p role="alert" className="text-sm text-heisei-secondary">ログイン状態を確認できませんでした。時間をおいて再読み込みしてください。</p>;
  }
  if (!session) redirect(sessionId ? '/login?reason=expired' : '/login');

  return (
    <div className="mx-auto flex max-w-md flex-col gap-4">
      <h1 className="text-lg font-bold text-heisei-secondary">アカウント</h1>

      <Card className="flex flex-col gap-2">
        <p className="text-sm font-bold text-heisei-secondary">確認の状況</p>
        <dl className="flex flex-col gap-1 text-sm text-heisei-secondary">
          <Status label="メールアドレス" done={session.emailVerified} />
          <Status label="電話番号（SMS）" done={session.phoneVerified} />
        </dl>
        <p className="text-xs text-gray-500">18歳以上の自己申告、年齢確認、本人確認は、それぞれ別の手続きです。いずれも受付を開始していません。</p>
      </Card>

      {!session.phoneVerified && (
        <Card className="flex flex-col gap-2">
          <p className="text-sm font-bold text-heisei-secondary">電話番号の確認</p>
          <p className="text-xs text-gray-500">認証サービスの準備中のため、現在ご利用いただけません。</p>
          <Button size="sm" disabled>電話番号を確認する</Button>
        </Card>
      )}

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
