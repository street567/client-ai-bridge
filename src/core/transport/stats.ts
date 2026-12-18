// 실제로 쓴 파일 수 (전송 계층이 올린다) — 데몬이 tick 마다 읽어 기록한다
let written = 0
export const noteWrite = () => { written++ }
export function takeWrites(): number { const n = written; written = 0; return n }
