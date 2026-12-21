import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronRight, Sparkles } from 'lucide-react';

import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { mockMenuSections } from '@/data/mock';

export const metadata: Metadata = { title: 'メニュー' };

// 有料案内は project.md 8章の料金を参照しつつ、CEO未決定（315円 vs 550円、
// docs/decisions/open-questions.md「会費」行）のため金額は表示しない。
export default function MenuPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-bold text-heisei-secondary">メニュー</h1>

      <Card className="flex items-center gap-3">
        <div className="h-14 w-14 rounded-full bg-heisei-primary/15" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold text-heisei-secondary">ゲスト（モック表示）</p>
          <p className="text-xs text-gray-500">@guest-user</p>
        </div>
        <Button size="sm" variant="outline">
          編集
        </Button>
      </Card>

      <Card className="p-0">
        <Link href="/account" className="flex min-h-11 items-center justify-between px-4 py-3 text-sm font-bold text-heisei-secondary">
          アカウント・ログイン
          <ChevronRight size={16} className="text-gray-400" />
        </Link>
      </Card>

      <Card className="bg-heisei-surface-warm">
        <div className="flex items-center gap-2">
          <Sparkles size={18} className="shrink-0 text-heisei-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-heisei-secondary">マイフレ会員（有料プラン）</p>
            <p className="text-xs text-heisei-secondary/80">広告非表示・メール・ksk・着せ替えなど（金額は未確定）</p>
          </div>
          <Button size="sm">詳しく見る</Button>
        </div>
      </Card>

      {mockMenuSections.map((section) => (
        <div key={section.title}>
          <p className="mb-2 px-1 text-xs font-bold text-gray-400">{section.title}</p>
          <Card className="divide-y divide-[#E5E7EB] p-0">
            {section.items.map((item) => (
              <button
                key={item}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-sm text-heisei-secondary first:rounded-t-card last:rounded-b-card hover:bg-heisei-bg/60"
              >
                {item}
                <ChevronRight size={16} className="text-gray-400" />
              </button>
            ))}
          </Card>
        </div>
      ))}
    </div>
  );
}
