// 연결 토큰 하나 만들기: node tools/new-token.mjs
import { randomBytes } from 'node:crypto'
console.log(randomBytes(24).toString('base64url'))
