# modu Assist Bridge

EVEN G2 안경의 **modu Assist** 앱과 내 PC 의 AI(Paseo · Claude Code)를 잇는 프로그램.

- 안경에서 말로 묻기 → PC 의 Paseo 에이전트가 답 → 안경에 짧게
- 안경에서 Paseo 세션 목록·대화 보기, 세션에 말 전하기
- 받아쓰기(Whisper)를 PC 에서 돌림 — 그래픽카드가 있으면 빠르게, 없으면 CPU 로
- Even 앱의 커스텀 에이전트("Hey Even")로도 쓸 수 있음

휴대폰은 **Tailscale** 로 이 PC 에 닿는다. 포트를 인터넷에 열지 않는다.

## 준비물

- 늘 켜 둘 윈도우 PC (맥용 코드도 들어 있지만 시험은 윈도우에서만 했다)
- [Node.js](https://nodejs.org) 20 이상, Python 3.10 이상
- [Paseo](https://paseo.sh) 앱 + Claude Code (본인 구독으로 로그인)
- [Tailscale](https://tailscale.com) 계정(무료) — PC 와 아이폰에 같은 계정으로

## 설치

AI(Claude Code 등)에게 이 README 를 주고 "설치해 줘" 라고 해도 된다. 직접 하려면:

```powershell
git clone https://github.com/YDSM0530/modu-assist-bridge
cd modu-assist-bridge
npm install

# 1) 받아쓰기(Whisper) — 브리지는 이 위치의 python 을 찾는다
python -m venv $HOME\.even-g2\stt-venv
& $HOME\.even-g2\stt-venv\Scripts\pip install faster-whisper numpy
#    엔비디아 그래픽카드가 있으면:
& $HOME\.even-g2\stt-venv\Scripts\pip install nvidia-cublas-cu12 nvidia-cudnn-cu12

# 2) 설정과 토큰
copy config.example.json config.json
node tools\new-token.mjs        # 나온 값을 config.json 의 "token" 에

# 3) 켜기 (Paseo 앱을 먼저 켜 두고). 이 창은 닫지 않는다
node server.mjs
```

4. 확인: `http://127.0.0.1:18791/healthz` 가 `{"ok":true}`
5. HTTPS 주소 (처음 한 번):
   ```powershell
   tailscale serve --bg --https=443 http://127.0.0.1:18791
   ```
   "Serve is not enabled" 와 링크가 나오면 열어서 **HTTPS certificates 만** 켜고(Funnel 은 끈 채로) 다시 실행.
   `tailscale serve status` 에 나오는 `https://<PC이름>.<tailnet>.ts.net` 이 안경 앱에 넣을 주소다.
6. PC 를 켤 때 자동으로 켜지게: 작업 스케줄러에 "로그온할 때, 이 폴더에서 `node server.mjs`" 를 등록.
   PC 가 잠들면 안경이 못 닿으니 전원 연결 시 절전을 끄는 것도 권한다.
7. 휴대폰: Tailscale 앱 로그인(VPN 켜 두기) → modu Assist 앱 › 연결 에 **주소와 토큰**.

### 토큰이 가진 힘 — 꼭 읽기

토큰을 가진 사람은 이 브리지로 **이 PC 의 Paseo 세션을 전부 읽고, 아무 세션에나 말을 걸어 일을 시킬 수 있다.**
Paseo 세션은 보통 파일을 고치고 명령을 실행할 수 있으니, 토큰은 사실상 **이 PC 의 열쇠**다.

- 토큰은 비밀번호처럼 다룬다. 휴대폰 modu Assist 앱 말고는 어디에도 붙여 넣지 않는다.
- Tailscale 계정(tailnet)에 남의 기기를 들이거나 이 PC 를 남과 공유하지 않는다. `tailscale serve` 주소는 tailnet 안의 모든 기기에서 열린다.
- 새어 나간 것 같으면 `node tools\new-token.mjs` 로 새 토큰을 만들어 `config.json` 에 넣고 브리지를 다시 켠다. 예전 토큰은 그 즉시 막힌다.
- 안경 전용 에이전트는 Paseo `default` 모드로 돈다. Claude Code 가 원래 묻지 않고 하는 일(파일 읽기·검색)은 된다. 명령 실행·파일 쓰기·다른 세션 조작은 막아 두었다(아래 "도구 제한").
  단, PC 의 Claude Code 전체 설정(`~/.claude/settings.json`)에서 **미리 허용해 둔 도구는 안경 에이전트도 묻지 않고 쓴다** — 브리지가 막을 틈이 없다. 거기에 `Bash` 같은 넓은 허용을 넣어 두었다면 빼는 게 안전하다.
- `logs/` 에 질문·답 글자가 남는다(토큰·키는 가림). 남기기 싫으면 `config.json` 의 `log.bodies` 를 `false` 로.

### 지킬 것

- `config.json` 에는 토큰이 들어간다. 남에게 보내거나 git 에 올리지 않는다(`.gitignore` 로 막혀 있음).
- 각자 **자기 PC 에, 자기 Claude 구독으로** 쓴다. 한 PC 를 여럿이 나눠 쓰지 않는다.
- 방화벽 포트를 열지 않는다. 밖에서는 `tailscale serve` 로만 들어온다. Funnel(인터넷 공개)은 켜지 않는다.
- 아이폰은 VPN 을 한 번에 하나만 켠다. 다른 VPN 을 켜면 Tailscale 이 꺼져 안경이 PC 를 못 찾는다.

## 백엔드 두 가지

`config.json` 의 `backend` 로 고른다.

| | `claude` | `paseo` |
|---|---|---|
| 무엇을 부르나 | `claude -p` 를 직접 | Paseo 데몬을 거쳐서 |
| 필요한 것 | Claude Code | Claude Code + **Paseo 앱이 켜져 있을 것** |
| **돌고 있는 내 작업 보기** | ✗ | ✅ "그 작업 어떻게 됐어?" 가 된다 |
| **"현황" 즉답** | ✗ | ✅ AI 를 안 부르고 0.3초 |
| 다른 AI (Codex·Muse 등) | ✗ | ✅ 깔면 `paseo.provider` 만 바꾸면 됨 |
| 도구 제한 | 도구 하나하나 (아래) | 도구 하나하나 (아래, 같은 목록) |
| 이어서 묻기 | session_id + `--resume` | 안경 전용 에이전트 하나를 계속 씀 |

Paseo 를 쓰면 **`paseo`**(기본값), Paseo 없이 Claude Code 만 있으면 **`claude`** 로 바꾼다.

### paseo 백엔드가 하는 일

1. 처음 질문이 오면 Paseo 에 **안경 전용 에이전트**를 하나 만든다 (제목 `Even G2 glasses`). 이후 질문은 전부 그 에이전트에게 보낸다 — 그래서 이어서 묻기가 된다
2. 질문은 `paseo send --prompt-file` 로 보낸다 (한국어가 cmd 인자로 가면 깨지기 때문)
3. 에이전트가 도구를 쓰려고 **승인을 요청하면 브리지가 대신 처리한다** — 허용목록에 있으면 허락, 없으면 거절. **브리지가 만든 에이전트의 요청만** 처리하고, 사람이 직접 돌리는 다른 세션은 절대 건드리지 않는다
4. 답은 `paseo logs` 에서 꺼낸다

"현황", "뭐 하고 있어" 처럼 **짧은 말**(25자 이하)은 AI 를 안 부르고 `paseo ls` 만 읽어서 바로 답한다. 긴 질문은 AI 로 간다 (`status.maxChars`).

## 도구 제한

안경에는 승인 버튼이 없다. 그래서 **물어보는 대신 자동으로 거부**되게 해 두었다. 두 백엔드 모두 같은 허용목록을 쓴다.

도구는 **묶음(toolGroups)** 으로 나눠 놓았고, **프로파일(toolProfiles)** 이 묶음을 골라 쓴다.

| 묶음 | 내용 |
|---|---|
| `ticktick` / `ticktick-read` | 틱틱 (조회+추가·완료 / 조회만) |
| `calendar` / `calendar-read` | 구글 일정 (조회+등록 / 조회만) |
| `paseo-read` | Paseo 에 돌고 있는 작업 보기 (읽기 전용) |

| 프로파일 | 묶음 | 누구용 |
|---|---|---|
| `shared` | ticktick + calendar + paseo-read | **기본값** |
| `readonly` | ticktick-read + calendar-read + paseo-read | 읽기만 |

### 절대 허용하면 안 되는 것

`mcp__paseo__respond_to_permission` — 다른 세션의 승인 요청에 답하는 도구다. 이걸 열면 **안경 음성 한마디로 다른 세션의 위험한 작업(배포·결제 등)을 승인**해 버릴 수 있다. 모든 프로파일의 `deny` 에 들어 있다. 같은 이유로 `send_agent_prompt`(다른 세션에 명령), `kill_agent` 등 다른 세션을 움직이는 도구도 막아 두었다.

### claude 백엔드의 동작

`claude` 에 거는 인자:

- `--tools ""` — 내장 도구 전부 제거 (Bash·Write·Edit·Read·WebFetch 없음)
- `--allowedTools <허용목록>` / `--disallowedTools <차단목록>`
- `--permission-prompts none` — 승인이 필요한 건 **묻지 않고 바로 거부**

`--allowedTools` 는 도구를 **숨기지 않는다.** 모델에게는 다 보이고, **호출할 때 거부**된다. 거부된 건 `logs/` 의 `deniedTools` 에 남는다.

`--strict-mcp-config` 는 쓰지 않는다. 켜면 claude.ai 커넥터(틱틱·일정 등)까지 전부 떨어져 나간다.

## 도구 더 쓰기

다른 MCP 도구를 쓰고 싶으면 `toolGroups` 에 묶음을 하나 만들고 프로파일의 `groups` 에 넣는다. 쓰기를 막고 조회만 열고 싶은 서버는 `readOnly.servers` 에 넣는다(아래).

## 경로

| 메서드 | 경로 | 비고 |
|---|---|---|
| `GET` | `/v1/models` | Even 앱이 Save 때 확인 |
| `POST` | `/v1/chat/completions` | 실제 질문 |
| `GET` | `/healthz` | 상태 확인. 토큰 없이 열려 있고 `{"ok":true}` 만 준다 |

앞의 둘은 `Authorization: Bearer <token>` 이 있어야 한다.

**포트 18791** — 운영 백엔드(3000·8000 계열)와 겹치지 않게 고른 값이다. Even 공식 문서 예시가 쓰는 18789 도 피했다.

## 주요 설정 (`config.json`)

| 키 | 기본값 | 설명 |
|---|---|---|
| `bind` | `127.0.0.1` | 그대로 둔다. 안경은 `tailscale serve` 가 주는 HTTPS 주소로 들어온다(아래 설치 5번) |
| `extraBinds` | `[]` | 옮기는 동안 예전 주소(`100.x`)도 같이 열고 싶을 때만 |
| `token` | — | 두 경로 공통. 16자 미만이면 안 뜬다 |
| `backend` | `paseo` | 위 표 참고 |
| `paseo.model` | `sonnet` | 비우면 Paseo 기본(opus). 안경 질문은 짧아서 sonnet 이 싸고 빠르다 |
| `paseo.mode` | `default` | Paseo 모드. 도구를 쓸 때마다 승인 요청이 오고, 브리지가 허용목록대로 대신 허락·거절한다. `plan` 이면 틱틱 추가 같은 쓰기가 막힌다 |
| `paseo.title` | `Even G2 glasses` | **아스키만.** 한글을 넣으면 Paseo 목록에서 깨진다 |
| `paseo.agentId` | (비움) | 특정 에이전트에 고정하고 싶을 때만 |
| `status.maxChars` | `25` | 이보다 짧은 "현황" 류 질문만 즉답 |
| `reply.maxChars` | `300` | 안경 한 화면이 400~500자 |
| `toolProfile` | `shared` | 위 표 참고 |

## 세션

Even 앱은 **지금 한 말 하나만** 보낸다. 대화 기록도 대화 번호도 안 준다. 그래서 이쪽이 기억해야 한다.

- 키는 Even 이 보내는 `x-openclaw-agent-id` 헤더(기본 `main`)
- `session.idleMs`(1시간) 를 넘겨 쉬면 새 대화
- `"새 대화"`, `"리셋"` 등으로 직접 초기화
- 앞 질문을 처리 중이면 두 번째 질문은 거절한다

## 기록

`logs/bridge-<날짜>.jsonl` 에 한 줄 한 건. 남기기 전에 `Bearer ...`, `sk-ant-...`, 설정의 토큰, 긴 16진수는 가린다. paseo 백엔드는 승인을 허락·거절할 때마다 `paseo.permit_allow` / `paseo.permit_deny` 로 남긴다.

## 실패했을 때

실패·타임아웃·동시 요청 전부 **HTTP 200 + 짧은 한국어 안내문**으로 돌려준다. `choices[0].message.content` 가 비면 안경에 "Network error" 만 뜨고 이유를 알 수 없기 때문이다. 진짜 이유는 `logs/` 에 남는다. 토큰이 틀리면 401, 없는 경로는 404.

## 알려진 함정

- **브리지를 다른 Paseo 에이전트 안에서 띄우면** `PASEO_AGENT_ID` 환경변수를 물려받아 "에이전트가 보낸 메시지"로 처리된다. 브리지는 띄울 때 이 값을 지우게 해 두었다
- **`paseo run` 첫 프롬프트에 뜻 없는 말을 넣으면** 에이전트가 "뭘 할까요?" 하고 되물으며 멈춘다. 그래서 첫 프롬프트는 "되묻지 말고 OK 만 답해라" 로 고정해 두었다

## 쓰기 걸러내기(readOnly)와 안경 규칙 폴더

- `toolGroups` 에 `"서버이름__*"` 한 줄을 쓰면 그 서버 도구가 통째로 열린다. `readOnly.servers` 에 그 서버가 있으면,
  이름을 `_` 로 쪼갠 조각 중 쓰기 단어(create, update, delete, set, sync, send, upload … — `lib/toolgate.mjs`)가 있는 도구는 거절된다.
  거절이 허락보다 우선한다. claude 백엔드는 `*` 패턴을 넘기지 않는다(그 도구들은 막힘).
- 안경 규칙(한국어·짧게·되묻지 않기)은 `workspace/CLAUDE.md` 에 있다. 브리지가 켜질 때 `paseo.cwd`(기본 `~/.even-g2/workspace`)로 복사하고,
  에이전트를 거기서 띄운다. 깃 레포 안 폴더를 주면 Paseo 가 레포 맨 위로 바꿔 버려 규칙을 못 읽는다.
- 브리지를 다른 Paseo 에이전트 안에서 띄우면 `PASEO_WORKSPACE_ID`·`PASEO_AGENT_CWD` 때문에 `--cwd` 가 무시된다. 브리지는 이 값들을 지우고 Paseo 를 부른다.

## 라이선스

MIT. 그냥 쓰고 고쳐도 된다. 대신 아무 보증이 없다 — 쓰다 생긴 문제는 각자 책임.
