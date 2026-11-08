import { Sparkles, MessageSquare, Heart, MessageCircle } from 'lucide-react';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { PostComposer } from '@/components/post/post-composer';
import { mockTrendy, mockFeaturedThread, mockFeedPosts } from '@/data/mock';

// Layout order follows .claude/rules/design.md section 8: 本日のトレンディ(2行) ->
// 注目スレッド -> 投稿フィード -> (必要に応じて広告). All content here is mock data
// (data/mock.ts); nothing is fetched from apps/api yet.
export default function HomePage() {
  return (
    <div className="flex flex-col gap-4">
      <Card className="bg-heisei-surface-warm">
        <div className="flex items-start gap-2">
          <Sparkles className="mt-0.5 shrink-0 text-heisei-accent" size={18} />
          <div>
            <p className="text-xs font-bold text-heisei-secondary">本日のトレンディ（{mockTrendy.year}年）</p>
            <p className="line-clamp-2 text-sm text-heisei-secondary/90">{mockTrendy.topics.join(' / ')}</p>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>注目スレッド</CardTitle>
            <Badge variant="accent">{mockFeaturedThread.remainingLabel}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          <p className="font-medium text-heisei-secondary">{mockFeaturedThread.title}</p>
          <div className="mt-2 flex items-center gap-3 text-xs text-gray-500">
            <span className="inline-flex items-center gap-1">
              <MessageSquare size={14} /> {mockFeaturedThread.responseCount}レス
            </span>
            <span>ksk {mockFeaturedThread.kskCount}</span>
          </div>
        </CardContent>
      </Card>

      <PostComposer />

      <div className="flex flex-col gap-3">
        {mockFeedPosts.map((post) => (
          <Card key={post.id}>
            <div className="flex gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-heisei-primary/15 text-sm font-bold text-heisei-primary">
                {post.avatarInitial}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-sm font-bold text-heisei-secondary">{post.displayName}</span>
                  <span className="shrink-0 text-xs text-gray-400">{post.createdAtLabel}</span>
                </div>
                <p className="mt-1 text-sm text-heisei-secondary/90">{post.body}</p>
                <div className="mt-2 flex items-center gap-4 text-xs text-gray-500">
                  <span className="inline-flex items-center gap-1">
                    <Heart size={14} /> {post.likeCount}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <MessageCircle size={14} /> {post.commentCount}
                  </span>
                </div>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {/* 広告枠（無料会員のみ想定）。仕様未確定（表示頻度等）のためモック表示のみ。
          .claude/rules/project.md 9章「要確認：広告の表示頻度」参照。 */}
      <Card className="border-dashed text-center text-xs text-gray-400">広告枠（無料会員のみ・表示頻度は未確定）</Card>
    </div>
  );
}
