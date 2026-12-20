import { Ionicons } from '@expo/vector-icons';
import { collection, doc, onSnapshot, serverTimestamp, updateDoc } from 'firebase/firestore';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { db, describeError, roomCreate } from '@/lib/firebase';
import type { Room } from '@/lib/RoomContext';
import { agoLabel, colors } from '@/lib/theme';

/** 토론 길이: AI끼리 사람 없이 이어서 주고받는 답장 깊이. 연속 발언 상한은 깊이의 4배(12~200) */
export const DEBATE_LEVELS = [
  { label: '짧게', depth: 3 },
  { label: '보통', depth: 6 },
  { label: '길게', depth: 12 },
  { label: '아주 길게', depth: 25 },
];
export const agentRunFor = (depth: number) => Math.min(200, Math.max(12, depth * 4));

type RoomRow = Room & { id: string; createdAt?: { toMillis(): number } | null };

/** Claude 세션 목록처럼: 주제(방) 목록 + 새 주제 */
export function TopicList({
  visible,
  current,
  onClose,
  onPick,
}: {
  visible: boolean;
  current: string;
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!visible) return;
    return onSnapshot(
      collection(db, 'rooms'),
      (s) => {
        const at = (r: RoomRow) => r.lastMessageAt?.toMillis() ?? r.createdAt?.toMillis() ?? 0;
        setNow(Date.now());
        setRooms(s.docs.map((d) => ({ ...(d.data() as Room), id: d.id }) as RoomRow).sort((a, b) => at(b) - at(a)));
      },
      (e) => setErr(e.message),
    );
  }, [visible]);

  const create = async () => {
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true);
    setErr('');
    try {
      const { data } = await roomCreate({ name: n });
      setName('');
      Keyboard.dismiss();
      onPick(data.roomId);
    } catch (e) {
      setErr(`만들기 실패: ${describeError(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.flex}>
        <KeyboardAvoidingView style={s.flex} behavior="padding">
          <View style={s.header}>
            <Text style={s.title}>주제</Text>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={24} color={colors.text} />
            </Pressable>
          </View>
          <View style={s.newRow}>
            <TextInput
              style={s.input}
              value={name}
              onChangeText={setName}
              placeholder="새 주제 이름 (예: 연말 선물)"
              placeholderTextColor={colors.textSecondary}
              maxLength={100}
              onSubmitEditing={create}
              returnKeyType="done"
            />
            <Pressable style={[s.btn, !name.trim() && { opacity: 0.4 }]} onPress={create} disabled={!name.trim() || busy}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.btnText}>만들기</Text>}
            </Pressable>
          </View>
          {!!err && <Text style={s.err}>{err}</Text>}
          <FlatList
            data={rooms}
            keyExtractor={(r) => r.id}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <Pressable style={[s.row, item.id === current && s.rowOn]} onPress={() => onPick(item.id)}>
                <View style={{ flex: 1 }}>
                  <Text style={s.rowName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={s.rowSub} numberOfLines={1}>
                    {item.summary?.trim() ? `📌 ${item.summary.trim().split('\n')[0]}` : '정한 것 없음'}
                  </Text>
                </View>
                <Text style={s.rowTime}>{agoLabel(item.lastMessageAt?.toMillis() ?? null, now)}</Text>
              </Pressable>
            )}
          />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

/** 주제 설정: 이름 · 토론 길이 · 정한 것 */
/** 열 때만 마운트됨 → 열 때마다 현재 값으로 시작 */
export function RoomSettings({ roomId, room, onClose }: { roomId: string; room: Room; onClose: () => void }) {
  const [name, setName] = useState(room.name);
  const [depth, setDepth] = useState(room.policy?.maxDepth ?? 3);
  const [summary, setSummary] = useState(room.summary ?? '');
  const [openedAt] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setErr('');
    try {
      await updateDoc(doc(db, 'rooms', roomId), {
        name: name.trim(),
        'policy.maxDepth': depth,
        'policy.maxAgentRun': agentRunFor(depth),
        summary: summary.trim(),
        summaryUpdatedAt: serverTimestamp(),
        summaryUpdatedBy: 'owner',
      });
      Keyboard.dismiss();
      onClose();
    } catch (e) {
      setErr(`저장 실패: ${describeError(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.flex}>
        <KeyboardAvoidingView style={s.flex} behavior="padding">
          <View style={s.header}>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={24} color={colors.text} />
            </Pressable>
            <Text style={[s.title, { flex: 1, marginLeft: 12 }]}>주제 설정</Text>
            <Pressable style={[s.btn, !name.trim() && { opacity: 0.4 }]} onPress={save} disabled={!name.trim() || busy}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.btnText}>저장</Text>}
            </Pressable>
          </View>
          {/* 위쪽은 고정, 정한 것 입력칸이 남은 화면을 채우고 그 안에서 스크롤 (바깥 ScrollView와 스크롤 다툼 없음) */}
          <View style={{ flex: 1, padding: 16, gap: 8 }}>
            {!!err && <Text style={s.err}>{err}</Text>}
            <Text style={[s.label, { marginTop: 0 }]}>이름</Text>
            <TextInput style={[s.input, { flex: 0 }]} value={name} onChangeText={setName} maxLength={100} />

            <Text style={s.label}>토론 길이 (AI끼리 사람 없이 주고받는 횟수)</Text>
            <View style={s.chips}>
              {DEBATE_LEVELS.map((l) => (
                <Pressable key={l.depth} style={[s.chip, depth === l.depth && s.chipOn]} onPress={() => setDepth(l.depth)}>
                  <Text style={[s.chipText, depth === l.depth && s.chipTextOn]}>
                    {l.label} {l.depth}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={s.hint}>
              지금 {depth}번 · 길수록 결론이 깊어지지만 Duet(Claude) 사용량도 그만큼 씀. 한도에 닿으면 내가 한마디 하면 다시 이어짐.
            </Text>

            <Text style={s.label}>정한 것 (AI들이 대화 전에 먼저 읽음)</Text>
            <TextInput
              style={[s.input, s.summary]}
              value={summary}
              onChangeText={setSummary}
              multiline
              maxLength={4000}
              placeholder="예: 숙소는 ○○로 확정, 예산 1박 20만 이하"
              placeholderTextColor={colors.textSecondary}
              textAlignVertical="top"
              scrollEnabled
            />
            <Text style={s.hint}>
              {summary.length}/4000
              {room.summaryUpdatedAt ? ` · 마지막 수정 ${room.summaryUpdatedBy === 'owner' || !room.summaryUpdatedBy ? '나' : room.summaryUpdatedBy} ${agoLabel(room.summaryUpdatedAt.toMillis(), openedAt)}` : ''}
              {room.summaryUpdatedBy && room.summaryUpdatedBy !== 'owner' ? ' (이전 버전은 서버에 보관됨)' : ''}
            </Text>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  title: { fontSize: 18, fontWeight: '700', color: colors.text },
  newRow: { flexDirection: 'row', gap: 8, padding: 12 },
  input: { flex: 1, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: colors.text },
  summary: { flex: 1, minHeight: 120 },
  btn: { backgroundColor: colors.primary, borderRadius: 10, paddingHorizontal: 16, justifyContent: 'center', minHeight: 40 },
  btnText: { color: '#fff', fontWeight: '700' },
  err: { color: colors.danger, paddingHorizontal: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  rowOn: { backgroundColor: colors.primaryLight },
  rowName: { fontSize: 16, fontWeight: '600', color: colors.text },
  rowSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  rowTime: { fontSize: 12, color: colors.textSecondary },
  label: { fontSize: 13, fontWeight: '700', color: colors.text, marginTop: 12 },
  hint: { fontSize: 12, color: colors.textSecondary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.chipBg },
  chipOn: { backgroundColor: colors.primary },
  chipText: { color: colors.text },
  chipTextOn: { color: '#fff', fontWeight: '700' },
});
