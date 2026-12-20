import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApp, getApps, initializeApp } from 'firebase/app';
// @ts-ignore - getReactNativePersistence는 RN 빌드에만 있고 타입 선언이 빠져 있음 (firebase-js-sdk#9316)
import { getAuth, getReactNativePersistence, initializeAuth, type Auth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';

// 웹 앱 aimerge-web 설정 (공개값)
const app = getApps().length
  ? getApp()
  : initializeApp({
      apiKey: 'AIzaSyDhBfu9bcLBFtYMnz5xb71nCxD0zvJsP5w',
      authDomain: 'aimerge-dh.firebaseapp.com',
      projectId: 'aimerge-dh',
      storageBucket: 'aimerge-dh.firebasestorage.app',
      messagingSenderId: '80220842915',
      appId: '1:80220842915:web:527486916c92a905df8816',
    });

let auth: Auth;
try {
  auth = initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) });
} catch {
  auth = getAuth(app); // Fast Refresh로 두 번 초기화될 때
}
export { auth };
export const db = getFirestore(app);
const functions = getFunctions(app, 'asia-northeast3');

export const OWNER_ID = 'owner';

export interface PostInput {
  roomId: string;
  text: string;
  mentions: string[];
  replyTo: string | null;
  clientMessageId: string;
}
export const chatPost = httpsCallable<PostInput, { messageId: string; seq: number }>(functions, 'chatPost');
export const roomCreate = httpsCallable<{ name: string }, { roomId: string }>(functions, 'roomCreate');
export const registerOwnerDevice = httpsCallable<{ token: string; platform: string }, { ok: boolean }>(functions, 'registerOwnerDevice');
export const chatDecide =httpsCallable<
  { roomId: string; messageId: string; decision: 'approved' | 'rejected'; contentHash: string },
  { decision: string }
>(functions, 'chatDecide');

/** callable 오류를 사람이 읽을 문장으로 */
export function describeError(err: unknown): string {
  const e = err as { code?: string; message?: string; details?: { code?: string } };
  const code = e.details?.code ?? e.code;
  const known: Record<string, string> = {
    DEPTH_LIMIT: 'AI끼리 대화가 너무 길어짐. 사람 메시지가 있어야 이어짐',
    AGENT_RUN_LIMIT: 'AI 연속 메시지 상한에 걸림',
    RATE_LIMIT: '시간당 전송 상한에 걸림',
    'functions/unavailable': '서버 연결 실패. 다시 전송하면 중복 없이 처리됨',
    'functions/internal': '서버 오류. 다시 전송하면 중복 없이 처리됨',
    'auth/invalid-credential': '이메일 또는 비밀번호가 틀림',
    'auth/network-request-failed': '네트워크 연결 실패',
  };
  return (code && known[code]) || `${e.message ?? String(err)}${code ? ` (${code})` : ''}`;
}

export function newClientMessageId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}
