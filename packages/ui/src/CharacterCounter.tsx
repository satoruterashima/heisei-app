import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MAX_POST_LENGTH } from '@heisei/validation';
import { HEISEI_COLORS } from '@heisei/theme';

export interface CharacterCounterProps {
  count: number;
  max?: number;
  showRemaining?: boolean;
}

export function CharacterCounter({
  count,
  max = MAX_POST_LENGTH,
  showRemaining = false,
}: CharacterCounterProps) {
  const remaining = max - count;

  // 文字数に応じたステータスカラーの判定
  let textColor: string = HEISEI_COLORS.secondary; // 通常 (100文字未満)
  let isOver = false;

  if (count >= 100 && count <= 130) {
    textColor = '#D97706'; // 注意状態 (100〜130文字)
  } else if (count >= 131 && count <= max) {
    textColor = HEISEI_COLORS.accent; // 警告状態 (131〜141文字: Neon Pink)
  } else if (count > max) {
    textColor = '#E63946'; // 超過状態 (142文字以上: Warning Red)
    isOver = true;
  }

  return (
    <View style={styles.container}>
      <Text style={[styles.text, { color: textColor }, isOver && styles.overText]}>
        {showRemaining ? `${remaining}` : `${count} / ${max}`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingVertical: 2,
    paddingHorizontal: 6,
    alignSelf: 'flex-end',
  },
  text: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'], // 数字の幅を揃える
  },
  overText: {
    fontWeight: 'bold',
  },
});
