export const ALL = '모두';

interface Named {
  id: string;
  displayName: string;
}

/** 본문에서 @이름 / @id / @모두 를 찾아 멘션할 에이전트 id 목록으로. 답장 대상이 에이전트면 그 에이전트도 포함 */
export function mentionsFor(text: string, agents: Named[], replyFrom: string | null): string[] {
  const set = new Set<string>();
  const all = text.includes(`@${ALL}`);
  for (const a of agents) {
    if (all || text.includes(`@${a.displayName}`) || text.includes(`@${a.id}`)) set.add(a.id);
  }
  if (replyFrom && agents.some((a) => a.id === replyFrom)) set.add(replyFrom);
  return [...set];
}
