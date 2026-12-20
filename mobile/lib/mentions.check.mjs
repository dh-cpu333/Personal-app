// node --experimental-strip-types lib/mentions.check.mjs
import assert from 'node:assert/strict';
import { mentionsFor } from './mentions.ts';

const agents = [
  { id: 'muse', displayName: '뮤즈' },
  { id: 'duet', displayName: 'Duet' },
  { id: 'ari', displayName: '아리' },
];
assert.deepEqual(mentionsFor('@뮤즈 안녕', agents, null), ['muse']);
assert.deepEqual(mentionsFor('@duet 이거 봐줘 @아리', agents, null), ['duet', 'ari']);
assert.deepEqual(mentionsFor('@모두 회의', agents, null), ['muse', 'duet', 'ari']);
assert.deepEqual(mentionsFor('그냥 메모', agents, null), []);
assert.deepEqual(mentionsFor('고마워', agents, 'muse'), ['muse']); // AI 메시지에 답장 → 그 AI에게
assert.deepEqual(mentionsFor('고마워', agents, 'owner'), []); // 내 메시지에 답장 → 멘션 없음
console.log('mentions ok');
