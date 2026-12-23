'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FirebaseClientError, createFirebaseRestClient, type FirebaseRestClient } from '@/lib/auth/firebase-client';
import { loadFirebaseConfig } from '@/lib/auth/client-config';

type Phase = 'reading' | 'verifying' | 'verified' | 'reset-form' | 'resetting' | 'reset-done' | 'invalid' | 'expired' | 'error';

/**
 * Landing page of the links in Firebase's emails (email verification and password reset).
 *
 * The one-time code is read from the address once, then the address is rewritten at once, so the
 * code does not stay in the browser history or reach another page through a Referer. It is held in
 * memory only. The link's `continueUrl` and every other parameter are ignored: this page never
 * navigates anywhere the link names, so it cannot be used as an open redirect.
 */
export function ActionHandler() {
  const [phase, setPhase] = useState<Phase>('reading');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [message, setMessage] = useState('');
  const code = useRef<string | null>(null);
  const client = useRef<FirebaseRestClient | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const oobCode = params.get('oobCode');
    window.history.replaceState(null, '', window.location.pathname);
    if (!oobCode || oobCode.length > 512 || (mode !== 'verifyEmail' && mode !== 'resetPassword')) {
      setPhase('invalid');
      return;
    }
    void (async () => {
      const config = await loadFirebaseConfig();
      if (!config) return setPhase('error');
      client.current = createFirebaseRestClient({ apiKey: config.apiKey, ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}) });
      if (mode === 'resetPassword') {
        code.current = oobCode;
        return setPhase('reset-form');
      }
      setPhase('verifying');
      try {
        await client.current.confirmEmail(oobCode);
        setPhase('verified');
      } catch (error) {
        setPhase(error instanceof FirebaseClientError && error.code === 'expired_code' ? 'expired' : error instanceof FirebaseClientError && error.code === 'invalid_code' ? 'invalid' : 'error');
      }
    })();
  }, []);

  async function submitReset() {
    if (!client.current || !code.current) return;
    if (password.length < 8) return setMessage('パスワードは8文字以上にしてください。');
    if (password !== confirm) return setMessage('確認用のパスワードが一致しません。');
    setMessage('');
    setPhase('resetting');
    try {
      await client.current.confirmPasswordReset(code.current, password);
      code.current = null;
      setPassword('');
      setConfirm('');
      setPhase('reset-done');
    } catch (error) {
      setPassword('');
      setConfirm('');
      code.current = null;
      if (error instanceof FirebaseClientError && error.code === 'weak_password') {
        setMessage('パスワードが短すぎます。より長いものにしてください。');
        setPhase('reset-form');
        return;
      }
      setPhase(error instanceof FirebaseClientError && error.code === 'expired_code' ? 'expired' : error instanceof FirebaseClientError && error.code === 'invalid_code' ? 'invalid' : 'error');
    }
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-4">
      <h1 className="text-lg font-bold text-heisei-secondary">アカウントの手続き</h1>
      <Card className="flex flex-col gap-3" data-testid="action-card" data-phase={phase}>
        {(phase === 'reading' || phase === 'verifying' || phase === 'resetting') && <p className="text-sm text-gray-500">処理しています…</p>}
        {phase === 'verified' && (
          <p role="status" className="text-sm text-heisei-secondary">メールアドレスを確認しました。ログインし直すと反映されます。</p>
        )}
        {phase === 'reset-form' && (
          <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void submitReset(); }}>
            <label className="flex flex-col gap-1 text-xs font-medium text-heisei-secondary">
              新しいパスワード
              <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} autoComplete="new-password" className="h-11 rounded-card border border-[#E5E7EB] px-3 text-base" />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-heisei-secondary">
              新しいパスワード（確認）
              <input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required minLength={8} autoComplete="new-password" className="h-11 rounded-card border border-[#E5E7EB] px-3 text-base" />
            </label>
            <Button type="submit">パスワードを再設定する</Button>
          </form>
        )}
        {phase === 'reset-done' && <p role="status" className="text-sm text-heisei-secondary">パスワードを再設定しました。新しいパスワードでログインしてください。</p>}
        {phase === 'invalid' && <p role="alert" className="text-sm text-[#E63946]">このリンクは無効か、すでに使用されています。メールの再送をお試しください。</p>}
        {phase === 'expired' && <p role="alert" className="text-sm text-[#E63946]">リンクの有効期限が切れました。もう一度お手続きください。</p>}
        {phase === 'error' && <p role="alert" className="text-sm text-[#E63946]">処理できませんでした。時間をおいてお試しください。</p>}
        {message && <p role="alert" className="text-sm text-[#E63946]">{message}</p>}
      </Card>
      <p className="text-center text-sm">
        <Link href="/login" className="font-bold text-heisei-primary underline">ログインへ戻る</Link>
      </p>
    </div>
  );
}
