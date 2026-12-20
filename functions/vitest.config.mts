import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // 모든 테스트가 같은 Firestore 에뮬레이터를 공유하므로 파일 단위 병렬 실행 금지
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
