// 도구 이름 하나를 보고 셋 중 하나로 정한다.
//
//   'allow' — 바로 허락. 프로파일의 allow(=바로 허용 목록)에 있는 것
//   'ask'   — 사용자에게 물어본다(안경에서 말·터치로 허락). 목록에 없는 건 전부 여기
//   'deny'  — 허락받아도 안 됨. 프로파일의 deny
//
// - allow / deny 는 정확한 이름 또는 끝이 * 인 접두어 패턴("mcp__claude_ai_MyCompany__*").
// - readOnly.servers 에 적힌 접두어의 도구는, 이름을 _ 로 쪼갠 조각 중 하나라도
//   readOnly.writeWords 에 있으면 쓰기로 보고 바로 허락하지 않는다(물어본다).
//   그래서 회사 시스템 같은 서버는 "*" 한 줄로 조회 도구를 통째로 열고, 쓰기만 묻게 할 수 있다.
// - 우선순위: 금지 > 쓰기 단어(물어보기) > 바로 허용 > 물어보기.
//   모르는 도구는 언제나 물어본다. 사람마다 연결한 도구가 달라도 설정을 안 고쳐도 된다.

export const DEFAULT_WRITE_WORDS = [
  'create', 'update', 'delete', 'remove', 'set', 'save', 'sync', 'apply', 'dispatch',
  'publish', 'confirm', 'toggle', 'refresh', 'reject', 'reopen', 'write', 'edit', 'mark',
  'recalculate', 'link', 'unlink', 'add', 'patch', 'upload', 'bulk', 'outcome', 'match',
  'send', 'archive', 'cancel', 'complete', 'assign', 'move', 'import', 'run', 'kill',
]

const isPattern = s => s.endsWith('*')

export function matcher(list = []) {
  const exact = new Set(list.filter(s => !isPattern(s)))
  const prefixes = list.filter(isPattern).map(s => s.slice(0, -1))
  return name => exact.has(name) || prefixes.some(p => name.startsWith(p))
}

export function makeGate({ allow = [], deny = [], readOnly = {} } = {}) {
  const allowed = matcher(allow)
  const denied = matcher(deny)
  const roServers = readOnly.servers ?? []
  const writeWords = new Set(readOnly.writeWords ?? DEFAULT_WRITE_WORDS)

  function isWrite(name) {
    const server = roServers.find(p => name.startsWith(p))
    if (!server) return false
    return name.slice(server.length).split('_').some(w => writeWords.has(w.toLowerCase()))
  }

  /** @returns {'allow'|'ask'|'deny'} */
  function decide(name) {
    if (denied(name)) return 'deny'
    if (isWrite(name)) return 'ask'
    if (allowed(name)) return 'allow'
    return 'ask'
  }

  return { decide, isWrite }
}
