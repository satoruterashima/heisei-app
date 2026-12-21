// Mock data for the initial Web screens only. Nothing here is fetched from apps/api --
// see docs/architecture/2026-11-09-web-auth-api-boundary.md for the planned real data
// path. Keep this file's shape close to what the eventual API types will look like so
// swapping mock -> real fetch later is mostly a data-source change, not a UI rewrite.

export const mockTrendy = {
  year: 1998,
  topics: ['たまごっちブーム再燃', '宇多田ヒカルがデビュー', 'サッカーW杯フランス大会で日本初出場'],
};

export const mockFeaturedThread = {
  id: 'thread-1',
  title: 'あの人は今!?',
  remainingLabel: '残り42分',
  responseCount: 128,
  kskCount: 3,
};

export const mockFeedPosts = [
  {
    id: 'post-1',
    displayName: 'みかん箱',
    avatarInitial: 'M',
    createdAtLabel: '3分前',
    body: '今日ポケベル特集のテレビ見てたら無性に懐かしくなった。みんな暗号打てた？',
    likeCount: 12,
    commentCount: 3,
  },
  {
    id: 'post-2',
    displayName: 'レトロゲーム部',
    avatarInitial: 'R',
    createdAtLabel: '18分前',
    body: '今週のコミュニティイベント、参加表明5人超えました！ありがとうございます😊',
    likeCount: 24,
    commentCount: 7,
  },
  {
    id: 'post-3',
    displayName: 'ハルカ',
    avatarInitial: 'H',
    createdAtLabel: '1時間前',
    body: '本日のトレンディ、今日は自分の生まれ年でちょっと感動した',
    likeCount: 8,
    commentCount: 1,
  },
];

export const mockThreads = [
  { id: 'thread-1', title: 'あの人は今!?', remainingLabel: '残り42分', responseCount: 128, kskCount: 3 },
  { id: 'thread-2', title: '懐かしのCMソング集めよう', remainingLabel: '残り3時間', responseCount: 54, kskCount: 1 },
  { id: 'thread-3', title: '今日学校で流行ってたゲームの話', remainingLabel: '残り15分', responseCount: 312, kskCount: 6 },
];

export const mockCommunities = [
  { id: 'community-1', name: 'アニメ好き集まれ', level: 12, memberCount: 482, description: '週末に話題のアニメ感想戦やってます' },
  { id: 'community-2', name: '音楽好きの部屋', level: 8, memberCount: 231, description: '邦楽・洋楽・J-POP何でもOK' },
  { id: 'community-3', name: 'ゲーム雑談部', level: 21, memberCount: 701, description: 'レトロゲームから最新作まで' },
];

export const mockFriendRequests = [
  { id: 'req-1', displayName: 'あさひ', note: '同じコミュニティでよく見かけます！' },
  { id: 'req-2', displayName: 'タロウ', note: 'はじめまして、仲良くしてください' },
];

export const mockFriendSuggestions = [
  { id: 'suggest-1', displayName: 'ふくろう', reason: '「ゲーム雑談部」が共通です' },
  { id: 'suggest-2', displayName: 'みずき', reason: '「音楽好きの部屋」が共通です' },
];

export const mockMenuSections = [
  {
    title: 'アカウント',
    items: ['プロフィール編集', '設定', '通知'],
  },
  {
    title: 'コミュニケーション',
    items: ['メール', '交換日記', '足あと', 'ブロックリスト'],
  },
  {
    title: 'その他',
    items: ['アイテムショップ', '有料プラン案内', 'ヘルプ・お問い合わせ', '利用規約・プライバシーポリシー'],
  },
];
