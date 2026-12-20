// 운영체제마다 다른 것(명령 실행 방법, 기본 경로)은 이 폴더에만 둔다.
// 지금은 윈도우만 완성돼 있고, 맥은 mac.mjs 의 할 일을 채우면 된다.
import * as win from './win.mjs'
import * as mac from './mac.mjs'

const impl = process.platform === 'win32' ? win : process.platform === 'darwin' ? mac : null
if (!impl) throw new Error(`지원하지 않는 운영체제입니다: ${process.platform} (윈도우 전용, 맥은 준비 중)`)

export const platform = impl
