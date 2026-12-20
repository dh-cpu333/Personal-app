import * as Updates from 'expo-updates';
import React, { useRef, useState } from 'react';
import { Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { colors } from '@/lib/theme';

const TAPS = 5;
const WINDOW_MS = 2000;

function versionLabel(): string {
  const d = Updates.createdAt;
  return d ? `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')} 버전` : '설치 버전';
}

/** 제목을 2초 안에 5번 누르면 eas update 새 버전을 받아 바로 다시 띄움 (masterNote UpdateTitle과 같은 방식) */
export default function UpdateTitle({ title, style }: { title: string; style: StyleProp<TextStyle> }) {
  const taps = useRef<number[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const update = async () => {
    if (!Updates.isEnabled) return setStatus('이 빌드는 업데이트를 못 받음');
    setBusy(true);
    setStatus('확인 중…');
    try {
      const { isAvailable } = await Updates.checkForUpdateAsync();
      if (!isAvailable) {
        setStatus(`이미 최신 (${versionLabel()})`);
        return;
      }
      setStatus('받는 중…');
      await Updates.fetchUpdateAsync();
      await Updates.reloadAsync();
    } catch (e) {
      setStatus(`업데이트 실패: ${(e as Error)?.message ?? e}`);
    } finally {
      setBusy(false);
    }
  };

  const onPress = () => {
    if (busy) return;
    const now = Date.now();
    taps.current = [...taps.current.filter((t) => now - t < WINDOW_MS), now];
    if (taps.current.length >= TAPS) {
      taps.current = [];
      update();
    }
  };

  return (
    <View style={{ flexShrink: 1 }}>
      <Pressable onPress={onPress} hitSlop={8}>
        <Text style={style}>{title}</Text>
      </Pressable>
      {status && (
        <Text style={{ fontSize: 11, color: colors.textSecondary }} onPress={() => setStatus(null)}>
          {status}
        </Text>
      )}
    </View>
  );
}
