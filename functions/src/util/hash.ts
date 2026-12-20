import { createHash, timingSafeEqual } from 'node:crypto';

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** 승인 대상 내용 해시: 방·메시지·요청자·원문에 묶임 */
export function approvalContentHash(roomId: string, messageId: string, from: string, text: string): string {
  return sha256Hex(JSON.stringify(['approval/v1', roomId, messageId, from, text]));
}

/** 멱등성 충돌 판별용: 같은 client_message_id로 다른 내용을 보냈는지 */
export function payloadHash(p: {
  roomId: string;
  text: string;
  mentions: string[];
  replyTo: string | null;
  kind: string;
}): string {
  return sha256Hex(JSON.stringify(['post/v1', p.roomId, p.text, [...p.mentions].sort(), p.replyTo, p.kind]));
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && ab.length > 0 && timingSafeEqual(ab, bb);
}
