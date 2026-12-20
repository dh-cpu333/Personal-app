// masterNote·MoneyNote와 같은 팔레트
export const colors = {
  bg: '#F7F7FA',
  chatBg: '#B2C7D9',
  card: '#FFFFFF',
  text: '#1C1C1E',
  textSecondary: '#8A8A8E',
  border: '#E5E5EA',
  primary: '#4A6FA5',
  primaryLight: '#DCE6F5',
  danger: '#E0553F',
  success: '#3FA46A',
  warning: '#E8A33D',
  mine: '#FEE500',
  chipBg: '#EFEFF3',
};

const agentPalette = ['#8E6BBF', '#3FA46A', '#E0553F', '#3BB3C4', '#E8A33D', '#D96C9E', '#4A6FA5'];
/** 에이전트마다 고정 색 */
export function agentColor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return agentPalette[Math.abs(h) % agentPalette.length];
}

export function timeLabel(ms: number | null): string {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const hm = `${d.getHours() < 12 ? '오전' : '오후'} ${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export function agoLabel(ms: number | null, now: number): string {
  if (!ms) return '기록 없음';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}
