'use client';

import { useState } from 'react';
import { MAX_POST_LENGTH } from '@heisei/validation';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CharacterCounter } from '@/components/post/character-counter';

// Mock-only composer: nothing here calls apps/api. See
// docs/architecture/2026-11-09-web-auth-api-boundary.md for how a real submit
// endpoint should be wired once Web auth is implemented (Issue #44 and beyond).
export function PostComposer() {
  const [text, setText] = useState('');
  const isOver = text.length > MAX_POST_LENGTH;

  return (
    <Card className="shadow-sm">
      <div className="flex gap-3">
        <div className="h-10 w-10 shrink-0 rounded-full bg-heisei-primary/15" aria-hidden />
        <div className="flex-1">
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="いまどうしてる？141文字で投稿しよう（モック・送信されません）"
            rows={3}
            className="w-full resize-none rounded-card border border-[#E5E7EB] bg-heisei-bg/40 p-3 text-sm text-heisei-secondary placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-heisei-accent/40"
          />
          <div className="mt-2 flex items-center justify-between">
            <CharacterCounter count={text.length} />
            <Button size="sm" disabled={text.length === 0 || isOver}>
              投稿する（モック）
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}
