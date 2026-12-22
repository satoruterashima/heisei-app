'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { postJson } from '@/lib/auth/client-config';

const MESSAGES: Record<string, string> = {
  email_not_verified: '先にメールアドレスの確認を完了してください。',
  account_not_active: 'このアカウントは現在利用できません。',
  rate_limited: '操作が多すぎます。しばらくしてからお試しください。',
};

/** The 18+ self-declaration. It is not an age verification and no identity document is asked for. */
export function AgeDeclarationCard() {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function declare() {
    setBusy(true);
    setMessage('');
    const result = await postJson('/api/auth/age-declaration');
    if (result.ok) window.location.reload();
    else if (result.status === 401) window.location.assign('/login?reason=expired');
    else setMessage(MESSAGES[result.error?.code ?? ''] ?? '送信できませんでした。時間をおいてお試しください。');
    setBusy(false);
  }

  return (
    <Card className="flex flex-col gap-3" data-testid="age-declaration-card">
      <p className="text-sm font-bold text-heisei-secondary">18歳以上の自己申告</p>
      <p className="text-xs text-gray-500">申告のみで、年齢や本人の確認は行いません。確認が必要な機能は、別の手続きが必要になります。</p>
      <label className="flex items-center gap-2 text-sm text-heisei-secondary">
        <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} className="h-5 w-5" />
        私は18歳以上です
      </label>
      <Button size="sm" disabled={!checked || busy} onClick={() => void declare()}>申告する</Button>
      {message && <p role="alert" className="text-sm text-[#E63946]">{message}</p>}
    </Card>
  );
}
