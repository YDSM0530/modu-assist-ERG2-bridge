// 윈도우 전용 부분.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'windows'

/** Paseo CLI 를 찾을 후보 경로 */
export function paseoCandidates() {
  return [
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Paseo', 'resources', 'bin', 'paseo.cmd'),
    join(homedir(), '.local', 'bin', 'paseo.cmd'),
  ]
}

/** 음성인식 파이썬(가상환경) 기본 경로 */
export function defaultSttPython() {
  return join(homedir(), '.even-g2', 'stt-venv', 'Scripts', 'python.exe')
}

/**
 * .cmd 는 node 가 바로 못 띄운다(EINVAL). cmd.exe 를 거친다.
 * 한국어는 인자로 넘기지 말 것(인코딩이 깨진다) — 파일로 넘긴다.
 */
export function spawnCli(cmdPath, args, options = {}) {
  return spawn('cmd.exe', ['/c', cmdPath, ...args], { windowsHide: true, ...options })
}
