// 음성인식(Whisper) 작업자 관리.
// 파이썬 작업자(stt-worker/worker.py)를 필요할 때 띄우고, 오래 안 쓰면 내린다(메모리 반납).
// 그래픽카드 유무는 작업자가 알아서 고른다(device/model = auto). 여기서는 가정하지 않는다.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { platform } from './platform/index.mjs'

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '..', 'stt-worker', 'worker.py')

export function createStt(cfg, log) {
  const s = cfg.stt
  const python = s.python || platform.defaultSttPython()
  const available = s.enabled && existsSync(python)

  let child = null
  let ready = null        // Promise<info>
  let info = null
  let nextId = 1
  const waiting = new Map()
  let idleTimer = null

  function stop(reason) {
    if (!child) return
    log?.info('stt.stop', { summary: `음성인식 내림 (${reason})` })
    child.kill()
    child = null; ready = null; info = null
    for (const [, w] of waiting) w.reject(new Error('음성인식 작업자가 내려갔습니다'))
    waiting.clear()
  }

  function touch() {
    clearTimeout(idleTimer)
    const ms = (s.idleMinutes ?? 30) * 60000
    if (ms > 0) idleTimer = setTimeout(() => stop('오래 안 씀'), ms)
  }

  function start() {
    if (ready) return ready
    const args = [WORKER, '--model', s.model, '--device', s.device, '--compute', s.computeType]
    if (s.threads) args.push('--threads', String(s.threads))
    child = spawn(python, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    child.stderr.on('data', d => {
      const msg = String(d).trim()
      if (msg && !/Warning|warn\(|symlink/i.test(msg)) log?.info('stt.stderr', { summary: msg.slice(0, 300) })
    })
    child.on('exit', code => { if (child) { log?.error('stt.exit', { code }); child = null; ready = null; info = null } })
    const rl = createInterface({ input: child.stdout })
    ready = new Promise((resolve, reject) => {
      rl.on('line', line => {
        let msg
        try { msg = JSON.parse(line) } catch { return }
        if ('ready' in msg) {
          if (!msg.ready) { reject(new Error(msg.error)); stop('띄우기 실패'); return }
          info = msg
          log?.info('stt.ready', { ...msg, summary: `음성인식 준비 ${msg.model} / ${msg.device} (${msg.loadMs}ms)` })
          resolve(msg)
          return
        }
        const w = waiting.get(msg.id)
        if (w) { waiting.delete(msg.id); w.resolve(msg) }
      })
    })
    return ready
  }

  /** pcm: Buffer (16kHz s16le mono) */
  async function transcribe(pcm, { lang, hint } = {}) {
    if (!available) throw new Error('음성인식이 꺼져 있거나 파이썬을 찾지 못했습니다')
    await start()
    touch()
    const id = nextId++
    const p = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }))
    child.stdin.write(JSON.stringify({
      id, pcm: pcm.toString('base64'),
      lang: lang ?? s.language, hint: hint ?? (s.hints ?? []).join(', '),
    }) + '\n')
    const res = await p
    if (!res.ok) throw new Error(res.error)
    return res
  }

  /** 앱을 열 때 미리 모델을 올려 둔다(첫 녹음이 10초 기다리지 않게). */
  function warm() {
    if (!available) return false
    start().then(touch, () => {})
    return true
  }

  return { available, python, transcribe, warm, status: () => ({ available, loaded: !!info, ...(info ?? {}) }), stop }
}
