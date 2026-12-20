// 사람에게 물어볼 승인 요청을 모아 두는 곳.
//
// 안경 에이전트가 바로 허용 목록에 없는 도구를 쓰려고 하면 lib/paseo.mjs 가 여기에 넣고 기다린다.
// modu Assist 앱이 GET /assist/v1/approvals 로 목록을 받아 안경에 띄우고,
// 사용자가 말("허락"/"취소")이나 터치로 고르면 POST /assist/v1/approvals/:id 로 답을 보낸다.
// 정해진 시간 안에 답이 없으면 거절한다.
//
// 무거운 도구(approvals.requireCode)는 화면에 숫자 하나를 띄우고, 그 숫자까지 받아야 허락한다.
// 옆 사람 목소리나 잘못 알아들은 "허락" 한마디로 통과하지 않게 하려는 것이다.
// 숫자는 비밀이 아니다(토큰을 가진 앱에 그대로 보낸다). "화면을 보고 말했다"는 확인용이다.

import { randomInt, randomUUID } from 'node:crypto'
import { matcher } from './toolgate.mjs'

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

// 도구가 받는 값 중 사람이 판단할 때 볼 것들. 앞에 있을수록 먼저 보여 준다.
const KEY_FIELDS = ['command', 'file_path', 'filePath', 'path', 'url', 'query', 'pattern', 'prompt', 'description', 'title', 'name', 'text', 'content']

/** 안경 한 화면에 들어갈 만큼 "무엇을 하려는지" 를 줄인다. 도구를 몰라도 동작한다. */
export function summarize(permit) {
  const input = permit?.input && typeof permit.input === 'object' ? permit.input : null
  const parts = []
  if (input) {
    const keys = [...KEY_FIELDS.filter(k => k in input), ...Object.keys(input).filter(k => !KEY_FIELDS.includes(k))]
    for (const k of keys.slice(0, 6)) {
      const v = input[k]
      if (v === undefined || v === null || v === '') continue
      const shown = typeof v === 'string' ? v : JSON.stringify(v)
      parts.push(`${k}: ${clip(shown, k === 'command' ? 200 : 80)}`)
    }
  }
  // paseo 는 description 에 "-" 같은 빈 값을 넣어 보내기도 한다
  const meaningful = s => (s && String(s).trim() !== '-' ? s : '')
  const head = clip(meaningful(permit?.title) || meaningful(permit?.description) || '', 120)
  return { head, detail: clip(parts.join(' · ') || permit?.detail || '', 400) }
}

/** mcp__claude_ai_Ticktick__create_task → "Ticktick · create_task" */
export function toolLabel(name) {
  const m = /^mcp__(.+?)__(.+)$/.exec(name ?? '')
  if (!m) return name ?? '?'
  return `${m[1].replace(/^claude_ai_/, '')} · ${m[2]}`
}

export function createApprovals(cfg, log) {
  const a = cfg.approvals
  const needCode = matcher(a.requireCode ?? [])
  /** @type {Map<string, any>} */
  const items = new Map()

  function finish(item, decision, by) {
    if (!items.has(item.id)) return
    items.delete(item.id)
    clearTimeout(item.timer)
    log?.info(decision === 'allow' ? 'approval.allow' : 'approval.deny', {
      approvalId: item.id, tool: item.tool, by, summary: `${decision === 'allow' ? '허락' : '거절'}(${by}) ${item.tool}`,
    })
    item.resolve(decision)
  }

  /**
   * 사람에게 물어보고 'allow' | 'deny' 를 돌려준다.
   * @param {{agentId: string, permit: any, source?: string}} req
   */
  function request({ agentId, permit, source = 'glasses' }) {
    return new Promise(resolve => {
      const id = randomUUID()
      const tool = permit?.name ?? 'unknown'
      const { head, detail } = summarize(permit)
      const item = {
        id, agentId, source, tool, label: toolLabel(tool), head, detail,
        code: needCode(tool) ? String(randomInt(1, 10)) : null,
        createdAt: Date.now(), expiresAt: Date.now() + a.timeoutMs, resolve, timer: null,
      }
      item.timer = setTimeout(() => finish(item, 'deny', 'timeout'), a.timeoutMs)
      items.set(id, item)
      log?.info('approval.ask', { approvalId: id, agentId, tool, head, detail, summary: `허락 요청 ${tool}` })
    })
  }

  /** 앱에 보여 줄 목록. 오래된 것부터. */
  function list() {
    return [...items.values()]
      .sort((x, y) => x.createdAt - y.createdAt)
      .map(({ id, source, tool, label, head, detail, code, createdAt, expiresAt }) =>
        ({ id, source, tool, label, head, detail, code, createdAt, expiresAt }))
  }

  /** 앱이 보낸 답. code 가 걸린 요청은 숫자가 맞아야 허락된다(거절은 숫자 없이 된다). */
  function decide(id, decision, code) {
    const item = items.get(id)
    if (!item) return { ok: false, status: 404, error: '없거나 이미 끝난 요청입니다' }
    if (decision !== 'allow' && decision !== 'deny') return { ok: false, status: 400, error: 'decision 은 allow 또는 deny' }
    if (decision === 'allow' && item.code && String(code ?? '').trim() !== item.code) {
      return { ok: false, status: 409, error: '확인 숫자가 맞지 않습니다' }
    }
    finish(item, decision, 'user')
    return { ok: true }
  }

  /** 질문이 끝났거나 에이전트가 바뀌어 더 기다릴 필요가 없을 때 */
  function cancelFor(agentId) {
    for (const item of [...items.values()]) if (item.agentId === agentId) finish(item, 'deny', 'cancel')
  }

  return { enabled: a.enabled, request, list, decide, cancelFor }
}
