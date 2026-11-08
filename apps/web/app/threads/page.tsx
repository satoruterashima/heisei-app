import type { Metadata } from 'next';
import { Clock, MessageSquare, Zap } from 'lucide-react';

import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { mockThreads } from '@/data/mock';

export const metadata: Metadata = { title: 'スレッド' };

// 残り時間とkskを視認しやすく、本文とレスに集中できる構造。
// .claude/rules/design.md section 8「スレッド」。一覧のみのモック実装。
export default function ThreadsPage() {
  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-lg font-bold text-heisei-secondary">スレッド</h1>
      {mockThreads.map((thread) => (
        <Card key={thread.id} className="transition-shadow hover:shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <p className="font-medium text-heisei-secondary">{thread.title}</p>
            <Badge variant="accent" className="inline-flex shrink-0 items-center gap-1">
              <Clock size={12} />
              {thread.remainingLabel}
            </Badge>
          </div>
          <div className="mt-2 flex items-center gap-4 text-xs text-gray-500">
            <span className="inline-flex items-center gap-1">
              <MessageSquare size={14} /> {thread.responseCount}レス
            </span>
            <span className="inline-flex items-center gap-1">
              <Zap size={14} /> ksk {thread.kskCount}
            </span>
          </div>
        </Card>
      ))}
    </div>
  );
}
