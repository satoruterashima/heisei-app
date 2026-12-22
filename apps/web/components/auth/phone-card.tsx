'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { postJson } from '@/lib/auth/client-config';

const MESSAGES: Record<string, string> = {
  sms_invalid_phone: '日本国内の携帯電話番号を入力してください。',
  sms_bot_check_failed: '確認に失敗しました。時間をおいてお試しください。',
  sms_phone_unavailable: 'この電話番号は利用できません。',
  sms_no_pending_code: '確認コードを先に送信してください。',
  sms_expired: '確認コードの有効期限が切れました。もう一度送信してください。',
  sms_wrong_code: '確認コードが正しくありません。',
  sms_too_many_attempts: '入力の回数が上限に達しました。もう一度送信してください。',
  sms_unavailable: '現在ご利用いただけません。時間をおいてお試しください。',
  provider_unavailable: '現在ご利用いただけません。',
  unavailable: '現在ご利用いただけません。時間をおいてお試しください。',
};

/**
 * Phone verification. Until an SMS provider is approved only the local test mock exists: it sends
 * nothing and the card says so. `mock=false` shows that the feature is not open yet.
 */
export function PhoneCard({ mock }: { mock: boolean }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  if (!mock) {
    return (
      <Card className="flex flex-col gap-2">
        <p className="text-sm font-bold text-heisei-secondary">電話番号の確認</p>
        <p className="text-xs text-gray-500">認証サービスの準備中のため、現在ご利用いただけません。</p>
        <Button size="sm" disabled>電話番号を確認する</Button>
      </Card>
    );
  }

  async function send() {
    setBusy(true);
    setMessage('');
    const result = await postJson('/api/auth/phone/send', { phone, botToken: 'human' });
    if (result.ok) {
      setStep('code');
      setMessage('確認コードを送信しました（開発用の模擬送信です）。');
    } else if (result.status === 429) {
      setMessage('送信回数が多すぎます。しばらくしてからお試しください。');
    } else {
      setMessage(MESSAGES[result.error?.code ?? ''] ?? '送信できませんでした。');
    }
    setBusy(false);
  }

  async function verify() {
    setBusy(true);
    setMessage('');
    const result = await postJson('/api/auth/phone/verify', { phone, code });
    if (result.ok) window.location.reload();
    else setMessage(MESSAGES[result.error?.code ?? ''] ?? '確認できませんでした。');
    setBusy(false);
  }

  return (
    <Card className="flex flex-col gap-3" data-testid="phone-card">
      <p className="text-sm font-bold text-heisei-secondary">電話番号の確認</p>
      <p className="text-xs text-heisei-accent">開発用の模擬送信です。実際のSMSは送信されません。</p>
      <label className="flex flex-col gap-1 text-xs font-medium text-heisei-secondary">
        携帯電話番号
        <input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} autoComplete="tel" inputMode="tel" className="h-11 rounded-card border border-[#E5E7EB] px-3 text-base" />
      </label>
      <Button size="sm" variant={step === 'phone' ? 'primary' : 'outline'} disabled={busy || !phone} onClick={() => void send()}>
        {step === 'phone' ? '確認コードを送る' : '確認コードを再送する'}
      </Button>
      {step === 'code' && (
        <>
          <label className="flex flex-col gap-1 text-xs font-medium text-heisei-secondary">
            確認コード（6桁）
            <input value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="h-11 rounded-card border border-[#E5E7EB] px-3 text-base" />
          </label>
          <Button size="sm" disabled={busy || code.length !== 6} onClick={() => void verify()}>確認する</Button>
        </>
      )}
      {message && <p role="status" className="text-sm text-heisei-secondary">{message}</p>}
    </Card>
  );
}
