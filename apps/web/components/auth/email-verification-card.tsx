'use client';

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FirebaseClientError, createFirebaseRestClient, exchangeForSession } from '@/lib/auth/firebase-client';
import { loadFirebaseConfig, postJson, type FirebaseConfig } from '@/lib/auth/client-config';

const RESEND_WAIT_SECONDS = 60;

/**
 * Shown while the mailbox is not verified. Verifying happens in the email's link (the action page);
 * this card resends the email and, once the link was used, signs in again so that HEISEI learns
 * the new state from a fresh token. HEISEI never trusts a "verified" flag sent by the browser.
 */
export function EmailVerificationCard() {
  const [config, setConfig] = useState<FirebaseConfig | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [wait, setWait] = useState(0);

  useEffect(() => {
    void loadFirebaseConfig().then(setConfig);
  }, []);
  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setWait((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function resend() {
    setBusy(true);
    setMessage('');
    const result = await postJson('/api/auth/email/resend');
    if (result.ok) {
      setMessage('確認メールを送りました。メール内のリンクを開いてください。');
      setWait(RESEND_WAIT_SECONDS);
    } else if (result.status === 429) {
      setMessage('送信回数が多すぎます。しばらくしてからお試しください。');
    } else if (result.status === 401) {
      window.location.assign('/login?reason=expired');
    } else {
      setMessage('送信できませんでした。時間をおいてお試しください。');
    }
    setBusy(false);
  }

  async function refresh() {
    if (!config) return;
    setBusy(true);
    setMessage('');
    try {
      const client = createFirebaseRestClient({ apiKey: config.apiKey, ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}) });
      const result = await exchangeForSession(await client.refreshVerificationState(email, password), 'login');
      setPassword('');
      if (result.error) setMessage('状態を更新できませんでした。時間をおいてお試しください。');
      else window.location.reload();
    } catch (error) {
      setMessage(error instanceof FirebaseClientError && error.code === 'invalid_credentials' ? 'メールアドレスまたはパスワードが正しくありません。' : '状態を更新できませんでした。時間をおいてお試しください。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3" data-testid="email-verification-card">
      <p className="text-sm font-bold text-heisei-secondary">メールアドレスの確認</p>
      <p className="text-xs text-gray-500">届いたメールのリンクを開いて確認を完了してください。完了後、下の「確認状況を更新」でパスワードを入力すると反映されます。</p>
      <Button size="sm" variant="outline" disabled={busy || wait > 0} onClick={() => void resend()}>
        {wait > 0 ? `再送できるまで ${wait} 秒` : '確認メールを再送する'}
      </Button>
      {config && (
        <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void refresh(); }}>
          <label className="flex flex-col gap-1 text-xs font-medium text-heisei-secondary">
            メールアドレス
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required autoComplete="email" className="h-11 rounded-card border border-[#E5E7EB] px-3 text-base" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-heisei-secondary">
            パスワード
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required autoComplete="current-password" className="h-11 rounded-card border border-[#E5E7EB] px-3 text-base" />
          </label>
          <Button type="submit" size="sm" disabled={busy}>確認状況を更新</Button>
        </form>
      )}
      {message && <p role="status" className="text-sm text-heisei-secondary">{message}</p>}
    </Card>
  );
}
