import { Ionicons } from '@expo/vector-icons';
import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import UpdateTitle from '@/components/UpdateTitle';
import { chatDecide, chatPost, describeError, newClientMessageId, OWNER_ID, ROOM_ID } from '@/lib/firebase';
import { ALL, mentionsFor } from '@/lib/mentions';
import { useRoom, type Approval, type Message } from '@/lib/RoomContext';
import { agentColor, colors, timeLabel } from '@/lib/theme';

// 주소 끝에 붙은 문장부호·괄호는 링크에서 뺌
const URL_RE = /(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,!?;:])/;

function RichText({ text, style }: { text: string; style: object }) {
  return (
    <Text style={style}>
      {text.split(new RegExp(`${URL_RE.source}|(@\\S+)`)).map((part, i) => {
        if (!part) return null;
        if (URL_RE.test(part) && part.startsWith('http')) {
          return (
            <Text key={i} style={styles.link} onPress={() => Linking.openURL(part)}>
              {part}
            </Text>
          );
        }
        return part.startsWith('@') ? (
          <Text key={i} style={styles.mention}>
            {part}
          </Text>
        ) : (
          part
        );
      })}
    </Text>
  );
}

function ApprovalBox({ m, approval }: { m: Message; approval: Approval | undefined }) {
  const [confirm, setConfirm] = useState<'approved' | 'rejected' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!approval) return null;
  const decided = approval.decision ?? (approval.state === 'pending' ? null : approval.state);

  if (decided) {
    const ok = decided === 'approved';
    return (
      <Text style={[styles.decision, { color: ok ? colors.success : colors.danger }]}>
        {ok ? '✓ 승인함' : '✕ 거절함'}
        {approval.state === 'consumed' ? ' · AI 확인' : ''}
      </Text>
    );
  }
  const decide = async (decision: 'approved' | 'rejected') => {
    setBusy(true);
    setError(null);
    try {
      await chatDecide({ roomId: ROOM_ID, messageId: m.id, decision, contentHash: approval.contentHash });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };
  return (
    <View style={styles.approvalRow}>
      {busy ? (
        <ActivityIndicator color={colors.primary} />
      ) : confirm ? (
        <>
          <Text style={styles.confirmText}>{confirm === 'approved' ? '승인할까요?' : '거절할까요?'}</Text>
          <Pressable style={[styles.smallBtn, { backgroundColor: confirm === 'approved' ? colors.success : colors.danger }]} onPress={() => decide(confirm)}>
            <Text style={styles.smallBtnText}>확인</Text>
          </Pressable>
          <Pressable style={[styles.smallBtn, { backgroundColor: colors.chipBg }]} onPress={() => setConfirm(null)}>
            <Text style={[styles.smallBtnText, { color: colors.text }]}>취소</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Pressable style={[styles.smallBtn, { backgroundColor: colors.success }]} onPress={() => setConfirm('approved')}>
            <Text style={styles.smallBtnText}>승인</Text>
          </Pressable>
          <Pressable style={[styles.smallBtn, { backgroundColor: colors.danger }]} onPress={() => setConfirm('rejected')}>
            <Text style={styles.smallBtnText}>거절</Text>
          </Pressable>
        </>
      )}
      {error && <Text style={styles.errorSmall}>{error}</Text>}
    </View>
  );
}

function Bubble({
  m,
  showName,
  replied,
  approval,
  onReply,
}: {
  m: Message;
  showName: boolean;
  replied: Message | undefined;
  approval: Approval | undefined;
  onReply: () => void;
}) {
  const mine = m.from === OWNER_ID;
  const isAction = m.kind === 'action_request';
  return (
    <View style={[styles.row, mine ? styles.rowMine : null, showName ? { marginTop: 10 } : null]}>
      {!mine && (
        <View style={[styles.avatar, { backgroundColor: showName ? agentColor(m.from) : 'transparent' }]}>
          {showName && <Text style={styles.avatarText}>{m.fromName.slice(0, 1)}</Text>}
        </View>
      )}
      <View style={[styles.col, mine ? { alignItems: 'flex-end' } : null]}>
        {!mine && showName && <Text style={styles.name}>{m.fromName}</Text>}
        <View style={[styles.bubbleLine, mine ? { flexDirection: 'row-reverse' } : null]}>
          <Pressable
            onLongPress={onReply}
            delayLongPress={300}
            style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleOther, isAction && styles.bubbleAction]}
          >
            {replied && (
              <View style={styles.quote}>
                <Text style={styles.quoteName}>{replied.from === OWNER_ID ? '나' : replied.fromName}에게 답장</Text>
                <Text style={styles.quoteText} numberOfLines={2}>
                  {replied.text}
                </Text>
              </View>
            )}
            {isAction && <Text style={styles.actionLabel}>🛠 행동 요청</Text>}
            <RichText text={m.text} style={styles.text} />
            {isAction && <ApprovalBox m={m} approval={approval} />}
          </Pressable>
          <Text style={styles.time}>{timeLabel(m.createdAt)}</Text>
        </View>
      </View>
    </View>
  );
}

function Composer({ replyTo, setReplyTo }: { replyTo: Message | null; setReplyTo: (m: Message | null) => void }) {
  const { agents } = useRoom();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 실패 후 같은 내용 재전송은 같은 id (서버가 중복 없이 처리), 내용이 바뀌면 새 id
  const pending = useRef<{ key: string; id: string } | null>(null);

  const mentions = mentionsFor(text, agents, replyTo?.from ?? null);
  const names = mentions.map((id) => agents.find((a) => a.id === id)?.displayName ?? id);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    const key = `${body}\u0000${replyTo?.id ?? ''}`;
    if (pending.current?.key !== key) pending.current = { key, id: newClientMessageId() };
    setSending(true);
    setError(null);
    try {
      await chatPost({ roomId: ROOM_ID, text: body, mentions, replyTo: replyTo?.id ?? null, clientMessageId: pending.current.id });
      pending.current = null;
      setText('');
      setReplyTo(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSending(false);
    }
  };

  const insert = (name: string) => setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}@${name} `);

  return (
    <View style={styles.composer}>
      {replyTo && (
        <View style={styles.replyBar}>
          <Text style={styles.replyBarText} numberOfLines={1}>
            ↪ {replyTo.from === OWNER_ID ? '나' : replyTo.fromName}: {replyTo.text}
          </Text>
          <Pressable onPress={() => setReplyTo(null)} hitSlop={10}>
            <Ionicons name="close" size={18} color={colors.textSecondary} />
          </Pressable>
        </View>
      )}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.chips}>
        {[{ id: ALL, displayName: ALL }, ...agents].map((a) => (
          <Pressable key={a.id} style={styles.chip} onPress={() => insert(a.displayName)}>
            <Text style={styles.chipText}>@{a.displayName}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={styles.inputRow}>
        <TextInput style={styles.input} multiline placeholder="메시지" value={text} onChangeText={setText} />
        <Pressable style={[styles.send, (!text.trim() || sending) && { opacity: 0.4 }]} onPress={send} disabled={!text.trim() || sending}>
          {sending ? <ActivityIndicator color="#fff" /> : <Ionicons name="send" size={18} color="#fff" />}
        </Pressable>
      </View>
      {error ? (
        <Text style={styles.errorSmall}>{error}</Text>
      ) : text.trim() ? (
        <Text style={styles.hint}>{names.length ? `받는 AI: ${names.join(', ')}` : '멘션 없음: AI에게 알림이 안 감'}</Text>
      ) : null}
    </View>
  );
}

export default function ChatScreen() {
  const { room, messages, approvals, agents, hasMore, loadMore, error } = useRoom();
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [menuFor, setMenuFor] = useState<Message | null>(null); // 길게 누른 메시지: 답장 / 텍스트 선택
  const [selectFor, setSelectFor] = useState<Message | null>(null);
  const byId = new Map(messages.map((m) => [m.id, m]));
  return (
    <SafeAreaView style={styles.flex} edges={['top']}>
      <View style={styles.header}>
        <UpdateTitle title={room?.name ?? 'AI 단톡방'} style={styles.headerTitle} />
        <Text style={styles.headerSub}>{agents.length + 1}명</Text>
      </View>
      {error && <Text style={styles.errorBar}>불러오기 실패: {error}</Text>}
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
          <FlatList
            style={styles.list}
            data={messages}
            inverted
            keyExtractor={(m) => m.id}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            onEndReached={hasMore ? loadMore : undefined}
            onEndReachedThreshold={0.3}
            contentContainerStyle={{ paddingVertical: 8 }}
            renderItem={({ item, index }) => (
              <Bubble
                m={item}
                showName={messages[index + 1]?.from !== item.from}
                replied={item.replyTo ? byId.get(item.replyTo) : undefined}
                approval={approvals.get(item.id)}
                onReply={() => setMenuFor(item)}
              />
            )}
            ListEmptyComponent={<Text style={styles.empty}>아직 메시지가 없음</Text>}
          />
        </TouchableWithoutFeedback>
        <Composer replyTo={replyTo} setReplyTo={setReplyTo} />
      </KeyboardAvoidingView>

      {/* 길게 누르기 메뉴. Android 뒤로가기는 onRequestClose로 메뉴만 닫음 */}
      <Modal visible={!!menuFor} transparent animationType="fade" onRequestClose={() => setMenuFor(null)}>
        <Pressable style={styles.overlay} onPress={() => setMenuFor(null)}>
          <View style={styles.menu}>
            <Text style={styles.menuPreview} numberOfLines={2}>
              {menuFor?.text}
            </Text>
            <Pressable
              style={styles.menuItem}
              onPress={() => {
                setReplyTo(menuFor);
                setMenuFor(null);
              }}
            >
              <Ionicons name="arrow-undo" size={18} color={colors.text} />
              <Text style={styles.menuText}>답장</Text>
            </Pressable>
            <Pressable
              style={styles.menuItem}
              onPress={() => {
                setSelectFor(menuFor);
                setMenuFor(null);
              }}
            >
              <Ionicons name="text" size={18} color={colors.text} />
              <Text style={styles.menuText}>텍스트 선택</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      {/* 텍스트 선택: 글자를 길게 눌러 원하는 만큼 끌어서 복사 */}
      <Modal visible={!!selectFor} animationType="slide" onRequestClose={() => setSelectFor(null)}>
        <SafeAreaView style={styles.flex}>
          <View style={styles.header}>
            <Text style={[styles.headerTitle, { flex: 1 }]}>텍스트 선택</Text>
            <Pressable onPress={() => setSelectFor(null)} hitSlop={10}>
              <Ionicons name="close" size={24} color={colors.text} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={{ padding: 16 }}>
            <Text selectable style={styles.selectText}>
              {selectFor?.text}
            </Text>
          </ScrollView>
          <Text style={styles.hint}>  글자를 길게 누른 뒤 끌어서 선택 → 복사</Text>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.card },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border },
  headerTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  headerSub: { fontSize: 13, color: colors.textSecondary },
  errorBar: { backgroundColor: '#FDECEA', color: colors.danger, padding: 8, fontSize: 12 },
  list: { flex: 1, backgroundColor: colors.chatBg },
  empty: { textAlign: 'center', color: '#fff', marginTop: 40, transform: [{ scaleY: -1 }] },
  row: { flexDirection: 'row', paddingHorizontal: 10, marginTop: 3 },
  rowMine: { justifyContent: 'flex-end' },
  avatar: { width: 36, height: 36, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginRight: 8 },
  avatarText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  col: { flexShrink: 1, maxWidth: '78%' },
  name: { fontSize: 12, color: colors.text, marginBottom: 3 },
  bubbleLine: { flexDirection: 'row', alignItems: 'flex-end', gap: 4 },
  bubble: { borderRadius: 14, paddingHorizontal: 11, paddingVertical: 8, flexShrink: 1 },
  bubbleMine: { backgroundColor: colors.mine },
  bubbleOther: { backgroundColor: '#fff' },
  bubbleAction: { borderWidth: 1.5, borderColor: colors.warning },
  text: { fontSize: 15, color: colors.text, lineHeight: 21 },
  mention: { color: colors.primary, fontWeight: '700' },
  link: { color: '#1A73E8', textDecorationLine: 'underline' },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 40 },
  menu: { backgroundColor: colors.card, borderRadius: 14, paddingVertical: 6 },
  menuPreview: { fontSize: 12, color: colors.textSecondary, paddingHorizontal: 16, paddingVertical: 8 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  menuText: { fontSize: 16, color: colors.text },
  selectText: { fontSize: 17, lineHeight: 26, color: colors.text },
  time: { fontSize: 10, color: '#555', marginBottom: 2 },
  quote: { borderLeftWidth: 3, borderColor: 'rgba(0,0,0,0.2)', paddingLeft: 7, marginBottom: 5 },
  quoteName: { fontSize: 11, fontWeight: '700', color: '#555' },
  quoteText: { fontSize: 12, color: '#666' },
  actionLabel: { fontSize: 12, fontWeight: '700', color: colors.warning, marginBottom: 3 },
  approvalRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 8 },
  confirmText: { fontSize: 13, color: colors.text, marginRight: 2 },
  smallBtn: { borderRadius: 6, paddingHorizontal: 14, paddingVertical: 7 },
  smallBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  decision: { marginTop: 6, fontSize: 13, fontWeight: '700' },
  composer: { borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 10, paddingBottom: 8 },
  replyBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8 },
  replyBarText: { flex: 1, fontSize: 12, color: colors.textSecondary },
  chips: { gap: 6, paddingVertical: 8 },
  chip: { backgroundColor: colors.chipBg, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  chipText: { fontSize: 13, color: colors.primary, fontWeight: '600' },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, maxHeight: 120, backgroundColor: colors.bg, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, fontSize: 15, color: colors.text },
  send: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  hint: { fontSize: 11, color: colors.textSecondary, marginTop: 4, marginLeft: 6 },
  errorSmall: { fontSize: 12, color: colors.danger, marginTop: 4, marginLeft: 6 },
});
