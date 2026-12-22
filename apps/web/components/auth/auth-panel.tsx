'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

type Mode = 'login' | 'register';
type State = { available: boolean; testMode: boolean; authenticated: boolean };

const MESSAGES: Record<string, string> = {
  not_registered: 'このアカウントは未登録です。新規登録をしてください。',
  account_not_active: 'このアカウントは現在利用できません。',
  reauthentication_required: 'もう一度本人確認の操作からやり直してください。',
};

async function send(url: string, body?: unknown): Promise<{ data?: Record<string, string>; error?: { code: string } }> {
  const response = await fetch(url, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  return response.json();
}

export function AuthPanel({ mode, expired = false }: { mode: Mode; expired?: boolean }) {
  const [state, setState] = useState<State | 'loading' | 'error'>('loading');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const title = mode === 'login' ? 'ログイン' : '新規登録';

  useEffect(() => {
    fetch('/api/auth/session', { cache: 'no-store' })
      .then(async (response) => (response.ok ? setState((await response.json()).data) : setState('error')))
      .catch(() => setState('error'));
  }, []);

  // Test accounts exist only in development builds; production removes this block.
  async function signInWithTestAccount() {
    if (process.env.NODE_ENV === 'production') return;
    setBusy(true);
    setMessage('');
    try {
      const challenge = (await send('/api/auth/challenge')).data?.challenge;
      const result = await send(`/api/auth/${mode}`, { challenge, credential: `test-user:${name}:${crypto.randomUUID()}` });
      if (result.error) setMessage(MESSAGES[result.error.code] ?? '処理できませんでした。時間をおいてお試しください。');
      else window.location.assign('/account');
    } catch {
      setMessage('通信に失敗しました。時間をおいてお試しください。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-4">
      <h1 className="text-lg font-bold text-heisei-secondary">{title}</h1>

      {expired && (
        <p role="alert" className="rounded-card bg-heisei-surface-warm p-3 text-sm text-heisei-secondary">
          ログインの有効期限が切れました。もう一度ログインしてください。
        </p>
      )}

      <Card className="flex flex-col gap-3">
        {state === 'loading' && <p className="text-sm text-gray-500">確認しています…</p>}
        {state === 'error' && <p role="alert" className="text-sm text-heisei-secondary">状態を確認できませんでした。時間をおいて再読み込みしてください。</p>}

        {typeof state === 'object' && state.authenticated && (
          <p className="text-sm text-heisei-secondary">
            ログインしています。<Link href="/account" className="font-bold text-heisei-primary underline">アカウントを開く</Link>
          </p>
        )}

        {typeof state === 'object' && !state.authenticated && !state.testMode && (
          <>
            <p className="text-sm text-heisei-secondary">{title}は現在ご利用いただけません。認証サービスの準備中です。</p>
            <Button disabled>{title}する</Button>
          </>
        )}

        {process.env.NODE_ENV !== 'production' && typeof state === 'object' && !state.authenticated && state.testMode && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void signInWithTestAccount();
            }}
          >
            <p className="text-xs font-bold text-heisei-accent">開発用テストアカウント（実際の認証は行いません）</p>
            <label className="flex flex-col gap-1 text-xs font-medium text-heisei-secondary">
              テスト用の名前（半角英数字とハイフン）
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                pattern="[a-z0-9\-]{1,32}"
                required
                autoComplete="off"
                className="h-11 rounded-card border border-[#E5E7EB] px-3 text-base"
              />
            </label>
            <Button type="submit" disabled={busy}>{busy ? '処理中…' : `${title}する`}</Button>
          </form>
        )}

        {message && <p role="alert" className="text-sm text-[#E63946]">{message}</p>}
      </Card>

      <p className="text-center text-sm">
        <Link href={mode === 'login' ? '/signup' : '/login'} className="font-bold text-heisei-primary underline">
          {mode === 'login' ? '新規登録はこちら' : 'ログインはこちら'}
        </Link>
      </p>
    </div>
  );
}
