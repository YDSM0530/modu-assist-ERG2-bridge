// Paseo 데몬에 말을 건다.
//
// claude -p 를 직접 부르는 것과 뭐가 다른가:
//   - 지금 돌고 있는 진짜 작업들을 볼 수 있다 (paseo ls)
//   - 같은 세션에 이어서 말을 걸 수 있다 (paseo send)
//   - 나중에 다른 AI(Codex·Muse 등)를 깔면 --provider 로 그대로 쓸 수 있다
//
// 도구 제한: 작업 폴더의 ask 규칙(lib/guard.mjs)으로 모든 도구가 승인 요청이 되고,
// 브리지가 바로 허용·금지·사람에게 묻기로 나눠 처리한다(settlePermissions).

import { makeGate } from './toolgate.mjs'
import { platform } from './platform/index.mjs'
import { existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir, homedir } from 'node:os'

const KNOWN_PATHS = platform.paseoCandidates()

// 에이전트를 만들 때 심는 첫 프롬프트.
// paseo run 은 --prompt-file 이 없어서 이 글이 cmd.exe 인자로 가므로 반드시 아스키여야 한다.
// 전에 "ready" 한 단어만 넣었더니 에이전트가 뭘 할지 되물으며(AskUserQuestion) 멈춰 버렸다.
// 그래서 "되묻지 마라 / 도구 쓰지 마라 / OK 만 답해라" 를 분명히 적는다.
// 안경용 규칙(한국어·짧게·되묻지 않기)은 paseo.cwd 의 CLAUDE.md 에 있고 클로드가 매번 읽는다.
// 여기는 Paseo 가 첫 메시지를 꼭 요구해서 보내는 인사 한 줄이다. cmd 인자로 가므로 아스키만.
const SEED_PROMPT = 'Even G2 glasses session start. Do not use tools. Reply with exactly: OK'

export function resolvePaseoCommand(configured) {
  if (configured && existsSync(configured)) return configured
  return KNOWN_PATHS.find(p => p && existsSync(p)) ?? null
}

// 운영체제별 실행 방법은 platform/ 에 있다(윈도우는 cmd.exe 를 거친다).
// 한국어가 들어가는 프롬프트는 인자로 넘기지 않고 --prompt-file 로만 넘긴다(인코딩 사고 방지).
function runCli(cmdPath, args, timeoutMs) {
  return new Promise(resolve => {
    // PASEO_AGENT_ID 가 있으면 paseo 가 "에이전트가 보낸 것"으로 처리한다(steer 기본값, 보낸이 표시도 달라짐).
    // 브리지는 언제나 사람 입장이어야 하므로 그 표시를 지우고 띄운다.
    // 브리지를 다른 에이전트 안에서 띄웠을 때 생기는 문제라, 지워 두지 않으면 재현이 어렵다.
    const env = { ...process.env }
    delete env.PASEO_AGENT_ID
    delete env.PASEO_SERVER_ID
    // 다른 에이전트 안에서 브리지를 띄우면 그 작업 폴더가 기본값으로 붙어 --cwd 가 무시된다.
    delete env.PASEO_WORKSPACE_ID
    delete env.PASEO_AGENT_CWD

    let child
    try {
      child = platform.spawnCli(cmdPath, args, { env })
    } catch (err) {
      return resolve({ ok: false, timedOut: false, stderr: err.message })
    }
    let timedOut = false

    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)

    // 조각마다 문자열로 바꾸면 조각 경계에 걸린 한글이 깨진다. 바이트로 모았다가 끝에 한 번에 바꾼다.
    const outParts = []
    const errParts = []
    child.stdout.on('data', c => { outParts.push(c) })
    child.stderr.on('data', c => { errParts.push(c) })
    child.on('error', err => {
      clearTimeout(timer)
      resolve({ ok: false, timedOut, stderr: `paseo 실행 오류: ${err.message}` })
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (timedOut) return resolve({ ok: false, timedOut: true, stderr: '시간 초과' })
      const stdout = Buffer.concat(outParts).toString('utf8')
      const stderr = Buffer.concat(errParts).toString('utf8')
      let json = null
      try { json = JSON.parse(stdout) } catch { /* JSON 이 아닐 수도 있다 */ }
      resolve({ ok: code === 0, timedOut: false, code, json, stdout, stderr: stderr.slice(-1000) })
    })
    child.stdin.end()
  })
}

// paseo 에 넘기는 id 는 cmd.exe 를 거치므로 글자를 좁혀 둔다(lib/platform/win.mjs 참고).
const isSafeId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)

export function createPaseo(cfg, log, approvals = null) {
  const cmdPath = resolvePaseoCommand(cfg.paseo.command)
  const timeout = cfg.paseo.cliTimeoutMs

  async function cli(args, timeoutMs = timeout) {
    if (!cmdPath) return { ok: false, stderr: 'paseo 를 찾지 못했습니다. config 의 paseo.command 에 paseo.cmd 경로를 적으세요.' }
    return runCli(cmdPath, args, timeoutMs)
  }

  /** 지금 호스트에 있는 에이전트 목록 */
  async function listAgents() {
    const res = await cli(['ls', '--json'])
    if (!res.ok || !Array.isArray(res.json)) return null
    return res.json
  }

  /** "지금 뭐 돌고 있어?" 에 즉시 답할 한 문단. AI 를 안 부르므로 1초 안에 끝난다. */
  async function statusSummary() {
    const agents = await listAgents()
    if (!agents) return null

    // 안경용 에이전트 자신은 현황에서 뺀다. 안 빼면 물어볼 때마다 "1개 돌고 있어요: 안경" 이 나온다.
    const live = agents.filter(a => !a.archivedAt && !a.background && a.name !== cfg.paseo.title)
    const running = live.filter(a => a.status === 'running')
    const waiting = live.filter(a => (a.waitingOn ?? 0) > 0)

    if (live.length === 0) return '돌고 있는 작업이 없어요.'

    const parts = []
    if (running.length === 0) parts.push('지금 돌고 있는 작업은 없어요.')
    else {
      const titles = running.slice(0, 3).map(a => shortTitle(a.name)).join(', ')
      const more = running.length > 3 ? ` 외 ${running.length - 3}개` : ''
      parts.push(`${running.length}개 돌고 있어요: ${titles}${more}.`)
    }
    if (waiting.length > 0) {
      parts.push(`승인 기다리는 작업이 ${waiting.length}개 있어요: ${shortTitle(waiting[0].name)}.`)
    }
    parts.push(`전체 ${live.length}개 중 쉬는 중 ${live.filter(a => a.status === 'idle').length}개.`)
    return parts.join(' ')
  }

  // ── 안경 대화는 항상 한 워크스페이스로 ─────────────────────────────────
  // --cwd 만 주면 Paseo 가 같은 폴더에 워크스페이스를 새로 만들거나, 브리지를 다른 에이전트
  // 안에서 띄운 경우 그 에이전트의 워크스페이스로 빨려 들어간다. 그래서 워크스페이스를
  // 직접 골라(--workspace) 넘기고, 만든 뒤에도 제자리인지 확인한다.
  // Paseo 는 홈 폴더를 ~ 로 줄여서 돌려준다. 비교 전에 풀어 준다.
  const norm = p => String(p ?? '').replace(/^~(?=[\\/]|$)/, homedir()).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  let workspaceId = cfg.paseo.workspaceId || null

  async function ensureWorkspace() {
    if (workspaceId) return workspaceId
    if (!cfg.paseo.cwd) return null
    const want = norm(cfg.paseo.cwd)
    const res = await cli(['workspace', 'ls', '--json'])
    const list = Array.isArray(res.json) ? res.json.filter(w => norm(w.cwd) === want) : []
    // 같은 폴더에 여러 개면 이름이 맞는 것 → 없으면 첫 번째
    const hit = list.find(w => w.name === cfg.paseo.workspaceName) ?? list[0]
    if (hit) {
      workspaceId = hit.workspaceId
    } else {
      const made = await cli(['workspace', 'create', '--json', '--isolation', 'local',
        '--path', cfg.paseo.cwd, '--title', cfg.paseo.workspaceName], 60000)
      workspaceId = made.json?.workspaceId ?? made.json?.id ?? made.json?.workspace?.id ?? null
      if (!workspaceId) {
        log?.error('paseo.workspace_failed', { message: made.stderr || made.stdout?.slice(0, 300) })
        return null
      }
      log?.info('paseo.workspace_created', { workspaceId, summary: `워크스페이스 생성 ${cfg.paseo.workspaceName}` })
    }
    return workspaceId
  }

  /** 에이전트가 안경 워크스페이스에 있는지 */
  function inPlace(agent) {
    if (!agent) return false
    if (workspaceId && agent.workspaceId && agent.workspaceId !== workspaceId) return false
    if (workspaceId && agent.workspaceId === workspaceId) return true
    if (cfg.paseo.cwd && agent.cwd && norm(agent.cwd) !== norm(cfg.paseo.cwd)) return false
    return true
  }

  /** 안경 전용 에이전트를 확보한다. 없으면 하나 만든다. */
  async function ensureAgent(state) {
    if (state.agentId) {
      const agents = await listAgents()
      // 목록에 아직 살아 있으면 그대로 쓴다.
      if (agents?.some(a => a.id === state.agentId && !a.archivedAt && inPlace(a))) return state.agentId
      state.agentId = null
    }
    if (cfg.paseo.agentId) {
      state.agentId = cfg.paseo.agentId
      return state.agentId
    }

    // 제목·첫 프롬프트는 cmd.exe 인자로 가므로 아스키만 쓴다. 한글을 넣으면 깨진다.
    // 진짜 질문은 전부 --prompt-file 로 넘기니 인코딩 걱정이 없다.
    const args = ['run', '--no-wait', '--json', '--title', cfg.paseo.title,
      '--provider', cfg.paseo.provider, '--mode', cfg.paseo.mode]
    if (cfg.paseo.model) args.push('--model', cfg.paseo.model)
    if (cfg.paseo.thinking) args.push('--thinking', cfg.paseo.thinking)
    const wsId = await ensureWorkspace()
    if (wsId) args.push('--workspace', wsId)
    else if (cfg.paseo.cwd) args.push('--cwd', cfg.paseo.cwd)
    args.push(SEED_PROMPT)

    const res = await cli(args, 60000)
    const id = res.json?.agentId
    if (!id) {
      log?.error('paseo.create_failed', { message: res.stderr || res.stdout?.slice(0, 300) })
      return null
    }
    // 엉뚱한 워크스페이스에 생겼으면 쓰지 않는다(남의 작업 폴더에서 안경 대화가 돌면 안 된다).
    const made = (await listAgents())?.find(a => a.id === id)
    if (made && !inPlace(made)) {
      log?.error('paseo.wrong_workspace', { agentId: id, cwd: made.cwd, workspaceId: made.workspaceId, want: workspaceId,
        summary: '안경 에이전트가 다른 워크스페이스에 생겨서 보관 처리' })
      await cli(['agent', 'archive', '--force', id])
      workspaceId = cfg.paseo.workspaceId || null   // 다음번엔 목록을 다시 본다
      return null
    }
    state.agentId = id
    log?.info('paseo.agent_created', { agentId: id, summary: `안경용 에이전트 생성 ${id.slice(0, 8)}` })
    return id
  }

  // ── 승인 요청 처리 ──────────────────────────────────────────────────────
  // 작업 폴더에 적어 둔 ask 규칙(lib/guard.mjs) 때문에, 안경 에이전트가 쓰는 도구는 거의 다 승인 요청이 된다.
  // 브리지가 "자기 에이전트의 요청만" 골라서:
  //   바로 허용 목록  → 바로 허락
  //   금지 목록       → 바로 거절
  //   그 밖           → 앱(안경)에 물어보고 사용자가 고른 대로. 앱이 없는 경로(Hey Even)면 거절
  // 다른 작업(사용자가 직접 돌리는 세션)의 승인 요청은 절대 건드리지 않는다.
  const gate = makeGate(cfg.profile)
  const inFlight = new Set()   // 앱에 물어보는 중인 permit id

  async function permit(agentId, p, decision, why) {
    const r = await cli(['permit', decision, agentId, p.id])
    log?.info(decision === 'allow' ? 'paseo.permit_allow' : 'paseo.permit_deny', {
      agentId, tool: p.name, why, ok: r.ok, summary: `${decision === 'allow' ? '허락' : '거절'}(${why}) ${p.name}`,
    })
  }

  /**
   * 아직 끝나지 않은 도구 호출(승인 대기 중인 것)과 그 입력값. 오래된 것부터.
   * paseo logs 의 tool_call.detail 모양: shell → {command}, read/edit → {filePath, ...}, 그 밖 → {input}
   */
  async function pendingCalls(agentId) {
    const res = await cli(['logs', agentId, '--tail', '15', '--json'])
    return (res.json?.items ?? [])
      .filter(i => i.type === 'tool_call' && i.status !== 'completed' && i.status !== 'failed')
      .map(i => {
        const d = i.detail ?? {}
        let input = d.input && typeof d.input === 'object' ? d.input : null
        if (!input) {
          input = {}
          for (const [k, v] of Object.entries(d)) if (k !== 'type' && k !== 'output') input[k] = v
        }
        return { name: i.name, input }
      })
  }

  /** @returns {Promise<{count: number, waitedMs: number}>} */
  async function settlePermissions(agentId, denials, interactive) {
    const res = await cli(['permit', 'ls', '--json'])
    const mine = (Array.isArray(res.json) ? res.json : [])
      .filter(p => p.agentId === agentId && isSafeId(p.id) && !inFlight.has(p.id))
    const asks = []
    for (const p of mine) {
      const verdict = gate.decide(p.name)
      if (verdict === 'ask' && interactive && approvals?.enabled) {
        asks.push(p)
        continue
      }
      const decision = verdict === 'allow' ? 'allow' : 'deny'
      if (decision === 'deny') denials.push({ tool_name: p.name })
      await permit(agentId, p, decision, verdict === 'ask' ? 'no-app' : verdict)
    }
    if (!asks.length) return { count: mine.length, waitedMs: 0 }

    // 사람에게 물어본다. 여러 개면 한꺼번에 올리고 다 답할 때까지 기다린다.
    // permit ls 에는 "무엇을" 이 없다(이름만 온다). 화면에 보여 줄 값은 에이전트 기록에서 채운다.
    const pending = await pendingCalls(agentId)
    const t0 = Date.now()
    await Promise.all(asks.map(async p => {
      inFlight.add(p.id)
      try {
        const call = pending.find(c => c.name === p.name && !c.used)
        if (call) call.used = true
        const decision = await approvals.request({ agentId, permit: { ...p, input: call?.input ?? null } })
        if (decision === 'deny') denials.push({ tool_name: p.name })
        await permit(agentId, p, decision, 'user')
      } finally {
        inFlight.delete(p.id)
      }
    }))
    return { count: mine.length, waitedMs: Date.now() - t0 }
  }

  /** 마지막 assistant 답 하나. 없으면 null. */
  async function lastMessage(agentId) {
    const logs = await cli(['logs', agentId, '--tail', '8', '--filter', 'text', '--json'])
    const items = logs.json?.items ?? []
    return [...items].reverse().find(i => i.type === 'assistant_message' && i.text?.trim()) ?? null
  }

  /**
   * 질문을 보내고 답 글자를 받아 온다.
   * interactive: 앱(modu Assist)에서 온 질문이면 true — 승인 요청을 앱에 물어볼 수 있다.
   *              Even 기본 앱(Hey Even)은 화면이 없으니 false — 바로 허용 목록 밖은 거절.
   */
  async function ask(state, prompt, { interactive = false } = {}) {
    const startedAt = Date.now()
    const result = await askInner(state, prompt, interactive)
    if (result.agentId) approvals?.cancelFor(result.agentId)   // 끝난 질문의 남은 요청은 치운다
    return { ...result, durationMs: Date.now() - startedAt }
  }

  async function askInner(state, prompt, interactive) {
    const agentId = await ensureAgent(state)
    if (!agentId) return { ok: false, text: '', stderr: 'Paseo 에이전트를 만들지 못했습니다' }
    if (!isSafeId(agentId)) return { ok: false, text: '', stderr: `이상한 에이전트 id: ${agentId}` }

    // 갓 만든 에이전트는 심어 둔 첫 프롬프트를 아직 처리 중일 수 있다. 끝날 때까지 기다린다.
    await cli(['wait', agentId, '--timeout', '60', '--json'], 70000)

    // 보내기 전의 마지막 답을 기억해 둔다. 이걸로 "새 답"을 가려낸다.
    const before = await lastMessage(agentId)

    const dir = mkdtempSync(join(tmpdir(), 'g2bridge-'))
    const file = join(dir, 'prompt.txt')
    // 사람이 허락을 고르는 동안은 시간을 세지 않는다(그만큼 마감을 뒤로 민다).
    let deadline = Date.now() + cfg.paseo.replyTimeoutMs
    const left = () => Math.max(1000, deadline - Date.now())
    const denials = []
    try {
      writeFileSync(file, prompt, 'utf8')

      // send 와 wait 는 "쉬게 됐을 때" 뿐 아니라 "승인 대기에 걸렸을 때"도 돌아온다.
      const sent = await cli(['send', agentId, '--prompt-file', file, '--behavior', 'queue', '--json'], left())
      if (sent.timedOut) return { ok: false, text: '', timedOut: true, agentId, denials }
      if (!sent.ok) return { ok: false, text: '', agentId, denials, stderr: sent.stderr || sent.stdout?.slice(0, 300) }

      // 승인 대기가 있으면 처리하고 다시 기다린다. 더 이상 대기가 없을 때가 진짜 끝이다.
      for (let round = 0; round < 20; round += 1) {
        if (Date.now() >= deadline) return { ok: false, text: '', timedOut: true, agentId, denials }
        const { count, waitedMs } = await settlePermissions(agentId, denials, interactive)
        deadline += waitedMs
        if (count === 0) break
        await cli(['wait', agentId, '--timeout', String(Math.ceil(left() / 1000)), '--json'], left())
      }

      // send 는 끝났다는 것만 알려 준다. 답 글자는 기록에서 꺼내야 한다.
      const after = await lastMessage(agentId)
      if (!after) return { ok: false, text: '', agentId, denials, stderr: '답을 찾지 못했습니다' }
      if (before && after.messageId === before.messageId) {
        return { ok: false, text: '', agentId, denials, stderr: '새 답이 아직 안 올라왔습니다' }
      }
      return { ok: true, text: after.text, agentId, denials }
    } finally {
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* 지우기 실패는 무시 */ }
    }
  }

  // ── modu Assist 앱: 세션 보기 ───────────────────────────────────────────
  // 프로젝트 › 워크스페이스 › 세션. 움직이는 것(대기·진행)이 위로 오게 정렬한다.
  const rank = a => (a.waitingOn > 0 ? 0 : a.status === 'running' ? 1 : a.status === 'idle' ? 2 : 3)
  const stateOf = a => (a.waitingOn > 0 ? 'waiting' : a.status === 'running' ? 'running' : a.status === 'idle' ? 'idle' : 'closed')
  const recent = a => Date.parse(a.updatedAt ?? a.createdAt ?? 0) || 0

  async function sessionsTree() {
    const [agentsRes, wsRes] = await Promise.all([cli(['ls', '-g', '--json']), cli(['workspace', 'ls', '--json'])])
    if (!Array.isArray(agentsRes.json)) return null
    const wsById = new Map((Array.isArray(wsRes.json) ? wsRes.json : []).map(w => [w.workspaceId, w]))
    const projects = new Map()
    for (const a of agentsRes.json) {
      if (a.archivedAt) continue
      const w = wsById.get(a.workspaceId)
      const projName = w?.project || '프로젝트 없음'
      const wsName = w?.name || a.cwd || '워크스페이스 없음'
      if (!projects.has(projName)) projects.set(projName, new Map())
      const wsMap = projects.get(projName)
      const key = a.workspaceId || wsName
      if (!wsMap.has(key)) wsMap.set(key, { id: a.workspaceId ?? null, name: wsName, sessions: [] })
      wsMap.get(key).sessions.push({
        id: a.id, title: a.name || '제목 없음', state: stateOf(a), updatedAt: a.updatedAt ?? null,
        glasses: a.workspaceId === workspaceId || a.name === cfg.paseo.title,
      })
    }
    const count = list => ({
      waiting: list.filter(x => x.state === 'waiting').length,
      running: list.filter(x => x.state === 'running').length,
      total: list.length,
    })
    const order = (x, y) => (x.waiting ? 0 : x.running ? 1 : 2) - (y.waiting ? 0 : y.running ? 1 : 2)
    const out = []
    for (const [name, wsMap] of projects) {
      const workspaces = [...wsMap.values()].map(w => {
        w.sessions.sort((x, y) => rank({ waitingOn: x.state === 'waiting' ? 1 : 0, status: x.state }) - rank({ waitingOn: y.state === 'waiting' ? 1 : 0, status: y.state })
          || Date.parse(y.updatedAt ?? 0) - Date.parse(x.updatedAt ?? 0))
        return { ...w, ...count(w.sessions) }
      })
      workspaces.sort((x, y) => order({ waiting: x.waiting, running: x.running }, { waiting: y.waiting, running: y.running }) || y.total - x.total)
      const all = workspaces.flatMap(w => w.sessions)
      out.push({ name, workspaces, ...count(all), latest: Math.max(0, ...all.map(x => Date.parse(x.updatedAt ?? 0) || 0)) })
    }
    out.sort((x, y) => order(x, y) || y.latest - x.latest)
    const active = out.flatMap(p => p.workspaces.flatMap(w => w.sessions.filter(x => x.state === 'waiting' || x.state === 'running')
      .map(x => ({ ...x, project: p.name, workspace: w.name }))))
    return { projects: out, active, ...count(out.flatMap(p => p.workspaces.flatMap(w => w.sessions))) }
  }

  /** 세션 대화 기록: 최근 것부터 n 개 (사용자·답 글자만) */
  async function sessionMessages(agentId, n = 20) {
    const res = await cli(['logs', agentId, '--tail', String(Math.min(n * 3, 200)), '--filter', 'text', '--json'])
    const items = (res.json?.items ?? [])
      .filter(i => (i.type === 'assistant_message' || i.type === 'user_message') && i.text?.trim())
      .map(i => ({ role: i.type === 'assistant_message' ? 'assistant' : 'user', text: i.text, id: i.messageId ?? null }))
    return res.ok || items.length ? items.slice(-n) : null
  }

  /** 다른 세션에 말 전하기. 기다리지 않고 바로 돌아온다. */
  async function sendTo(agentId, text) {
    const dir = mkdtempSync(join(tmpdir(), 'g2bridge-'))
    const file = join(dir, 'prompt.txt')
    try {
      writeFileSync(file, text, 'utf8')
      const r = await cli(['send', agentId, '--prompt-file', file, '--no-wait', '--json'])
      return { ok: r.ok, stderr: r.stderr }
    } finally {
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* 무시 */ }
    }
  }

  return { available: Boolean(cmdPath), cmdPath, listAgents, statusSummary, ask, sessionsTree, sessionMessages, sendTo }
}

function shortTitle(name) {
  const t = String(name ?? '').trim()
  return t.length > 24 ? t.slice(0, 24) + '…' : t || '제목 없음'
}
