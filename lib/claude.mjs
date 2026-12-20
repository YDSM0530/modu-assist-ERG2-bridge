// claude -p 를 한 번 돌리고 답과 session_id 를 받아 온다.
// 도구 제한은 전부 여기서 명령줄 인자로 건다. 서버 쪽에서는 못 푼다.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname, delimiter, sep } from 'node:path'

// 윈도우에서 claude.cmd 는 node 가 shell 없이 못 띄운다(EINVAL).
// 그래서 .cmd 가 실제로 부르는 claude.exe 를 찾아서 그걸 직접 띄운다.
export function resolveClaudeCommand(command) {
  if (command.includes('/') || command.includes(sep)) return command
  if (process.platform !== 'win32') return command

  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    const exe = join(dir, `${command}.exe`)
    if (existsSync(exe)) return exe

    const cmd = join(dir, `${command}.cmd`)
    if (!existsSync(cmd)) continue
    // 셸 파일 안에 적힌 "%dp0%\...\claude.exe" 를 꺼낸다.
    const match = readFileSync(cmd, 'utf8').match(/"([^"]*\.exe)"/i)
    if (!match) continue
    const target = join(dir, match[1].replace(/%~?dp0%/gi, ''))
    if (existsSync(target)) return target
  }
  return command
}

export function buildSystemPrompt(profile) {
  const tools = profile.allow.join(', ')
  return [
    '너는 스마트 안경(Even Realities G2)에 대고 말하는 사용자에게 답하고 있다.',
    '안경 화면은 작고 글자만 나온다. 다음을 반드시 지켜라.',
    '',
    '- 한국어로 답한다.',
    '- 두세 문장 안에 끝낸다. 300자를 넘기지 마라.',
    '- 마크다운(**, #, -, 표, 코드블록)을 쓰지 마라. 줄글로만 답한다.',
    '- 인사말·서론·"알려드리겠습니다" 같은 군말 없이 답부터 말한다.',
    '- 되묻지 말고, 모르면 모른다고 한 문장으로 말한다.',
    '- 할 일을 추가하거나 일정을 넣었으면 무엇을 넣었는지 한 문장으로 확인해 준다.',
    '',
    '쓸 수 있는 도구는 아래가 전부다. 목록에 없는 도구는 호출해도 거부되니 시도하지 마라.',
    tools,
    '',
    '파일 읽기·쓰기, 명령 실행, 코드 수정은 할 수 없다. 요청받으면 "안경에서는 조회만 됩니다" 라고 답해라.',
  ].join('\n')
}

function buildArgs(cfg, sessionId) {
  const { profile } = cfg
  const args = [
    '-p',
    '--output-format', 'json',
    '--model', cfg.claude.model,
    '--tools', profile.builtinTools ?? '',
    '--permission-prompts', 'none',
    '--append-system-prompt', buildSystemPrompt(profile),
  ]
  // claude 백엔드는 쓰기 걸러내기(readOnly)를 못 하므로 * 패턴은 넘기지 않는다 → 그 도구들은 막힌다.
  const exactAllow = (profile.allow ?? []).filter(n => !n.endsWith('*'))
  if (exactAllow.length) args.push('--allowedTools', exactAllow.join(' '))
  if (profile.deny?.length) args.push('--disallowedTools', profile.deny.join(' '))
  if (sessionId) args.push('--resume', sessionId)
  return args
}

/**
 * @returns {Promise<{ok: boolean, text: string, sessionId: string|null, durationMs: number,
 *                     denials: object[], exitCode: number|null, timedOut: boolean, stderr: string}>}
 */
export function runClaude(cfg, prompt, sessionId) {
  const exe = resolveClaudeCommand(cfg.claude.command)
  const args = buildArgs(cfg, sessionId)
  const startedAt = Date.now()

  return new Promise(resolve => {
    let child
    try {
      child = spawn(exe, args, { cwd: cfg.claude.cwd, windowsHide: true })
    } catch (err) {
      return resolve({
        ok: false, text: '', sessionId: null, durationMs: 0, denials: [],
        exitCode: null, timedOut: false, stderr: `claude 를 띄우지 못했습니다: ${err.message}`,
      })
    }

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, cfg.claude.timeoutMs)

    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })

    const finish = payload => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ durationMs: Date.now() - startedAt, stderr: stderr.slice(-2000), ...payload })
    }

    child.on('error', err => finish({
      ok: false, text: '', sessionId: null, denials: [], exitCode: null, timedOut,
      stderr: `claude 실행 오류: ${err.message}`,
    }))

    child.on('close', exitCode => {
      if (timedOut) {
        return finish({ ok: false, text: '', sessionId: null, denials: [], exitCode, timedOut: true })
      }
      let parsed
      try {
        parsed = JSON.parse(stdout)
      } catch {
        return finish({
          ok: false, text: '', sessionId: null, denials: [], exitCode, timedOut: false,
          stderr: stderr.slice(-2000) || `claude 응답을 읽지 못했습니다: ${stdout.slice(0, 500)}`,
        })
      }
      const text = typeof parsed.result === 'string' ? parsed.result : ''
      finish({
        ok: exitCode === 0 && !parsed.is_error && text.trim().length > 0,
        text,
        sessionId: parsed.session_id ?? null,
        denials: parsed.permission_denials ?? [],
        exitCode,
        timedOut: false,
      })
    })

    // 프롬프트는 인자가 아니라 표준입력으로 넘긴다. 윈도우 인자 길이·따옴표 문제를 피한다.
    child.stdin.end(prompt, 'utf8')
  })
}
