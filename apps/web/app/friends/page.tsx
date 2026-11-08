'use client';

import { useState } from 'react';

import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { mockFriendRequests, mockFriendSuggestions } from '@/data/mock';

const TABS = [
  { key: 'requests', label: '申請中' },
  { key: 'suggestions', label: 'おすすめ' },
] as const;

// 申請中・おすすめをタブで分離。.claude/rules/design.md section 8「マイフレ」。
// メール・交換日記への導線は、Web認証/API境界の設計が済むまでモックとしない
// (実データ・個別交流導線は次段階)。
export default function FriendsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('requests');

  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-lg font-bold text-heisei-secondary">マイフレ</h1>

      <div className="flex gap-1 rounded-full bg-heisei-bg p-1" role="tablist">
        {TABS.map((item) => (
          <button
            key={item.key}
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={cn(
              'flex-1 rounded-full px-3 py-2 text-sm font-medium transition-colors',
              tab === item.key ? 'bg-white text-heisei-accent shadow-sm' : 'text-heisei-secondary/70',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'requests' ? (
        <div className="flex flex-col gap-3">
          {mockFriendRequests.map((request) => (
            <Card key={request.id}>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-full bg-heisei-primary/15" aria-hidden />
                  <div>
                    <p className="font-medium text-heisei-secondary">{request.displayName}</p>
                    <p className="text-xs text-gray-500">{request.note}</p>
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" variant="outline">
                    拒否
                  </Button>
                  <Button size="sm">承認</Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {mockFriendSuggestions.map((suggestion) => (
            <Card key={suggestion.id}>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-full bg-heisei-primary/15" aria-hidden />
                  <div>
                    <p className="font-medium text-heisei-secondary">{suggestion.displayName}</p>
                    <p className="text-xs text-gray-500">{suggestion.reason}</p>
                  </div>
                </div>
                <Button size="sm" variant="secondary" className="shrink-0">
                  申請する
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
