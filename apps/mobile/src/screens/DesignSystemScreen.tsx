import React, { useState } from 'react';
import { StyleSheet, Text, View, ScrollView, TextInput, SafeAreaView } from 'react-native';
import { Card, CharacterCounter } from '@heisei/ui';
import { HEISEI_COLORS } from '@heisei/theme';

export function DesignSystemScreen() {
  const [inputText, setInputText] = useState('');

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Design System 確認ページ</Text>
        <Text style={styles.headerSubtitle}>HEISEI React Native UI Component Gallery</Text>
      </View>

      <ScrollView style={styles.content} contentContainerStyle={styles.contentContainer}>
        {/* Colors Palette Section */}
        <Card style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>1. Color Tokens</Text>
          <View style={styles.colorRow}>
            <View style={[styles.colorBox, { backgroundColor: HEISEI_COLORS.primary }]}>
              <Text style={styles.colorText}>Primary</Text>
            </View>
            <View style={[styles.colorBox, { backgroundColor: HEISEI_COLORS.accent }]}>
              <Text style={styles.colorText}>Accent</Text>
            </View>
            <View style={[styles.colorBox, { backgroundColor: HEISEI_COLORS.secondary }]}>
              <Text style={styles.colorText}>Secondary</Text>
            </View>
          </View>
        </Card>

        {/* 141 Character Counter Test */}
        <Card style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>2. 141文字 CharacterCounter</Text>
          <Text style={styles.label}>投稿テスト（文字を入力してカウンターをテスト）:</Text>

          <TextInput
            style={styles.textInput}
            multiline
            numberOfLines={4}
            value={inputText}
            onChangeText={setInputText}
            placeholder="ここに最大141文字を入力..."
            placeholderTextColor="#9CA3AF"
          />

          <View style={styles.counterRow}>
            <CharacterCounter count={inputText.length} />
          </View>

          {/* Status Samples */}
          <Text style={[styles.label, { marginTop: 16 }]}>各ステータス表示サンプル:</Text>
          <View style={styles.sampleRow}>
            <Text style={styles.sampleLabel}>通常 (&lt;100文字):</Text>
            <CharacterCounter count={45} />
          </View>
          <View style={styles.sampleRow}>
            <Text style={styles.sampleLabel}>注意 (100〜130文字):</Text>
            <CharacterCounter count={115} />
          </View>
          <View style={styles.sampleRow}>
            <Text style={styles.sampleLabel}>警告 (131〜141文字):</Text>
            <CharacterCounter count={138} />
          </View>
          <View style={styles.sampleRow}>
            <Text style={styles.sampleLabel}>超過 (142文字以上):</Text>
            <CharacterCounter count={145} />
          </View>
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F2F4F7',
  },
  header: {
    paddingHorizontal: 20,
    paddingVertical: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#0C4B63',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#6B7280',
    marginTop: 2,
  },
  content: {
    flex: 1,
  },
  contentContainer: {
    padding: 16,
  },
  sectionCard: {
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#1A2E4A',
    marginBottom: 12,
  },
  colorRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  colorBox: {
    flex: 1,
    height: 48,
    borderRadius: 8,
    marginHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  colorText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: 'bold',
  },
  label: {
    fontSize: 13,
    color: '#374151',
    marginBottom: 6,
  },
  textInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    padding: 12,
    minHeight: 80,
    textAlignVertical: 'top',
    fontSize: 14,
    color: '#1F2937',
  },
  counterRow: {
    marginTop: 6,
  },
  sampleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  sampleLabel: {
    fontSize: 12,
    color: '#4B5563',
  },
});
