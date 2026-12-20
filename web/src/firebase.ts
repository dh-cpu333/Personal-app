import { initializeApp, type FirebaseOptions } from 'firebase/app';
import { browserLocalPersistence, connectAuthEmulator, initializeAuth, type Auth } from 'firebase/auth';
import { connectFunctionsEmulator, getFunctions, type Functions } from 'firebase/functions';

const REGION = 'asia-northeast3';
const isEmulator = import.meta.env.VITE_EMULATOR === '1';

export interface FirebaseHandles {
  auth: Auth;
  functions: Functions;
}

async function loadConfig(): Promise<FirebaseOptions> {
  if (isEmulator) {
    return { apiKey: 'demo-key', authDomain: 'localhost', projectId: import.meta.env.VITE_PROJECT_ID };
  }
  // Firebase Hosting이 자동 제공하는 웹 앱 설정
  const res = await fetch('/__/firebase/init.json');
  if (!res.ok) throw new Error(`Firebase 설정을 불러오지 못함 (${res.status})`);
  return res.json();
}

export async function initFirebase(): Promise<FirebaseHandles> {
  const app = initializeApp(await loadConfig());
  // 로그인 유지(browserLocalPersistence). 에뮬레이터 연결은 어떤 auth 동작보다 먼저
  const auth = initializeAuth(app, { persistence: browserLocalPersistence });
  const functions = getFunctions(app, REGION);
  if (isEmulator) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  }
  return { auth, functions };
}
