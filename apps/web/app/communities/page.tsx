import type { Metadata } from 'next';
import { Users, Star } from 'lucide-react';

import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { mockCommunities } from '@/data/mock';

export const metadata: Metadata = { title: 'コミュニティ' };

// レベル、人数、説明を整理して表示。.claude/rules/design.md section 8「コミュニティ」。
// コミュニティ名は project.md 1章の「良い例」をそのままモックに使用(「平成」を冠しない)。
export default function CommunitiesPage() {
  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-lg font-bold text-heisei-secondary">コミュニティ</h1>
      {mockCommunities.map((community) => (
        <Card key={community.id} className="transition-shadow hover:shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-bold text-heisei-secondary">{community.name}</p>
              <p className="mt-1 text-sm text-gray-500">{community.description}</p>
            </div>
            <Badge variant="default" className="inline-flex shrink-0 items-center gap-1">
              <Star size={12} /> Lv.{community.level}
            </Badge>
          </div>
          <div className="mt-2 flex items-center gap-1 text-xs text-gray-500">
            <Users size={14} /> {community.memberCount}人
          </div>
        </Card>
      ))}
    </div>
  );
}
