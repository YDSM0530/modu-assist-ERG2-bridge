// 안경 에이전트 작업 폴더의 .claude/settings.json 에 "항상 물어보기(ask)" 와 "금지(deny)" 를 적는다.
//
// 왜 필요한가:
//   Claude Code 는 PC 전체 설정(~/.claude/settings.json)의 허용(allow)도 같이 읽는다.
//   거기서 Bash·Write 같은 걸 허용해 두었으면 승인 요청이 아예 안 생겨서, 브리지가 막을 틈이 없다.
//   그런데 우선순위가 금지 > 물어보기 > 허용 이라, 작업 폴더에 ask·deny 를 적으면
//   전체 설정에서 무엇을 허용했든 안경 에이전트는 반드시 승인 요청을 띄우거나 막힌다.
//   (2026-12-20 Claude Code 2.1.352 + Paseo 에서 확인: 전체 허용된 Bash·MCP 도구가 ask 로 승인 대기에 걸림)
//
// 승인 요청이 생기면 브리지가 처리한다(lib/paseo.mjs): 바로 허용 목록이면 허락, 아니면 앱에 물어본다.
// 이 파일은 브리지가 켤 때마다 통째로 다시 쓴다. 손으로 고치지 말고 config.json 의 guard 를 고친다.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

// 부작용이 있거나 파일 내용을 볼 수 있는 Claude Code 내장 도구 + 모든 MCP 도구.
// 여기 없는 내장 도구(ToolSearch·TodoWrite 등)는 해가 없어서 그냥 둔다.
export const DEFAULT_ASK = [
  'Bash', 'PowerShell', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit',
  'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch',
  'Task', 'Agent', 'SendMessage', 'Workflow',
  'CronCreate', 'CronDelete', 'ScheduleWakeup', 'RemoteTrigger', 'Monitor',
  'EnterWorktree', 'SendToProject', 'SendToProjectContext',
  'mcp__*',
]

// 허락받아도 안 되는 것: 비밀 파일 읽기, 다른 세션의 승인을 AI 가 대신 누르기, 되묻기(안경에서 답할 수 없음).
// Read 규칙은 Grep·Glob 같은 다른 읽기 도구에도 적용된다.
export const DEFAULT_DENY = [
  'Read(//**/.env)', 'Read(//**/.env.*)', 'Read(//**/*.key)', 'Read(//**/*.pem)',
  'Read(//**/id_rsa*)', 'Read(//**/id_ed25519*)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)',
  'Read(~/.claude/.credentials.json)', 'Read(//**/.git-credentials)',
  'mcp__paseo__respond_to_permission',
  'AskUserQuestion',
]

/** C:\a\b → //c/a/b,  /Users/x → //Users/x  (Claude Code 권한 규칙의 절대 경로 표기) */
export function absRulePath(p) {
  let s = resolve(p).replace(/\\/g, '/')
  s = s.replace(/^([A-Za-z]):/, (_m, d) => '/' + d.toLowerCase())
  return '/' + s
}

export function buildGuard(cfg, bridgeRoot) {
  const g = cfg.guard ?? {}
  const deny = [
    ...DEFAULT_DENY,
    // 브리지 설정(토큰이 들어 있음)과 기록
    `Read(${absRulePath(join(bridgeRoot, 'config.json'))})`,
    `Read(${absRulePath(join(bridgeRoot, 'logs'))}/**)`,
    ...(g.deny ?? []),
  ]
  const ask = [...DEFAULT_ASK, ...(g.ask ?? [])]
  return { ask: [...new Set(ask)], deny: [...new Set(deny)] }
}

/** 작업 폴더 하나에 적는다. 다른 키(permissions 밖)는 그대로 둔다. */
export function writeGuard(cwd, guard) {
  if (!cwd) return
  const dir = join(cwd, '.claude')
  const file = join(dir, 'settings.json')
  let st = {}
  try { st = JSON.parse(readFileSync(file, 'utf8')) } catch { /* 없으면 새로 */ }
  // 예전 판이 적어 두던 allow(한 번 허락한 도구 기억)는 지운다. ask 가 allow 보다 우선이라 효과도 없다.
  st.permissions = { ask: guard.ask, deny: guard.deny }
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, JSON.stringify(st, null, 2) + '\n')
}
