// 안경 화면에 맞게 답을 다듬는다.
// G2 는 576x288, 한 줄 27px, 전체 화면에 400~500자가 들어간다(Even Hub 문서 기준).
// 그래서 기본 상한을 300자로 잡았다. 시스템 프롬프트로도 짧게 답하라고 시키지만,
// 모델이 안 지킬 때가 있어서 여기서 한 번 더 자른다.

const MARKDOWN_RULES = [
  [/```[\s\S]*?```/g, ' '],          // 코드블록 통째로 버림
  [/`([^`]+)`/g, '$1'],
  [/^\s{0,3}#{1,6}\s*/gm, ''],       // 제목
  [/\*\*([^*]+)\*\*/g, '$1'],
  [/\*([^*]+)\*/g, '$1'],
  [/__([^_]+)__/g, '$1'],
  [/^\s*[-*+]\s+/gm, ''],            // 글머리표
  [/^\s*\d+\.\s+/gm, ''],            // 번호 목록
  [/^\s*\|.*\|\s*$/gm, ''],          // 표
  [/^\s*[-:|\s]{3,}\s*$/gm, ''],     // 표 구분선
  [/\[([^\]]+)\]\([^)]+\)/g, '$1'],  // 링크
  [/^\s*>\s?/gm, ''],                // 인용
]

export function stripMarkdown(text) {
  let out = text
  for (const [re, to] of MARKDOWN_RULES) out = out.replace(re, to)
  return out
}

/** 글자 수 안에서 되도록 문장 끝에서 자른다. */
export function truncate(text, maxChars) {
  if (text.length <= maxChars) return text
  const head = text.slice(0, maxChars)
  // 마지막 문장 끝(. ! ? 다/요/음 + 마침표)을 찾는다. 절반 뒤에 있을 때만 쓴다.
  const sentenceEnd = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '),
    head.lastIndexOf('.'), head.lastIndexOf('!'), head.lastIndexOf('?'))
  if (sentenceEnd > maxChars * 0.5) return head.slice(0, sentenceEnd + 1).trim()

  const space = head.lastIndexOf(' ')
  const cut = space > maxChars * 0.7 ? head.slice(0, space) : head
  return cut.trim() + '…'
}

export function forGlasses(text, replyCfg) {
  let out = String(text ?? '')
  if (replyCfg.stripMarkdown) out = stripMarkdown(out)
  out = out
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')   // 빈 줄 없앰 — 안경에서는 줄이 아깝다
    .split('\n').map(line => line.trim()).filter(Boolean).join(' ')
    .trim()
  return truncate(out, replyCfg.maxChars)
}
