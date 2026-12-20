import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import LoginScreen from '@/components/LoginScreen';
import { auth } from '@/lib/firebase';
import { colors } from '@/lib/theme';

// 화면을 그리다 오류가 나면 내용을 보여주고 다시 시도할 수 있게 (MoneyNote와 같은 방식)
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <ScrollView style={{ flex: 1, backgroundColor: '#fff' }} contentContainerStyle={{ padding: 24, paddingTop: 64, gap: 12 }}>
      <Text style={{ fontSize: 18, fontWeight: '700', color: '#222' }}>화면을 그리다 오류가 났어요</Text>
      <Text selectable style={{ fontSize: 13, color: '#B3261E' }}>{error.message}</Text>
      <Pressable onPress={retry} style={{ backgroundColor: colors.primary, borderRadius: 8, padding: 14, alignItems: 'center' }}>
        <Text style={{ color: '#fff', fontWeight: '700' }}>다시 시도</Text>
      </Pressable>
    </ScrollView>
  );
}

type Gate = { state: 'loading' } | { state: 'out' } | { state: 'notOwner'; user: User } | { state: 'owner' };

function useOwnerGate(): Gate {
  const [gate, setGate] = useState<Gate>({ state: 'loading' });
  useEffect(
    () =>
      onAuthStateChanged(auth, async (user) => {
        if (!user) return setGate({ state: 'out' });
        // 서버 규칙·callable 모두 custom claim role=owner 로 판단
        const { claims } = await user.getIdTokenResult();
        setGate(claims.role === 'owner' ? { state: 'owner' } : { state: 'notOwner', user });
      }),
    [],
  );
  return gate;
}

export default function RootLayout() {
  const gate = useOwnerGate();
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="dark" />
        {gate.state === 'loading' ? null : gate.state === 'out' ? (
          <LoginScreen />
        ) : gate.state === 'notOwner' ? (
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16, padding: 24 }}>
            <Text style={{ fontSize: 16, color: colors.text }}>{gate.user.email}은 owner 계정이 아님</Text>
            <Pressable onPress={() => signOut(auth)} style={{ backgroundColor: colors.primary, borderRadius: 8, padding: 14 }}>
              <Text style={{ color: '#fff', fontWeight: '700' }}>로그아웃</Text>
            </Pressable>
          </View>
        ) : (
          <Stack screenOptions={{ headerShown: false }} />
        )}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
