// clipment drive login|logout|status — 구글 드라이브 REST 로그인
import { ValidationError } from './core/index.ts'
import { OAUTH_HELP, driveLogin, driveLogout, loadOAuthClient, macKeychain, oauthClientPath, readAccount, type Keychain } from './core/gdrive/auth.ts'
import { gdriveDisabled } from './core/gdrive/session.ts'
import { workspaces } from './core/index.ts'
import { parseDrivePath } from './core/gdrive/locate.ts'

export async function driveCmd(sub: string | undefined, keychain: Keychain = macKeychain()): Promise<void> {
  switch (sub) {
    case 'login': {
      const client = loadOAuthClient()
      if (!client) {
        console.error(`${oauthClientPath()} 가 없거나 형식이 틀립니다.\n\n${OAUTH_HELP}`)
        process.exitCode = 1
        return
      }
      const email = await driveLogin({ client, keychain })
      console.log(`로그인됨: ${email} (리프레시 토큰은 키체인 clipment-gdrive 에 저장). 이 계정의 구글 드라이브 폴더에 있는 워크스페이스부터 API 로 읽고 씁니다.`)
      console.log('데몬이 켜져 있으면 다시 시작하세요: clipment daemon restart')
      return
    }
    case 'logout': {
      const a = await driveLogout(keychain)
      console.log(a ? `로그아웃: ${a} (키체인 항목 삭제). 구글 쪽 접근 권한은 https://myaccount.google.com/permissions 에서 취소할 수 있습니다.` : '로그인 상태가 아니었습니다.')
      return
    }
    case 'status':
    case undefined: {
      const a = readAccount()
      const client = loadOAuthClient()
      console.log(`클라이언트 설정: ${client ? '있음' : `없음 (${oauthClientPath()})`}`)
      console.log(`로그인: ${a ?? '안 됨'}${a && !(await keychain.get(a)) ? ' (키체인에 토큰이 없습니다 — drive login 다시)' : ''}`)
      if (gdriveDisabled()) console.log('CLIPMENT_GDRIVE=0 — API 를 쓰지 않습니다')
      if (a) {
        const ws = workspaces().map(w => ({ name: w.name, drive: parseDrivePath(w.path)?.account }))
        const mine = ws.filter(w => w.drive === a.toLowerCase())
        console.log(`API 로 다루는 워크스페이스: ${mine.length ? mine.map(w => w.name).join(', ') : '없음'}${ws.length > mine.length ? ` (그 밖 ${ws.length - mine.length}개는 로컬 폴더)` : ''}`)
      }
      return
    }
    default:
      throw new ValidationError('drive 하위 명령: login|logout|status')
  }
}
