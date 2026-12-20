// 맥 전용 부분 — 아직 시험 안 함. 맥을 지원할 때 채운다.
// 할 일:
//  - paseoCandidates: Paseo.app 의 CLI 위치 확인 (예: /Applications/Paseo.app/Contents/Resources/bin/paseo, ~/.local/bin/paseo)
//  - defaultSttPython: ~/.even-g2/stt-venv/bin/python
//  - spawnCli: 셸 없이 바로 실행(spawn(cmdPath, args)). 인코딩 문제 없음.
//  - 음성인식: CUDA 가 없으므로 CPU(int8) 또는 Apple 칩용 엔진(mlx-whisper) 검토
//  - 설치·자동 시작: launchd plist
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'mac'

export function paseoCandidates() {
  return [
    '/Applications/Paseo.app/Contents/Resources/bin/paseo',
    join(homedir(), '.local', 'bin', 'paseo'),
  ]
}

export function defaultSttPython() {
  return join(homedir(), '.even-g2', 'stt-venv', 'bin', 'python')
}

export function spawnCli(cmdPath, args, options = {}) {
  return spawn(cmdPath, args, options)
}
