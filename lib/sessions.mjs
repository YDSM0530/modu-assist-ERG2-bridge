// Even 앱은 "지금 한 말" 하나만 보낸다. 대화 번호도 안 준다(공식 문서 확인).
// 그래서 이어서 묻기는 이쪽에서 session_id 를 들고 있어야 된다.
// 키는 Even 이 보내는 x-openclaw-agent-id 헤더(기본 "main")를 쓴다.

// 헤더 값은 요청마다 마음대로 바꿀 수 있다. 새 값마다 대화(=paseo 에이전트)를 새로 만들면
// 그것만으로 사용량을 태울 수 있으니, 모양을 좁히고 개수를 묶는다. 넘치면 main 을 같이 쓴다.
const MAX_SESSIONS = 8
const KEY_RE = /^[A-Za-z0-9_.-]{1,40}$/

export function createSessions(cfg) {
  /** @type {Map<string, {sessionId: string|null, lastUsed: number, busy: boolean}>} */
  const byAgent = new Map()

  const get = rawKey => {
    let agentId = KEY_RE.test(String(rawKey ?? '')) ? String(rawKey) : 'main'
    if (!byAgent.has(agentId) && byAgent.size >= MAX_SESSIONS) agentId = 'main'
    let entry = byAgent.get(agentId)
    if (!entry) {
      entry = { sessionId: null, lastUsed: 0, busy: false }
      byAgent.set(agentId, entry)
    }
    // 오래 쉬었으면 새 대화로 시작한다. 안 그러면 어제 얘기를 이어서 한다.
    if (entry.sessionId && Date.now() - entry.lastUsed > cfg.session.idleMs) {
      entry.sessionId = null
    }
    return entry
  }

  return {
    get,
    reset(agentId) {
      const entry = get(agentId)
      entry.sessionId = null
      return entry
    },
    /** 사용자가 "새 대화" 같은 말로 직접 초기화를 요청했는지 */
    isResetPhrase(text) {
      const normalized = text.trim().toLowerCase().replace(/[.!?]+$/, '')
      return cfg.session.resetPhrases.some(p => normalized === p.toLowerCase())
    },
  }
}
