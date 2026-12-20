// 도구 이름 하나를 보고 허락할지 정한다.
//
// - allow / deny 는 정확한 이름 또는 끝이 * 인 접두어 패턴("mcp__claude_ai_MyCompany__*").
// - readOnly.servers 에 적힌 접두어의 도구는, 이름을 _ 로 쪼갠 조각 중 하나라도
//   readOnly.writeWords 에 있으면 쓰기로 보고 거절한다. (예: purchase_order_create → create)
//   그래서 회사 시스템 같은 서버는 "*" 한 줄로 조회 도구를 통째로 열고, 쓰기만 걸러낼 수 있다.
//   새 조회 도구가 서버에 추가돼도 설정을 안 고쳐도 된다.
// - 거절이 허락보다 우선한다.

export const DEFAULT_WRITE_WORDS = [
  'create', 'update', 'delete', 'remove', 'set', 'save', 'sync', 'apply', 'dispatch',
  'publish', 'confirm', 'toggle', 'refresh', 'reject', 'reopen', 'write', 'edit', 'mark',
  'recalculate', 'link', 'unlink', 'add', 'patch', 'upload', 'bulk', 'outcome', 'match',
  'send', 'archive', 'cancel', 'complete', 'assign', 'move', 'import', 'run', 'kill',
]

const isPattern = s => s.endsWith('*')

function matcher(list) {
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

  return {
    isAllowed: name => !denied(name) && !isWrite(name) && allowed(name),
    isWrite,
  }
}
