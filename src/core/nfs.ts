// node:fs 동기 함수의 얇은 겉싸개: 한글 등 비ASCII 경로를 Buffer 로 바꿔 넘긴다.
// 이유: Bun 1.3.12 는 동기 fs 함수에 비ASCII "문자열" 경로를 주면 호출마다 경로 길이만큼의 네이티브 메모리를 잃는다
// (100자 경로에서 약 280~400바이트/호출, JS 힙에는 안 보임). 구글 드라이브의 "내 드라이브" 를 2초마다 훑는 채널 서버가
// 시간당 약 200MB 씩 커져 맥이 커널 패닉으로 재부팅됐다(2026-12-10). Buffer 경로와 node:fs/promises 는 새지 않고, Bun 1.4.5 는 문자열도 새지 않는다.
// 규칙: src/ 에서 아래 함수는 node:fs 가 아니라 여기서 가져온다 (test/nfs.test.ts 가 검사).
import * as fs from 'node:fs'

const NON_ASCII = /[^\x00-\x7f]/
const enc = (p: unknown) => (typeof p === 'string' && NON_ASCII.test(p) ? Buffer.from(p) : p)

/** 첫 인자만 경로인 함수 */
const one = <F extends (...a: any[]) => any>(f: F): F => ((p: unknown, ...rest: unknown[]) => f(enc(p), ...rest)) as F
/** 앞의 두 인자가 경로인 함수 */
const two = <F extends (...a: any[]) => any>(f: F): F => ((a: unknown, b: unknown, ...rest: unknown[]) => f(enc(a), enc(b), ...rest)) as F

export const existsSync = one(fs.existsSync)
export const chmodSync = one(fs.chmodSync)
export const statSync = one(fs.statSync)
export const lstatSync = one(fs.lstatSync)
export const accessSync = one(fs.accessSync)
export const realpathSync = one(fs.realpathSync as (p: string) => string)
export const readFileSync = one(fs.readFileSync)
export const readdirSync = one(fs.readdirSync)
export const mkdirSync = one(fs.mkdirSync)
export const openSync = one(fs.openSync)
export const writeFileSync = one(fs.writeFileSync)
export const appendFileSync = one(fs.appendFileSync)
export const unlinkSync = one(fs.unlinkSync)
export const rmdirSync = one(fs.rmdirSync)
export const truncateSync = one(fs.truncateSync)
export const statfsSync = one(fs.statfsSync)
export const copyFileSync = two(fs.copyFileSync)
export const renameSync = two(fs.renameSync)
export const linkSync = two(fs.linkSync)
