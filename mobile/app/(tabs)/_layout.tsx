import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useEffect, useState } from 'react';
import { registerPush, watchPushToken } from '@/lib/push';
import { RoomProvider, RoomSwitchCtx, useRoom } from '@/lib/RoomContext';
import { colors } from '@/lib/theme';

function TabsInner() {
  const { messages, approvals } = useRoom();
  const pending = [...approvals.values()].filter((a) => a.state === 'pending').length;
  const unanswered = messages.length > 0 && messages[0].fromKind === 'agent' && messages[0].mentions.includes('owner');
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textSecondary,
        tabBarStyle: { backgroundColor: colors.card },
        tabBarHideOnKeyboard: false,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: '채팅',
          tabBarBadge: pending || (unanswered ? '!' : undefined),
          tabBarIcon: ({ color, size }) => <Ionicons name="chatbubbles" color={color} size={size} />,
        }}
      />
      <Tabs.Screen
        name="agents"
        options={{
          title: 'AI 현황',
          tabBarIcon: ({ color, size }) => <Ionicons name="pulse" color={color} size={size} />,
        }}
      />
    </Tabs>
  );
}

export default function TabsLayout() {
  // owner로 로그인된 뒤에만 이 레이아웃이 뜸 → 여기서 푸시 등록
  useEffect(() => {
    registerPush().catch(() => {}); // ponytail: 실패해도 앱은 동작. 다음 실행 때 다시 시도
    return watchPushToken();
  }, []);
  // 마지막으로 본 주제를 기억
  const [roomId, setRoomIdState] = useState<string | null>(null);
  useEffect(() => {
    AsyncStorage.getItem('roomId').then((v) => setRoomIdState(v ?? 'main'), () => setRoomIdState('main'));
  }, []);
  const setRoomId = (id: string) => {
    setRoomIdState(id);
    AsyncStorage.setItem('roomId', id).catch(() => {});
  };
  if (!roomId) return null;
  return (
    <RoomSwitchCtx.Provider value={{ roomId, setRoomId }}>
      <RoomProvider key={roomId} roomId={roomId}>
        <TabsInner />
      </RoomProvider>
    </RoomSwitchCtx.Provider>
  );
}
