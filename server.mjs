// Even AI 커스텀 에이전트 -> Claude Code 연결 프로그램.
//
// Even 앱이 부르는 곳은 두 군데뿐이다(공식 문서 Custom Agent Setup Guide 기준).
//   GET  /v1/models            — Save 누를 때 연결 확인용. 채팅은 안 보냄
//   POST /v1/chat.completions  — 실제 질문. 항상 model="openclaw", 지금 한 말 하나만
// 둘 다 같은 호스트·포트·토큰이어야 한다.
//
// modu Assist 안경 앱용 경로(/assist/v1/...)도 같은 토큰으로 연다.

import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { appendFileSync, mkdirSync } from 'node:fs'

import { loadConfig, ConfigError } from './lib/config.mjs'
import { createLogger } from './lib/log.mjs'
import { runClaude, resolveClaudeCommand } from './lib/claude.mjs'
import { createPaseo } from './lib/paseo.mjs'
import { forGlasses } from './lib/reply.mjs'
import { createSessions } from './lib/sessions.mjs'
import { createStt } from './lib/stt.mjs'
import { createApprovals } from './lib/approvals.mjs'
import { WebSocketServer } from 'ws'

const HERE = dirname(fileURLToPath(import.meta.url))
const MAX_BODY_BYTES = 256 * 1024

let cfg
try {
  cfg = loadConfig(process.env.BRIDGE_CONFIG ?? join(HERE, 'config.json'))
} catch (err) {
  if (err instanceof ConfigError) {
    console.error('설정 오류\n' + err.message)
    process.exit(1)
  }
  throw err
}

const log = createLogger(cfg)
const sessions = createSessions(cfg)
const approvals = createApprovals(cfg, log)
const paseo = cfg.backend === 'paseo' ? createPaseo(cfg, log, approvals) : null
const stt = createStt(cfg, log)
const VERSION = '0.3.0'

if (paseo && !paseo.available) {
  console.error('backend 가 "paseo" 인데 paseo 를 찾지 못했습니다. config 의 paseo.command 에 paseo.cmd 경로를 적으세요.')
  process.exit(1)
}

// "지금 뭐 돌고 있어?" 처럼 짧게 현황만 묻는 말에만 걸리게 한다.
// 길이 제한이 없으면 "돌고 있는 작업 중에 그 건은..." 같은 진짜 질문까지 가로챈다.
const isStatusAsk = text =>
  cfg.backend === 'paseo' && cfg.status.enabled &&
  text.length <= cfg.status.maxChars &&
  cfg.status.phrases.some(p => text.includes(p))

// ── 공통 응답 ──────────────────────────────────────────────────────────────

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/** Even 앱이 읽는 모양. choices[0].message.content 가 비면 "Network error" 가 뜬다. */
function chatResponse(text, model) {
  return {
    id: `chatcmpl-${Date.now().toString(36)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: model || 'openclaw',
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }
}

function sendStream(res, text, model) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  })
  const id = `chatcmpl-${Date.now().toString(36)}`
  const created = Math.floor(Date.now() / 1000)
  const chunk = delta => `data: ${JSON.stringify({
    id, object: 'chat.completion.chunk', created, model: model || 'openclaw',
    choices: [{ index: 0, delta, finish_reason: null }],
  })}\n\n`

  res.write(chunk({ role: 'assistant', content: text }))
  res.write(`data: ${JSON.stringify({
    id, object: 'chat.completion.chunk', created, model: model || 'openclaw',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  })}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

// ── 인증 ───────────────────────────────────────────────────────────────────

// 토큰은 두 가지다.
//   token     — 전부 (modu Assist 앱: 세션 보기·세션에 말 전하기·승인)
//   chatToken — 질문만 (/v1/*, Even 기본 앱의 Hey Even 용). 남의 앱에 넣는 건 이쪽만.
const same = (a, b) => {
  const x = Buffer.from(a, 'utf8')
  const y = Buffer.from(b, 'utf8')
  // 길이가 다르면 timingSafeEqual 이 던진다. 길이 자체는 비밀이 아니다.
  return x.length === y.length && timingSafeEqual(x, y)
}

/** @returns {'full'|'chat'|null} */
function tokenKind(header) {
  if (typeof header !== 'string') return null
  const match = header.match(/^Bearer\s+(.+)$/i)
  if (!match) return null
  const given = match[1].trim()
  if (same(given, cfg.token)) return 'full'
  if (cfg.chatToken && same(given, cfg.chatToken)) return 'chat'
  return null
}

// tailscale serve 는 들어온 사람의 테일넷 로그인을 Tailscale-User-Login 머리글로 붙여 준다.
// allowedUsers 를 적어 두면 그 사람만 통과한다(테일넷에 남의 기기가 있어도 토큰만으로 못 들어온다).
function userOk(req) {
  if (!cfg.allowedUsers.length) return true
  const who = String(req.headers['tailscale-user-login'] ?? '').toLowerCase()
  return cfg.allowedUsers.some(u => String(u).toLowerCase() === who)
}

// ── 본문 읽기 ──────────────────────────────────────────────────────────────

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('본문이 너무 큽니다'))
        req.destroy()
        return
      }
      parts.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')))
    req.on('error', reject)
  })
}

/** Even 은 메시지 하나만 보내지만, 여러 개가 와도 마지막 user 메시지를 쓴다. */
function lastUserMessage(messages) {
  if (!Array.isArray(messages)) return ''
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (!m || m.role !== 'user') continue
    if (typeof m.content === 'string') return m.content
    if (Array.isArray(m.content)) {
      return m.content.filter(p => p?.type === 'text').map(p => p.text).join(' ')
    }
  }
  return ''
}

// ── 경로별 처리 ────────────────────────────────────────────────────────────

function handleModels(res) {
  sendJson(res, 200, {
    object: 'list',
    data: [{ id: 'openclaw', object: 'model', created: 0, owned_by: 'modu-assist-ERG2-bridge' }],
  })
}

async function handleChat(req, res, requestId) {
  const agentId = String(req.headers['x-openclaw-agent-id'] ?? 'main')

  let payload
  try {
    payload = JSON.parse(await readBody(req))
  } catch (err) {
    log.error('chat.bad_body', { requestId, agentId, message: err.message })
    return sendJson(res, 400, { error: { message: '요청 본문을 읽지 못했습니다', type: 'invalid_request_error' } })
  }

  const wantStream = payload?.stream === true
  const model = typeof payload?.model === 'string' ? payload.model : 'openclaw'
  const prompt = lastUserMessage(payload?.messages).trim()

  const reply = text => (wantStream ? sendStream(res, text, model) : sendJson(res, 200, chatResponse(text, model)))

  if (!prompt) {
    log.error('chat.empty_prompt', { requestId, agentId })
    return reply('무슨 말씀인지 못 들었어요. 다시 말씀해 주세요.')
  }

  if (sessions.isResetPhrase(prompt)) {
    sessions.reset(agentId)
    log.info('chat.session_reset', { requestId, agentId, summary: '세션 초기화' })
    return reply('새 대화로 시작할게요.')
  }

  // "지금 뭐 돌고 있어?" 는 AI 를 안 부르고 Paseo 에서 바로 읽는다. 1초 안에 끝난다.
  if (isStatusAsk(prompt)) {
    const started = Date.now()
    const summary = await paseo.statusSummary()
    log.info('chat.status', {
      requestId, agentId, durationMs: Date.now() - started,
      summary: summary ? `현황 즉답 ${Date.now() - started}ms` : '현황 읽기 실패',
    })
    return reply(summary ?? '작업 현황을 읽지 못했어요.')
  }

  const entry = sessions.get(agentId)
  if (entry.busy) {
    log.info('chat.busy', { requestId, agentId, summary: '앞 요청 처리 중이라 거절' })
    return reply(cfg.reply.busyMessage)
  }

  entry.busy = true
  log.info('chat.request', {
    requestId, agentId, model, stream: wantStream,
    resume: entry.sessionId ?? entry.agentId ?? '(새 대화)', prompt: log.body(prompt),
    summary: `질문 ${prompt.length}자`,
  })

  try {
    const run = cfg.backend === 'paseo'
      ? await paseo.ask(entry, prompt)
      : await runClaude(cfg, prompt, entry.sessionId)

    if (run.sessionId) entry.sessionId = run.sessionId
    entry.lastUsed = Date.now()

    if (run.timedOut) {
      // 멈춘 세션을 이어 받으면 또 멈출 수 있어서 다음 질문은 새 대화로 간다.
      entry.sessionId = null
      entry.agentId = null
      log.error('chat.timeout', {
        requestId, agentId, durationMs: run.durationMs,
        message: `${cfg.claude.timeoutMs}ms 안에 못 끝내서 종료`,
      })
      return reply(cfg.reply.timeoutMessage)
    }

    if (!run.ok) {
      log.error('chat.failed', {
        requestId, agentId, exitCode: run.exitCode, durationMs: run.durationMs,
        message: log.body(run.stderr || '빈 응답'),
      })
      return reply(cfg.reply.errorMessage)
    }

    const text = forGlasses(run.text, cfg.reply)
    log.info('chat.reply', {
      requestId, agentId, durationMs: run.durationMs,
      sessionId: entry.sessionId ?? entry.agentId,
      deniedTools: (run.denials ?? []).map(d => d.tool_name),
      rawChars: run.text.length, sentChars: text.length,
      reply: log.body(text),
      summary: `${Math.round((run.durationMs ?? 0) / 1000)}초, ${text.length}자${run.denials?.length ? `, 거부된 도구 ${run.denials.length}개` : ''}`,
    })
    return reply(text || cfg.reply.errorMessage)
  } catch (err) {
    log.error('chat.crash', { requestId, agentId, message: err.stack ?? String(err) })
    return reply(cfg.reply.errorMessage)
  } finally {
    entry.busy = false
  }
}

// ── modu Assist 앱용 (/assist/v1) ─────────────────────────────────────────

function readRaw(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const parts = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > maxBytes) { reject(new Error('본문이 너무 큽니다')); req.destroy(); return }
      parts.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(parts)))
    req.on('error', reject)
  })
}

function handleInfo(res) {
  return sendJson(res, 200, {
    name: 'modu Assist Bridge', version: VERSION, platform: process.platform,
    features: { paseo: !!paseo?.available, stt: stt.status(), approvals: !!paseo && approvals.enabled },
  })
}

async function handleStt(req, res, url, requestId) {
  if (!stt.available) return sendJson(res, 503, { error: { message: '음성인식이 꺼져 있거나 설치되지 않았습니다' } })
  const maxBytes = (cfg.stt.maxSeconds ?? 300) * 32000
  let pcm
  try { pcm = await readRaw(req, maxBytes) } catch (e) { return sendJson(res, 413, { error: { message: e.message } }) }
  if (pcm.length < 3200) return sendJson(res, 400, { error: { message: '소리가 너무 짧습니다 (0.1초 미만)' } })
  const t0 = Date.now()
  try {
    const r = await stt.transcribe(pcm, {
      lang: url.searchParams.get('lang') || undefined,
      hint: (url.searchParams.get('hint') || '').slice(0, 200) || undefined, // 앱이 알려 주는 단어(예: 헤이 파세오)
    })
    log.info('stt.done', {
      requestId, audioSec: r.audioSec, ms: r.ms, totalMs: Date.now() - t0, model: r.model, device: r.device,
      text: log.body(r.text), summary: `${r.audioSec}초 → ${r.ms}ms (${r.device})`,
    })
    return sendJson(res, 200, { text: r.text, ms: r.ms, totalMs: Date.now() - t0, audioSec: r.audioSec, lang: r.lang, model: r.model, device: r.device })
  } catch (e) {
    log.error('stt.failed', { requestId, message: e.message })
    return sendJson(res, 500, { error: { message: `음성인식 실패: ${e.message}` } })
  }
}

// 앱 대화: Hey Even 과 같은 안경 에이전트(main)를 쓴다. 대화 맥락이 하나로 이어진다.
// 다른 점은 300자 제한이 없다는 것(안경 앱은 스크롤해서 끝까지 읽는다).
async function readJson(req) {
  try { return JSON.parse(await readBody(req) || '{}') } catch { return null }
}

async function handleAssistChat(req, res, requestId) {
  const body = await readJson(req)
  const prompt = String(body?.text ?? '').trim()
  if (!prompt) return sendJson(res, 400, { error: { message: '보낼 글자가 없습니다' } })
  if (isStatusAsk(prompt)) {
    const summary = await paseo.statusSummary()
    return sendJson(res, 200, { text: summary ?? '작업 현황을 읽지 못했어요.', ms: 0 })
  }
  const entry = sessions.get('main')
  if (entry.busy) return sendJson(res, 409, { error: { message: cfg.reply.busyMessage } })
  entry.busy = true
  log.info('assist.chat.request', { requestId, prompt: log.body(prompt), summary: `앱 질문 ${prompt.length}자` })
  try {
    const run = await paseo.ask(entry, prompt, { interactive: true })
    entry.lastUsed = Date.now()
    if (run.timedOut) { entry.agentId = null; return sendJson(res, 504, { error: { message: cfg.reply.timeoutMessage } }) }
    if (!run.ok) {
      log.error('assist.chat.failed', { requestId, message: log.body(run.stderr || '빈 응답') })
      return sendJson(res, 502, { error: { message: cfg.reply.errorMessage } })
    }
    const text = forGlasses(run.text, { ...cfg.reply, maxChars: 1900 })
    log.info('assist.chat.reply', { requestId, durationMs: run.durationMs, chars: text.length, reply: log.body(text),
      summary: `앱 답 ${Math.round(run.durationMs / 1000)}초, ${text.length}자` })
    return sendJson(res, 200, { text, ms: run.durationMs, denied: (run.denials ?? []).map(d => d.tool_name) })
  } catch (err) {
    log.error('assist.chat.crash', { requestId, message: err.stack ?? String(err) })
    return sendJson(res, 500, { error: { message: cfg.reply.errorMessage } })
  } finally {
    entry.busy = false
  }
}

async function handleSessions(res, requestId) {
  const tree = await paseo.sessionsTree()
  if (!tree) return sendJson(res, 502, { error: { message: 'Paseo 세션 목록을 읽지 못했습니다' } })
  log.info('assist.sessions', { requestId, summary: `세션 ${tree.total}개 · 진행 ${tree.running} · 대기 ${tree.waiting}` })
  return sendJson(res, 200, tree)
}

async function handleSessionMessages(res, id, url) {
  const n = Math.min(Number(url.searchParams.get('n')) || 20, 60)
  const items = await paseo.sessionMessages(id, n)
  if (!items) return sendJson(res, 404, { error: { message: '세션 기록을 읽지 못했습니다' } })
  return sendJson(res, 200, { id, messages: items })
}

async function handleSessionSend(req, res, id, requestId) {
  const body = await readJson(req)
  const text = String(body?.text ?? '').trim()
  if (!text) return sendJson(res, 400, { error: { message: '보낼 글자가 없습니다' } })
  const r = await paseo.sendTo(id, text)
  log.info('assist.session.send', { requestId, agentId: id, ok: r.ok, text: log.body(text), summary: `세션 ${id.slice(0, 8)} 에 말 전함` })
  return r.ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 502, { error: { message: r.stderr || '전달 실패' } })
}

// 승인: 앱이 안경에 띄운 요청에 사용자가 말·터치로 답하면 여기로 온다.
//   본문 {decision: "allow"|"deny", code?: "7", via?: "voice"|"touch"}
async function handleApprovalDecide(req, res, id, requestId) {
  const body = await readJson(req)
  const r = approvals.decide(id, body?.decision, body?.code)
  log.info('assist.approval', { requestId, approvalId: id, decision: body?.decision, via: String(body?.via ?? ''), ok: r.ok,
    summary: `승인 답 ${body?.decision} ${r.ok ? '반영' : r.error}` })
  return r.ok ? sendJson(res, 200, { ok: true }) : sendJson(res, r.status, { error: { message: r.error } })
}

async function handleProbe(req, res, requestId) {
  let body = {}
  try { body = JSON.parse(await readBody(req) || '{}') } catch { /* 형식이 틀려도 기록은 남긴다 */ }
  log.info('probe', { requestId, event: String(body.event ?? ''), detail: body.detail ?? null, t: body.t ?? null,
    remote: req.socket.remoteAddress, summary: `앱 시험 ${body.event ?? ''}` })
  return sendJson(res, 200, { ok: true })
}

// 번역 대화록: 앱이 문장마다(또는 못 보낸 것을 모아서) 보낸다. 날짜별 마크다운으로 쌓는다.
//   ~/.even-g2/transcripts/2026-12-20.md
//   ## 14:03 · 자동(中)↔한          ← 번역을 켤 때마다 머리줄
//   - 14:03:12 [中] 这款外套…  → 이 외투의…
const pad = n => String(n).padStart(2, '0')
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const hms = d => `${hm(d)}:${pad(d.getSeconds())}`
const oneLineText = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 2000)
const writtenHeads = new Set()

async function handleTranscript(req, res, requestId) {
  const body = await readJson(req)
  const lines = Array.isArray(body?.lines) ? body.lines.slice(0, 500) : null
  if (!lines) return sendJson(res, 400, { error: { message: 'lines 가 없습니다' } })
  mkdirSync(cfg.transcripts.dir, { recursive: true })
  let n = 0
  for (const l of lines) {
    const d = new Date(Number(l.t) || Date.now())
    const file = join(cfg.transcripts.dir, `${ymd(d)}.md`)
    const sid = oneLineText(l.session).slice(0, 40)
    const headKey = `${ymd(d)}|${sid}`
    let out = ''
    if (!writtenHeads.has(headKey)) {
      writtenHeads.add(headKey)
      const st = new Date(Number(l.started) || d)
      out += `\n## ${hm(st)} · ${oneLineText(l.pair) || '번역'}\n\n`
    }
    const who = oneLineText(l.who).slice(0, 40)
    out += `- ${hms(d)} [${oneLineText(l.lang) || '?'}]${who ? ` (${who})` : ''} ${oneLineText(l.orig)}\n`
    if (l.tr) out += `  → ${oneLineText(l.tr)}\n`
    appendFileSync(file, out, 'utf8')
    n++
  }
  log.info('assist.transcript', { requestId, count: n, summary: `대화록 ${n}줄 저장` }) // 내용은 로그에 안 남김
  return sendJson(res, 200, { ok: true, saved: n })
}

// ── 서버 ───────────────────────────────────────────────────────────────────

let requestCounter = 0

const server = createServer(async (req, res) => {
  const requestId = `r${(requestCounter += 1)}`
  const url = new URL(req.url, 'http://localhost')
  const path = url.pathname.replace(/\/+$/, '') || '/'

  // 안경 앱(WebView)은 브라우저라 CORS 가 필요하다. Even 의 접속 허용 목록과는 별개.
  res.setHeader('Access-Control-Allow-Origin', cfg.cors.allowOrigin)
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, x-openclaw-agent-id')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Max-Age', '600')
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }

  // 상태 확인용. 토큰 없이 열어 두되 아무 정보도 주지 않는다.
  if (req.method === 'GET' && path === '/healthz') {
    return sendJson(res, 200, { ok: true })
  }

  const kind = tokenKind(req.headers.authorization)
  if (!kind || !userOk(req)) {
    log.error('auth.rejected', {
      requestId, method: req.method, path,
      remote: req.socket.remoteAddress, user: req.headers['tailscale-user-login'] ?? null,
      message: kind ? '허용되지 않은 테일넷 사용자' : '토큰이 없거나 틀림',
    })
    return sendJson(res, 401, { error: { message: '토큰이 올바르지 않습니다', type: 'invalid_request_error' } })
  }

  if (req.method === 'GET' && path === '/v1/models') return handleModels(res)
  if (req.method === 'POST' && path === '/v1/chat/completions') return handleChat(req, res, requestId)

  // 여기부터는 modu Assist 앱 전용. 질문용 토큰(chatToken)으로는 못 들어온다.
  if (kind !== 'full') {
    log.error('auth.chat_token_only', { requestId, method: req.method, path, message: '질문용 토큰으로 앱 경로 접근' })
    return sendJson(res, 403, { error: { message: '이 토큰으로는 질문만 할 수 있습니다', type: 'invalid_request_error' } })
  }

  if (req.method === 'GET' && path === '/assist/v1/info') return handleInfo(res)
  if (req.method === 'POST' && path === '/assist/v1/stt/warm') return sendJson(res, 200, { ok: stt.warm() })
  if (req.method === 'POST' && path === '/assist/v1/stt') return handleStt(req, res, url, requestId)
  if (req.method === 'POST' && path === '/assist/v1/probe') return handleProbe(req, res, requestId)
  if (req.method === 'POST' && path === '/assist/v1/transcript') return handleTranscript(req, res, requestId)
  if (path.startsWith('/assist/v1/chat') || path.startsWith('/assist/v1/sessions')) {
    if (!paseo) return sendJson(res, 503, { error: { message: '이 기능은 backend 가 paseo 일 때만 됩니다' } })
  }
  if (req.method === 'POST' && path === '/assist/v1/chat') return handleAssistChat(req, res, requestId)
  if (req.method === 'GET' && path === '/assist/v1/sessions') return handleSessions(res, requestId)
  const m = path.match(/^\/assist\/v1\/sessions\/([0-9a-f-]{6,40})\/messages$/)
  if (m && req.method === 'GET') return handleSessionMessages(res, m[1], url)
  if (m && req.method === 'POST') return handleSessionSend(req, res, m[1], requestId)

  if (req.method === 'GET' && path === '/assist/v1/approvals') return sendJson(res, 200, { items: approvals.list() })
  const ap = path.match(/^\/assist\/v1\/approvals\/([0-9a-f-]{36})$/)
  if (ap && req.method === 'POST') return handleApprovalDecide(req, res, ap[1], requestId)

  log.error('route.not_found', { requestId, method: req.method, path })
  return sendJson(res, 404, { error: { message: '없는 경로입니다', type: 'invalid_request_error' } })
})

server.headersTimeout = cfg.claude.timeoutMs + 30000
server.requestTimeout = cfg.claude.timeoutMs + 30000
server.keepAliveTimeout = 65000

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`포트 ${cfg.port} 가 이미 쓰이고 있습니다. config.json 의 port 를 바꾸세요.`)
    process.exit(1)
  }
  console.error('서버 오류:', err.message)
  process.exit(1)
})

// 웹소켓: 브라우저는 헤더를 못 붙여서 토큰을 ?token= 으로 받는다.
const wss = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost')
  const path = url.pathname.replace(/\/+$/, '')
  if (tokenKind(`Bearer ${url.searchParams.get('token') ?? ''}`) !== 'full' || !userOk(req)) {
    log.error('ws.rejected', { path, remote: req.socket.remoteAddress, message: '토큰이 없거나 틀림' })
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return
  }
  if (path !== '/assist/v1/echo') { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return }
  wss.handleUpgrade(req, socket, head, ws => {
    log.info('ws.open', { path, remote: req.socket.remoteAddress, summary: '웹소켓 연결' })
    ws.on('message', (data, isBinary) => ws.send(data, { binary: isBinary }))
    ws.on('close', () => log.info('ws.close', { path, summary: '웹소켓 닫힘' }))
  })
})

// 테일스케일 HTTPS(serve)는 127.0.0.1 로 넘겨준다. 예전 100.x 주소도 옮기는 동안 같이 열어 둘 수 있게
// extraBinds 에 적은 주소마다 같은 처리기로 하나씩 더 연다.
for (const addr of (cfg.extraBinds ?? []).filter(a => a && a !== cfg.bind)) {
  const extra = createServer((req, res) => server.emit('request', req, res))
  extra.on('upgrade', (req, socket, head) => server.emit('upgrade', req, socket, head))
  extra.on('error', e => log.error('server.extra_failed', { bind: addr, message: e.message }))
  extra.listen(cfg.port, addr, () => {
    console.log(`  추가 주소  http://${addr}:${cfg.port}`)
    log.info('server.extra', { bind: addr, port: cfg.port, summary: `${addr}:${cfg.port} 도 열림` })
  })
}

server.listen(cfg.port, cfg.bind, () => {
  console.log('modu Assist Bridge 가 떴습니다. (윈도우 전용)')
  console.log(`  주소      http://${cfg.bind}:${cfg.port}/v1/chat/completions`)
  console.log(`  백엔드    ${cfg.backend}`)
  if (cfg.backend === 'paseo') {
    console.log(`  paseo     ${paseo.cmdPath}`)
    console.log(`  모드      ${cfg.paseo.provider}${cfg.paseo.model ? '/' + cfg.paseo.model : ''} / ${cfg.paseo.mode}`)
    console.log(`  도구 묶음 ${cfg.profile.name} (허용 ${cfg.profile.allow.length}개 — 승인 요청을 브리지가 대신 처리)`)
  } else {
    console.log(`  도구 묶음 ${cfg.profile.name} (허용 ${cfg.profile.allow.length}개, 차단 ${cfg.profile.deny?.length ?? 0}개, 내장 도구 ${cfg.profile.builtinTools ? cfg.profile.builtinTools : '없음'})`)
    console.log(`  claude    ${resolveClaudeCommand(cfg.claude.command)}`)
    console.log(`  작업 폴더 ${cfg.claude.cwd}`)
  }
  console.log(`  기록      ${cfg.log.dir}`)
  if (cfg.bind === '127.0.0.1' && !(cfg.extraBinds ?? []).length) {
    console.log('  * 이 컴퓨터에서만 열려 있습니다. 안경에서 쓰려면 테일스케일 HTTPS(tailscale serve)를 켜세요. README 참고.')
  }
  log.info('server.start', {
    bind: cfg.bind, port: cfg.port, profile: cfg.profile.name,
    allowCount: cfg.profile.allow.length, summary: `${cfg.bind}:${cfg.port}`,
  })
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    log.info('server.stop', { signal, summary: '종료' })
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 3000).unref()
  })
}
