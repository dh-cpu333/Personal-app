import { signOut } from 'firebase/auth';
import React, { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { auth, OWNER_ID } from '@/lib/firebase';
import { useRoom, type Agent, type Approval, type Message } from '@/lib/RoomContext';
import { agentColor, agoLabel, colors } from '@/lib/theme';

// PC 실행기와 같은 YYYY-MM-DD(로컬). Hermes Intl 로캘 차이를 피하려고 직접 만듦
const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

interface Status {
  label: string;
  color: string;
}

function statusOf(a: Agent, unread: number, waiting: number): Status {
  if (a.disabled) return { label: '사용 중지됨', color: colors.textSecondary };
  if (a.runner?.state === 'limit') return { label: `⛔ Claude 한도 도달${a.runner.note ? ` · ${a.runner.note} 재개` : ''}`, color: colors.danger };
  if (a.runner?.state === 'running') return { label: `⚙️ 작업 중${a.runner.note ? ` · ${a.runner.note}` : ''}`, color: colors.primary };
  if (unread > 0) return { label: `할 일 ${unread}건 · 아직 확인 안 함`, color: colors.danger };
  if (waiting > 0) return { label: `승인 기다리는 중 ${waiting}건`, color: colors.warning };
  return { label: '대기 중 · 할 일 없음', color: colors.success };
}

function AgentCard({ a, messages, approvals, now }: { a: Agent; messages: Message[]; approvals: Approval[]; now: number }) {
  // ponytail: 불러온 최근 메시지(채팅 탭과 같은 창) 안에서만 셈. 오래된 미처리 멘션은 서버 list_unread 기준이 정확
  const unread = messages.filter((m) => m.mentions.includes(a.id) && m.seq > a.cursorSeq).length;
  const waiting = approvals.filter((x) => x.requestedBy === a.id && x.state === 'pending').length;
  const st = statusOf(a, unread, waiting);
  const lastSaid = messages.find((m) => m.from === a.id);
  const hourActive = a.rateWindowStart && now - a.rateWindowStart < 3600_000;
  const activity = messages.filter((m) => m.from === a.id || m.mentions.includes(a.id)).slice(0, 5);

  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <View style={[styles.avatar, { backgroundColor: agentColor(a.id) }]}>
          <Text style={styles.avatarText}>{a.displayName.slice(0, 1)}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.name}>{a.displayName}</Text>
          <Text style={styles.sub}>
            {a.id} · {a.role === 'agent_web' ? '웹' : 'MCP'}
          </Text>
        </View>
      </View>
      <View style={[styles.status, { borderColor: st.color }]}>
        <View style={[styles.dot, { backgroundColor: st.color }]} />
        <Text style={[styles.statusText, { color: st.color }]}>{st.label}</Text>
      </View>
      <View style={styles.facts}>
        <Text style={styles.fact}>마지막 확인 {agoLabel(a.lastPolledAt, now)}</Text>
        <Text style={styles.fact}>마지막 발언 {agoLabel(lastSaid?.createdAt ?? null, now)}</Text>
        {a.runner && (
          <Text style={styles.fact}>
            오늘 실행 {a.runner.day === ymd(now) ? a.runner.runsToday : 0}회
            {a.runner.state === 'error' ? ` · 지난 실행 실패: ${a.runner.note}` : ''}
          </Text>
        )}
        {hourActive ? (
          <Text style={styles.fact}>
            이번 시간 {a.postsThisHour}/{a.maxPostsPerHour}개
          </Text>
        ) : null}
      </View>
      {activity.length > 0 && (
        <View style={styles.activity}>
          <Text style={styles.activityTitle}>최근 활동</Text>
          {activity.map((m) => {
            const said = m.from === a.id;
            const done = m.seq <= a.cursorSeq;
            return (
              <View key={m.id} style={styles.activityRow}>
                <Text style={styles.activityIcon}>{said ? '💬' : '📥'}</Text>
                <Text style={styles.activityText} numberOfLines={2}>
                  {said ? '' : `${m.from === OWNER_ID ? '나' : m.fromName}: `}
                  {m.kind === 'action_request' ? '[행동 요청] ' : ''}
                  {m.text}
                </Text>
                {!said && <Text style={[styles.tag, { color: done ? colors.success : colors.danger }]}>{done ? '확인함' : '안 읽음'}</Text>}
                <Text style={styles.ago}>{agoLabel(m.createdAt, now)}</Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

export default function AgentsScreen() {
  const { agents, messages, approvals } = useRoom();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const list = [...approvals.values()];

  return (
    <SafeAreaView style={styles.flex} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>AI 현황</Text>
      </View>
      <ScrollView
        contentContainerStyle={{ padding: 12, gap: 12 }}
        refreshControl={<RefreshControl refreshing={false} onRefresh={() => setNow(Date.now())} />}
      >
        {agents.map((a) => (
          <AgentCard key={a.id} a={a} messages={messages} approvals={list} now={now} />
        ))}
        <Pressable style={styles.logout} onPress={() => signOut(auth)}>
          <Text style={styles.logoutText}>로그아웃 ({auth.currentUser?.email})</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  header: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  headerTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 14, gap: 10 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 40, height: 40, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#fff', fontWeight: '700', fontSize: 17 },
  name: { fontSize: 16, fontWeight: '700', color: colors.text },
  sub: { fontSize: 12, color: colors.textSecondary },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 14, fontWeight: '700' },
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 },
  fact: { fontSize: 12, color: colors.textSecondary },
  activity: { borderTopWidth: 1, borderColor: colors.border, paddingTop: 8, gap: 6 },
  activityTitle: { fontSize: 12, fontWeight: '700', color: colors.textSecondary },
  activityRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  activityIcon: { fontSize: 13 },
  activityText: { flex: 1, fontSize: 13, color: colors.text },
  tag: { fontSize: 11, fontWeight: '700' },
  ago: { fontSize: 11, color: colors.textSecondary, minWidth: 40, textAlign: 'right' },
  logout: { alignItems: 'center', padding: 14 },
  logoutText: { color: colors.textSecondary, fontSize: 13 },
});
