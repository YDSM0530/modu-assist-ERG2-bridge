# modu Assist ERG2 Bridge (modu-assist-ERG2-bridge)

EVEN G2 안경(ERG2 = **E**ven **R**ealities **G2**)의 **modu Assist** 앱과 내 PC 의 AI(Paseo · Claude Code)를 잇는 프로그램.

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
git clone https://github.com/YDSM0530/modu-assist-ERG2-bridge
cd modu-assist-ERG2-bridge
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

토큰(`token`)을 가진 사람은 이 브리지로 **이 PC 의 Paseo 세션을 전부 읽고, 아무 세션에나 말을 걸어 일을 시킬 수 있다.**
Paseo 세션은 보통 파일을 고치고 명령을 실행할 수 있으니, 토큰은 사실상 **이 PC 의 열쇠**다.

- 토큰은 비밀번호처럼 다룬다. **`token` 은 modu Assist 앱에만** 넣는다.
- Even 기본 앱(Hey Even) 같은 남의 앱에는 **질문만 되는 `chatToken`** 을 따로 만들어 넣는다(`npm run token` 한 번 더). 이 토큰으로는 세션 보기·세션에 말 전하기·승인을 못 한다.
- Tailscale 계정(tailnet)에 남의 기기를 들이거나 이 PC 를 남과 공유하지 않는다. `tailscale serve` 주소는 tailnet 안의 모든 기기에서 열린다.
  tailnet 에 여러 사람이 있으면 `allowedUsers` 에 내 로그인만 적는다.
- 새어 나간 것 같으면 `npm run token` 으로 새 토큰을 만들어 `config.json` 에 넣고 브리지를 다시 켠다. 예전 토큰은 그 즉시 막힌다.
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
| **안경에서 허락하고 시키기** | ✗ (바로 허용 목록만) | ✅ 아래 "도구와 허락" |
| 이어서 묻기 | session_id + `--resume` | 안경 전용 에이전트 하나를 계속 씀 |

Paseo 를 쓰면 **`paseo`**(기본값), Paseo 없이 Claude Code 만 있으면 **`claude`** 로 바꾼다.

### paseo 백엔드가 하는 일

1. 처음 질문이 오면 Paseo 에 **안경 전용 에이전트**를 하나 만든다 (제목 `Even G2 glasses`). 이후 질문은 전부 그 에이전트에게 보낸다 — 그래서 이어서 묻기가 된다
2. 질문은 `paseo send --prompt-file` 로 보낸다 (한국어가 cmd 인자로 가면 깨지기 때문)
3. 에이전트가 도구를 쓰려고 **승인을 요청하면 브리지가 처리한다** — 아래 "도구와 허락". **브리지가 만든 에이전트의 요청만** 처리하고, 사람이 직접 돌리는 다른 세션은 건드리지 않는다
4. 답은 `paseo logs` 에서 꺼낸다

"현황", "뭐 하고 있어" 처럼 **짧은 말**(25자 이하)은 AI 를 안 부르고 `paseo ls` 만 읽어서 바로 답한다. 긴 질문은 AI 로 간다 (`status.maxChars`).

## 도구와 허락

안경 에이전트가 쓰려는 도구는 셋 중 하나로 처리된다.

| | 무엇 | 정하는 곳 |
|---|---|---|
| **바로 함** | 바로 허용 목록에 있는 도구 (틱틱·일정 보기·작업 보기 등) | `toolGroups` · `toolProfiles` |
| **안경에서 허락받고 함** | **목록에 없는 도구 전부** — 명령 실행, 파일 수정, 쓰기 도구, 처음 보는 MCP 도구까지 | 기본값 |
| **금지** | 비밀 파일 읽기(`.env`, `*.key`, `~/.ssh`, 이 브리지의 `config.json` …), 다른 세션 승인을 AI 가 대신 누르기 | `lib/guard.mjs` + `guard.deny` |

- 허락 요청은 modu Assist 앱이 안경에 띄운다. "허락"/"취소" 라고 말하거나 터치로 고른다. `approvals.timeoutMs`(90초) 안에 답이 없으면 거절.
- `approvals.requireCode` 에 적은 무거운 도구는 화면의 숫자까지 말해야 허락된다("허락 7"). 옆 사람 말이나 잘못 알아들은 한마디로 통과하지 않게.
- Even 기본 앱(Hey Even)으로 온 질문은 허락 화면이 없어서, 바로 허용 목록 밖은 거절한다.

### PC 전체 설정과의 관계 (중요)

Claude Code 는 PC 전체 설정(`~/.claude/settings.json`)의 허용(allow)도 같이 읽는다. 거기서 `Bash` 나 `Write` 를 허용해 두었으면 원래는 승인 요청이 안 생긴다.
그래서 브리지는 켤 때마다 안경 작업 폴더(`paseo.cwd`, `claude.cwd`)의 `.claude/settings.json` 에 **항상 물어보기(ask)·금지(deny)** 를 적는다.
우선순위가 금지 > 물어보기 > 허용 이라, **전체 설정에 무엇이 허용돼 있든 안경 에이전트는 반드시 물어보거나 막힌다.** (Claude Code 2.1.352 + Paseo 에서 확인)
이 파일은 브리지가 매번 다시 쓰니 손으로 고치지 말고 `config.json` 의 `guard` 를 고친다.

### 바깥 글은 지시가 아니다

일정 초대장·공유된 할 일·메일·고객 문의·다른 세션 기록처럼 **남이 쓴 글을 에이전트가 읽으면, 그 안에 숨긴 지시에 끌려갈 수 있다**(프롬프트 주입).
그래서 위처럼 바로 허용은 가벼운 것만 두고, 나머지는 사람이 화면을 보고 허락하게 했다. 허락 화면에 **처음 보는 일**이 뜨면 거절한다.
일정 만들기(`create_event`)는 참석자를 넣으면 구글이 메일을 보내 버려서, 읽은 내용을 밖으로 내보내는 통로가 될 수 있다. 그래서 기본 바로 허용에서 뺐다.

### claude 백엔드의 동작

`claude` 에 거는 인자:

- `--tools ""` — 내장 도구 전부 제거 (Bash·Write·Edit·Read·WebFetch 없음)
- `--allowedTools <바로 허용>` / `--disallowedTools <금지>`
- `--permission-prompts none` — 승인이 필요한 건 **묻지 않고 바로 거부** (claude 백엔드는 허락 화면이 없다)

`--strict-mcp-config` 는 쓰지 않는다. 켜면 claude.ai 커넥터(틱틱·일정 등)까지 전부 떨어져 나간다.

## 도구 더 쓰기

다른 MCP 도구를 바로 허용하고 싶으면 `toolGroups` 에 묶음을 하나 만들고 프로파일의 `groups` 에 넣는다. 조회만 바로 허용하고 쓰기는 묻게 하고 싶은 서버는 `readOnly.servers` 에 넣는다(아래).

## 경로

| 메서드 | 경로 | 토큰 | 비고 |
|---|---|---|---|
| `GET` | `/v1/models` | token · chatToken | Even 앱이 Save 때 확인 |
| `POST` | `/v1/chat/completions` | token · chatToken | 실제 질문 (Hey Even) |
| `GET` | `/assist/v1/info` | token | 브리지 버전·기능 |
| `POST` | `/assist/v1/chat` | token | modu Assist 앱 질문 (허락 화면 있음) |
| `GET` | `/assist/v1/sessions` | token | Paseo 세션 목록 |
| `GET`/`POST` | `/assist/v1/sessions/:id/messages` | token | 세션 대화 보기 / 세션에 말 전하기 |
| `GET` | `/assist/v1/approvals` | token | 지금 허락을 기다리는 요청 `{items:[{id, label, head, detail, code, expiresAt}]}` |
| `POST` | `/assist/v1/approvals/:id` | token | `{decision:"allow"\|"deny", code?, via?}` |
| `POST` | `/assist/v1/stt` | token | 받아쓰기(16kHz s16le mono) |
| `GET` | `/healthz` | 없음 | 상태 확인. `{"ok":true}` 만 준다 |

토큰은 `Authorization: Bearer <token>` 으로 보낸다.

**포트 18791** — 운영 백엔드(3000·8000 계열)와 겹치지 않게 고른 값이다. Even 공식 문서 예시가 쓰는 18789 도 피했다.

## 주요 설정 (`config.json`)

| 키 | 기본값 | 설명 |
|---|---|---|
| `bind` | `127.0.0.1` | 그대로 둔다. 안경은 `tailscale serve` 가 주는 HTTPS 주소로 들어온다(아래 설치 5번) |
| `extraBinds` | `[]` | 옮기는 동안 예전 주소(`100.x`)도 같이 열고 싶을 때만 |
| `token` | — | 전부 되는 토큰(modu Assist 앱용). 16자 미만이면 안 뜬다 |
| `chatToken` | (비움) | 질문만 되는 토큰. Even 기본 앱처럼 남의 앱에 넣을 때 |
| `allowedUsers` | `[]` | 테일넷 로그인 목록. 적으면 그 사람만 통과 |
| `approvals.timeoutMs` | `90000` | 허락을 기다리는 시간. 넘으면 거절 |
| `approvals.requireCode` | `[]` | 숫자까지 말해야 허락되는 무거운 도구 |
| `guard.deny` | `[]` | 허락받아도 안 되는 것 더하기 (예: `Read(//c/Users/me/Documents/**)`) |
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

`logs/bridge-<날짜>.jsonl` 에 한 줄 한 건. 남기기 전에 `Bearer ...`, `sk-ant-...`, 설정의 토큰, 긴 16진수는 가린다. paseo 백엔드는 승인을 허락·거절할 때마다 `paseo.permit_allow` / `paseo.permit_deny` 로, 안경에 물어본 것은 `approval.ask` / `approval.allow` / `approval.deny`(누가·왜: user·timeout) 로 남긴다.

## 실패했을 때

실패·타임아웃·동시 요청 전부 **HTTP 200 + 짧은 한국어 안내문**으로 돌려준다. `choices[0].message.content` 가 비면 안경에 "Network error" 만 뜨고 이유를 알 수 없기 때문이다. 진짜 이유는 `logs/` 에 남는다. 토큰이 틀리면 401, 없는 경로는 404.

## 알려진 함정

- **브리지를 다른 Paseo 에이전트 안에서 띄우면** `PASEO_AGENT_ID` 환경변수를 물려받아 "에이전트가 보낸 메시지"로 처리된다. 브리지는 띄울 때 이 값을 지우게 해 두었다
- **`paseo permit ls` 는 도구 이름만 준다**(무슨 명령인지 없음). 허락 화면에 보일 내용은 `paseo logs` 의 아직 안 끝난 도구 호출에서 채운다
- **`paseo run` 첫 프롬프트에 뜻 없는 말을 넣으면** 에이전트가 "뭘 할까요?" 하고 되물으며 멈춘다. 그래서 첫 프롬프트는 "되묻지 말고 OK 만 답해라" 로 고정해 두었다

## 쓰기 걸러내기(readOnly)와 안경 규칙 폴더

- `toolGroups` 에 `"서버이름__*"` 한 줄을 쓰면 그 서버 도구가 통째로 열린다. `readOnly.servers` 에 그 서버가 있으면,
  이름을 `_` 로 쪼갠 조각 중 쓰기 단어(create, update, delete, set, sync, send, upload … — `lib/toolgate.mjs`)가 있는 도구는
  바로 허용하지 않고 안경에서 물어본다. claude 백엔드는 `*` 패턴을 넘기지 않는다(그 도구들은 막힘).
- 안경 규칙(한국어·짧게·되묻지 않기)은 `workspace/CLAUDE.md` 에 있다. 브리지가 켜질 때 `paseo.cwd`(기본 `~/.even-g2/workspace`)로 복사하고,
  에이전트를 거기서 띄운다. 깃 레포 안 폴더를 주면 Paseo 가 레포 맨 위로 바꿔 버려 규칙을 못 읽는다.
- 브리지를 다른 Paseo 에이전트 안에서 띄우면 `PASEO_WORKSPACE_ID`·`PASEO_AGENT_CWD` 때문에 `--cwd` 가 무시된다. 브리지는 이 값들을 지우고 Paseo 를 부른다.

## 라이선스

MIT. 그냥 쓰고 고쳐도 된다. 대신 아무 보증이 없다 — 쓰다 생긴 문제는 각자 책임.
