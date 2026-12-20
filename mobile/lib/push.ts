import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { registerOwnerDevice } from './firebase';

// 앱을 보고 있을 때도 알림을 띄움
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

/** 알림 권한 → FCM 기기 토큰 → 서버 등록. 서버(notifyOwner)가 FCM으로 직접 보냄 (channelId 'default') */
export async function registerPush(): Promise<string> {
  if (!Device.isDevice) return '에뮬레이터라 푸시 등록 생략';
  await Notifications.setNotificationChannelAsync('default', { name: 'AI 메시지', importance: Notifications.AndroidImportance.HIGH });
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
  if (status !== 'granted') return '알림 권한 없음';
  const { data } = await Notifications.getDevicePushTokenAsync();
  await registerOwnerDevice({ token: String(data), platform: 'android' });
  return 'ok';
}

/** 토큰이 바뀌면 다시 등록 */
export function watchPushToken(): () => void {
  const sub = Notifications.addPushTokenListener(({ data }) => {
    registerOwnerDevice({ token: String(data), platform: 'android' }).catch(() => {});
  });
  return () => sub.remove();
}
