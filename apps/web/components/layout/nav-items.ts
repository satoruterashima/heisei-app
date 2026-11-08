import { Home, MessageSquare, Users, User, Menu } from 'lucide-react';

// Fixed 5-item navigation per .claude/rules/design.md section 5: "下部ナビゲーションは
// 「ホーム／スレッド／コミュニティ／マイフレ／メニュー」の5項目で固定する". Reused here
// for the Web header/bottom-nav so the icon set and item order match apps/mobile's
// App.tsx bottom nav exactly (Home, MessageSquare, Users, User, Menu from lucide).
export const NAV_ITEMS = [
  { href: '/', label: 'ホーム', icon: Home },
  { href: '/threads', label: 'スレッド', icon: MessageSquare },
  { href: '/communities', label: 'コミュニティ', icon: Users },
  { href: '/friends', label: 'マイフレ', icon: User },
  { href: '/menu', label: 'メニュー', icon: Menu },
] as const;
