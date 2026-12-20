// 요청·응답을 하루 한 파일(JSONL)로 남긴다. 토큰·API 키는 남기기 전에 가린다.
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SECRETS = [
  [/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer ***'],
  [/sk-ant-[A-Za-z0-9._\-]+/g, 'sk-ant-***'],
  [/sk-[A-Za-z0-9]{20,}/g, 'sk-***'],
  [/\b[0-9a-f]{32,}\b/gi, '***'],
]

export function mask(value, extraSecrets = []) {
  if (typeof value !== 'string') return value
  let out = value
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 8) out = out.split(secret).join('***')
  }
  for (const [re, to] of SECRETS) out = out.replace(re, to)
  return out
}

export function createLogger(cfg) {
  mkdirSync(cfg.log.dir, { recursive: true })
  const extraSecrets = [cfg.token]
  const limit = cfg.log.bodyMaxChars

  const clip = text => {
    if (typeof text !== 'string') return text
    const m = mask(text, extraSecrets)
    return m.length > limit ? m.slice(0, limit) + `…(+${m.length - limit}자)` : m
  }

  function write(level, event, fields = {}) {
    const row = { ts: new Date().toISOString(), level, event, ...fields }
    const day = row.ts.slice(0, 10)
    const line = JSON.stringify(row, (_k, v) => (typeof v === 'string' ? mask(v, extraSecrets) : v))
    try {
      appendFileSync(join(cfg.log.dir, `bridge-${day}.jsonl`), line + '\n')
    } catch {
      // 기록을 못 남긴다고 응답까지 막지는 않는다.
    }
    if (level === 'error') console.error(`[${row.ts}] ${event}`, fields.message ?? '')
    else console.log(`[${row.ts}] ${event}`, fields.summary ?? '')
  }

  return {
    info: (event, fields) => write('info', event, fields),
    error: (event, fields) => write('error', event, fields),
    body: text => (cfg.log.bodies ? clip(text) : '(log.bodies=false)'),
  }
}
