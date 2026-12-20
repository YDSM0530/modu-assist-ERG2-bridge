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

// cmd.exe 가 따로 해석하는 글자. node 는 공백 없는 인자를 따옴표로 감싸지 않아서
// 이런 글자가 인자에 섞이면 cmd 가 명령을 하나 더 실행해 버린다(예: "abc&calc").
// paseo.cmd 도 %* 로 인자를 다시 넘기므로 한 번 더 해석된다. 그래서 아예 받지 않는다.
const CMD_UNSAFE = /[&|<>^%"\r\n]/

/**
 * .cmd 는 node 가 바로 못 띄운다(EINVAL). cmd.exe 를 거친다.
 * 한국어는 인자로 넘기지 말 것(인코딩이 깨진다) — 파일로 넘긴다.
 */
export function spawnCli(cmdPath, args, options = {}) {
  const bad = [cmdPath, ...args].find(a => CMD_UNSAFE.test(String(a)))
  if (bad !== undefined) throw new Error(`cmd 로 넘길 수 없는 글자가 들어 있습니다: ${String(bad).slice(0, 80)}`)
  return spawn('cmd.exe', ['/c', cmdPath, ...args], { windowsHide: true, ...options })
}
