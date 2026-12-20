import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import React from 'react';
import { RoomProvider, useRoom } from '@/lib/RoomContext';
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
  return (
    <RoomProvider>
      <TabsInner />
    </RoomProvider>
  );
}
