// 맥: 이 프로세스가 dataless 파일(구글 드라이브 데스크톱 등에서 이름만 있고 내용은 클라우드에 있는 파일)을 읽으면
// 운영체제가 내려받아 채우게 한다. 켜지 않으면 읽기가 EDEADLK(Resource deadlock avoided)로 실패할 수 있다.
// setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES=3, IOPOL_SCOPE_PROCESS=0, IOPOL_MATERIALIZE_DATALESS_FILES_ON=2)
// 진입점(CLI·데몬·MCP 서버)의 첫 import 로 불러온다. 데스크톱 확장(.mcpb)은 Node 로 돌아 bun:ffi 가 없으므로 건너뛴다
// (그때도 코멘트 읽기는 readJsonStrict 가 오류를 "0개"로 삼키지 않는다).
import { createRequire } from 'node:module'

export type IoPolicyResult = 'on' | 'skipped' | 'failed'
let result: IoPolicyResult | null = null

export function enableDatalessMaterialization(log: (msg: string) => void = m => process.stderr.write(m + '\n')): IoPolicyResult {
  if (result) return result
  if (process.platform !== 'darwin') return (result = 'skipped')
  let ffi: typeof import('bun:ffi')
  try {
    // 정적 import 금지: Node 번들에서는 여기서 던진다
    ffi = createRequire(import.meta.url)(['bun', 'ffi'].join(':')) as typeof import('bun:ffi')
  } catch {
    log('clipment: bun:ffi 를 쓸 수 없어(Node 실행) dataless 파일 자동 내려받기 설정을 건너뜁니다')
    return (result = 'skipped')
  }
  try {
    const lib = ffi.dlopen('/usr/lib/libSystem.B.dylib', { setiopolicy_np: { args: ['i32', 'i32', 'i32'], returns: 'i32' } })
    const rc = lib.symbols.setiopolicy_np(3, 0, 2)
    if (rc !== 0) throw new Error(`setiopolicy_np 반환값 ${rc}`)
    return (result = 'on')
  } catch (e) {
    log(`clipment: dataless 파일 자동 내려받기 설정 실패(계속 진행): ${e instanceof Error ? e.message : e}`)
    return (result = 'failed')
  }
}

enableDatalessMaterialization()
