import type { Firestore } from 'firebase-admin/firestore';
import { ID_PATTERNS } from '../config';
import { TOKEN_PREFIX } from '../domain/admin';
import { paths } from '../firestore';
import type { AgentDoc, AgentSecretDoc } from '../types';
import { safeEqualHex, sha256Hex } from '../util/hash';

export interface AgentPrincipal {
  agentId: string;
  displayName: string;
}

/** 토큰 형식: aic_<agentId>.<base64url secret 32B>. 실패 사유는 호출자에게 구분해서 알리지 않음 */
export async function verifyBearer(db: Firestore, authorization: string | undefined): Promise<AgentPrincipal | null> {
  if (!authorization) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  if (!m) return null;
  const token = m[1];
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const body = token.slice(TOKEN_PREFIX.length);
  const dot = body.indexOf('.');
  if (dot <= 0) return null;
  const agentId = body.slice(0, dot);
  const secret = body.slice(dot + 1);
  if (!ID_PATTERNS.agentId.test(agentId) || secret.length < 32 || secret.length > 128) return null;

  const [agentSnap, secretSnap] = await db.getAll(db.doc(paths.agent(agentId)), db.doc(paths.agentSecret(agentId)));
  if (!agentSnap.exists || !secretSnap.exists) return null;
  const agent = agentSnap.data() as AgentDoc;
  const sec = secretSnap.data() as AgentSecretDoc;
  if (agent.role !== 'agent_mcp' || agent.disabled || !sec.tokenHash) return null;
  if (!safeEqualHex(sha256Hex(secret), sec.tokenHash)) return null;
  return { agentId, displayName: agent.displayName };
}
