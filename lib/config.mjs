// config.json 을 읽고 빠진 값은 기본값으로 채운다. 잘못된 설정은 띄우기 전에 바로 알려 준다.
import { readFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { buildGuard, writeGuard } from './guard.mjs'

const DEFAULTS = {
  bind: '127.0.0.1',
  extraBinds: [],
  port: 18791,
  token: '',
  chatToken: '',
  allowedUsers: [],
  backend: 'paseo',
  claude: { command: 'claude', model: 'sonnet', cwd: './workspace', timeoutMs: 110000 },
  paseo: {
    command: '', provider: 'claude', model: 'sonnet', thinking: '', mode: 'default', title: 'Even G2 glasses',
    cwd: '', workspaceName: 'modu Assist Even G2', workspaceId: '', agentId: '', cliTimeoutMs: 20000, replyTimeoutMs: 110000,
  },
  stt: {
    enabled: true, python: '', model: 'auto', device: 'auto', computeType: 'auto', threads: 0,
    language: 'ko', hints: [], idleMinutes: 30, maxSeconds: 300,
  },
  cors: { allowOrigin: '*' },
  guard: { ask: [], deny: [] },
  approvals: { enabled: true, timeoutMs: 90000, requireCode: [] },
  status: { enabled: true, maxChars: 25, phrases: ['현황', '뭐 하고 있', '돌고 있', '진행 상황', '작업 상태', 'status'] },
  session: { idleMs: 3600000, resetPhrases: ['새 대화', '처음부터', '리셋', 'new chat', 'reset'] },
  reply: {
    maxChars: 300,
    stripMarkdown: true,
    busyMessage: '앞 질문을 아직 처리 중이에요. 잠시 뒤에 다시 말씀해 주세요.',
    timeoutMessage: '시간이 오래 걸려서 멈췄어요. 더 짧게 물어봐 주세요.',
    errorMessage: '연결에 문제가 생겼어요. 컴퓨터 쪽 기록을 확인해 주세요.',
  },
  log: { dir: './logs', bodies: true, bodyMaxChars: 2000 },
  transcripts: { dir: '~/.even-g2/transcripts' },
  toolProfile: 'shared',
  toolGroups: {},
  toolProfiles: {},
}

// 설정 파일 곳곳에 "_설명" 같은 메모를 적어 뒀다. 도구 목록에서는 그걸 빼야 한다.
const isComment = name => typeof name !== 'string' || name.startsWith('_')
const clean = list => (Array.isArray(list) ? list.filter(n => !isComment(n)) : [])

/** 프로파일의 groups + extraAllow 를 실제 도구 이름 목록 하나로 편다. */
function resolveAllow(profile, groups, profileName) {
  const out = []
  for (const groupName of profile.groups ?? []) {
    const group = groups[groupName]
    if (!group) {
      throw new ConfigError(`toolProfile "${profileName}" 가 없는 묶음 "${groupName}" 을 가리킵니다. toolGroups 에 있는 것: ${Object.keys(groups).filter(k => !isComment(k)).join(', ')}`)
    }
    out.push(...group.filter(n => !isComment(n)))
  }
  out.push(...(profile.extraAllow ?? []).filter(n => !isComment(n)))
  return [...new Set(out)]
}

function merge(base, over) {
  if (over === undefined || over === null) return base
  if (Array.isArray(base) || typeof base !== 'object') return over
  const out = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = merge(base[k], v)
  return out
}

export class ConfigError extends Error {}

export function loadConfig(path) {
  let raw
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    throw new ConfigError(`설정 파일이 없습니다: ${path}\nconfig.example.json 을 config.json 으로 복사한 뒤 토큰을 넣으세요.`)
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new ConfigError(`설정 파일이 올바른 JSON 이 아닙니다: ${err.message}`)
  }

  const cfg = merge(DEFAULTS, parsed)
  const root = dirname(resolve(path))

  if (!cfg.token || cfg.token.length < 16 || cfg.token.includes('여기에')) {
    throw new ConfigError('token 이 비어 있거나 너무 짧습니다. `npm run token` 으로 하나 만들어 config.json 에 넣으세요.')
  }
  if (cfg.chatToken && (cfg.chatToken.length < 16 || cfg.chatToken === cfg.token)) {
    throw new ConfigError('chatToken 은 16자 이상이고 token 과 달라야 합니다. `npm run token` 으로 하나 더 만드세요.')
  }

  if (!['claude', 'paseo'].includes(cfg.backend)) {
    throw new ConfigError(`backend 는 "claude" 또는 "paseo" 여야 합니다. 지금 값: ${cfg.backend}`)
  }

  const profile = cfg.toolProfiles[cfg.toolProfile]
  if (!profile) {
    const names = Object.keys(cfg.toolProfiles).filter(k => !isComment(k)).join(', ') || '(없음)'
    throw new ConfigError(`toolProfile "${cfg.toolProfile}" 이 toolProfiles 에 없습니다. 있는 것: ${names}`)
  }

  // 옛 형식(allow 를 직접 적음)도 그대로 받아 준다.
  const allow = Array.isArray(profile.allow)
    ? profile.allow.filter(n => !isComment(n))
    : resolveAllow(profile, cfg.toolGroups, cfg.toolProfile)

  // paseo 백엔드는 Paseo 의 mode 로 제어하므로 허용목록이 비어도 된다.
  if (cfg.backend === 'claude' && allow.length === 0) {
    throw new ConfigError(`toolProfile "${cfg.toolProfile}" 에서 쓸 도구가 하나도 안 나왔습니다. groups 나 allow 를 확인하세요.`)
  }

  // 상대 경로는 bridge 폴더 기준으로 푼다. 서비스로 띄워도 같은 곳을 보게 하려는 것.
  cfg.claude.cwd = resolve(root, cfg.claude.cwd)
  // Paseo 는 깃 레포 안의 폴더를 주면 레포 맨 위로 바꿔 버려서 workspace/CLAUDE.md 를 못 읽는다.
  // 그래서 레포 밖 폴더(기본 ~/.even-g2/workspace)를 쓰고, 브리지가 켜질 때 CLAUDE.md 를 거기로 복사한다.
  if (cfg.paseo.cwd) {
    cfg.paseo.cwd = cfg.paseo.cwd.startsWith('~')
      ? join(homedir(), cfg.paseo.cwd.slice(1))
      : resolve(root, cfg.paseo.cwd)
    mkdirSync(cfg.paseo.cwd, { recursive: true })
    copyFileSync(join(root, 'workspace', 'CLAUDE.md'), join(cfg.paseo.cwd, 'CLAUDE.md'))
  }
  cfg.log.dir = resolve(root, cfg.log.dir)
  // 번역 대화록: 남의 말이 들어가니 레포 밖(기본 ~/.even-g2/transcripts)에 둔다
  const td = cfg.transcripts?.dir || '~/.even-g2/transcripts'
  cfg.transcripts = { dir: td.startsWith('~') ? join(homedir(), td.slice(1)) : resolve(root, td) }
  cfg.profile = {
    ...profile,
    name: cfg.toolProfile,
    allow,
    deny: (profile.deny ?? []).filter(n => !isComment(n)),
    readOnly: {
      servers: (cfg.readOnly?.servers ?? []).filter(n => !isComment(n)),
      writeWords: cfg.readOnly?.writeWords,
    },
  }

  // 안경 에이전트가 도는 작업 폴더에 "항상 물어보기·금지" 를 적는다. PC 전체 설정의 허용을 이긴다.
  cfg.guard = buildGuard({ guard: { ask: clean(cfg.guard?.ask), deny: [...clean(cfg.guard?.deny), ...cfg.profile.deny] } }, root)
  cfg.approvals.requireCode = clean(cfg.approvals.requireCode)
  for (const cwd of [cfg.claude.cwd, cfg.paseo.cwd]) {
    if (!cwd) continue
    mkdirSync(cwd, { recursive: true })
    writeGuard(cwd, cfg.guard)
  }

  return cfg
}
