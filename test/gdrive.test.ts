// 구글 드라이브 REST 전송(2단계): 가짜 드라이브로 전송 왕복·폴백·위치 찾기·인증·변경 감시·중복 처리를 시험한다. 실제 네트워크·키체인은 쓰지 않는다.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CloudReadError, FolderTransport, GDriveApiTransport, RoutedTransport, addComment, addProgress, addReply, initProject, listComments, listRequests, pendingRequests,
  setDriveSession, transportFor, ValidationError, type Workspace,
} from '../src/core/index.ts'
import { createHash } from 'node:crypto'
import { DriveAuth, DriveAuthError, driveLogin, driveLogout, readAccount, macKeychain, parseDrivePath, DriveLocator, DriveApi, XATTR_ITEM_ID } from '../src/core/gdrive/index.ts'
import { Daemon } from '../src/daemon/daemon.ts'
import { DEFAULT_CONFIG } from '../src/daemon/config.ts'
import { backoffMs, GDriveChangeLoop, type DriveChangeEvent, type PageTokenStore } from '../src/daemon/gdrive-changes.ts'
import { Logger } from '../src/daemon/util.ts'
import { FakeDrive, MemKeychain, fakeSession } from './gdrive-helpers.ts'
import { fakeEnv, iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
let drive: FakeDrive
beforeEach(() => { drive = new FakeDrive(); delete process.env.CLIPMENT_GDRIVE })
afterEach(() => { setDriveSession(undefined); process.env = { ...saved } })

const wsOf = (): Workspace => ({ name: 'w', path: mkdtempSync(join(tmpdir(), 'gd-ws-')) })
const dec = (b: Uint8Array | null) => (b ? Buffer.from(b).toString('utf8') : null)
const cid = () => uid()
const replyJson = (id: string, commentId: string) => JSON.stringify({ schema: 1, id, commentId, author: 'ai', text: 'ok', created: iso() })
const lockJson = (id: string, state = 'locked') => JSON.stringify({ schema: 1, id, state, author: 'user', note: '', created: iso() })
const commentJson = (id: string, over: Record<string, unknown> = {}) => JSON.stringify({ schema: 1, id, version: 1, t: 1, text: 'hi', author: 'user', created: iso(), ...over })

function setup(over: Parameters<typeof fakeSession>[1] = {}) {
  const ws = wsOf()
  drive.mkdirs('ws', 'p') // 폰이 이미 올려 둔 프로젝트 폴더
  const f = fakeSession(drive, over)
  const t = new GDriveApiTransport(f.api, f.session.locator)
  return { ws, t, ...f }
}

describe('GDriveApiTransport 왕복', () => {
  test('writeNew 는 없는 하위 폴더를 만들고, 읽기·나열·존재 확인이 맞다', async () => {
    const { ws, t } = setup()
    const id = cid()
    const body = replyJson(uid(), id)
    await t.writeNew(ws, `p/replies/${id}/r1.json`, body)
    expect(drive.text(['ws', 'p', 'replies', id, 'r1.json'])).toBe(body)
    expect(dec(await t.read(ws, `p/replies/${id}/r1.json`))).toBe(body)
    expect(dec(await t.readStrict(ws, `p/replies/${id}/r1.json`))).toBe(body)
    expect(await t.list(ws, `p/replies/${id}`)).toEqual(['r1.json'])
    expect(await t.list(ws, 'p/replies')).toEqual([id])
    expect(await t.list(ws, 'p/nodir')).toEqual([])
    expect(await t.exists(ws, `p/replies/${id}/r1.json`)).toBe(true)
    expect(await t.exists(ws, `p/replies/${id}/none.json`)).toBe(false)
    expect(await t.read(ws, 'p/comments/none.json')).toBeNull()
    expect(t.kind).toBe('gdrive-api')
  })
  test('writeNew: 같은 이름이 있으면 실패(불변), 새 프로젝트 폴더는 만들지 않음', async () => {
    const { ws, t } = setup()
    await t.writeNew(ws, 'p/comments/a.json', commentJson('a'))
    await expect(t.writeNew(ws, 'p/comments/a.json', commentJson('a'))).rejects.toThrow('이미 존재')
    await expect(t.writeNew(ws, 'newproj/comments/a.json', commentJson('a'))).rejects.toThrow('만들지 않습니다')
    expect(drive.find(['ws', 'newproj'])).toBeUndefined()
  })
  test('스키마에 안 맞는 계약 파일은 보내지 않는다 (§18)', async () => {
    const { ws, t } = setup()
    const before = drive.calls.length
    await expect(t.writeNew(ws, 'p/comments/b.json', '{"schema":1,"nope":true}')).rejects.toThrow(ValidationError)
    await expect(t.writeNew(ws, 'p/comments/c.json', 'not json')).rejects.toThrow(ValidationError)
    expect(drive.calls.slice(before).some(c => c.startsWith('POST /files'))).toBe(false)
    await expect(t.writeNew(ws, '../x.json', '{}')).rejects.toThrow(ValidationError)
  })
  test('writeInPlace 는 파일 id 를 유지하고 skipUnchanged 는 같은 내용이면 올리지 않는다', async () => {
    const { ws, t } = setup()
    const lid = uid(), rel = `p/locks/${lid}.json`
    expect(await t.writeInPlace(ws, '.clipment/status/m.json', '{}').catch(e => e)).toBeInstanceOf(Error) // .clipment 폴더가 아직 없으면 만들지 않음
    expect(await t.writeInPlace(ws, rel, lockJson(lid))).toBe(true)
    const id1 = drive.find(['ws', 'p', 'locks', `${lid}.json`])!.id
    const same = lockJson(lid, 'unlocked')
    expect(await t.writeInPlace(ws, rel, same)).toBe(true)
    const n = drive.count('PATCH /files/:id')
    expect(await t.writeInPlace(ws, rel, same, { skipUnchanged: true })).toBe(false)
    expect(drive.count('PATCH /files/:id')).toBe(n)
    await t.writeReplace(ws, rel, lockJson(lid, 'locked'))
    expect(drive.find(['ws', 'p', 'locks', `${lid}.json`])!.id).toBe(id1)
    expect(drive.text(['ws', 'p', 'locks', `${lid}.json`])).toContain('"locked"')
  })
  test('404 는 null, 그 밖의 HTTP·네트워크 오류는 던진다 (CloudReadError)', async () => {
    const { ws, t } = setup()
    drive.put(['ws', 'p', 'comments', 'a.json'], commentJson('a'))
    expect(await t.readStrict(ws, 'p/comments/zzz.json')).toBeNull()
    drive.fail = r => (r === 'GET /files/:id' ? 503 : null)
    const e = await t.readStrict(ws, 'p/comments/a.json').catch(x => x)
    expect(e).toBeInstanceOf(CloudReadError)
    expect(e.code).toBe('HTTP_503')
    drive.fail = r => (r === 'GET /files/:id' ? 'network' : null)
    expect(await t.read(ws, 'p/comments/a.json').catch(x => x)).toBeInstanceOf(CloudReadError)
    drive.fail = r => (r === 'GET /files' ? 500 : null)
    await expect(t.list(ws, 'p/comments', { strict: true })).rejects.toBeInstanceOf(CloudReadError)
  })
  test('캐시된 id 가 404 면 비우고 다시 찾는다', async () => {
    const { ws, t } = setup()
    const a = drive.put(['ws', 'p', 'comments', 'a.json'], commentJson('a'))
    expect(dec(await t.read(ws, 'p/comments/a.json'))).toContain('"a"')
    drive.files.delete(a); drive.put(['ws', 'p', 'comments', 'a.json'], commentJson('a', { text: 'new' }))
    expect(dec(await t.read(ws, 'p/comments/a.json'))).toContain('new')
  })
})

describe('위치 찾기', () => {
  test('경로 해석: 이메일·내 드라이브 아래 이름', () => {
    expect(parseDrivePath('/Users/x/Library/CloudStorage/GoogleDrive-Me@X.com/내 드라이브/a/b')).toEqual({ account: 'me@x.com', parts: ['내 드라이브', 'a', 'b'] })
    expect(parseDrivePath('/Users/x/Documents/a')).toBeNull()
  })
  test('xattr 가 없으면 이름으로 루트부터 걷는다 (캐시되어 두 번째는 목록 호출 없음)', async () => {
    const { ws, session } = setup()
    const id = await session.locator.rootId(ws)
    expect(id).toBe(drive.find(['ws'])!.id)
    const n = drive.count('GET /files')
    await session.locator.rootId(ws)
    expect(drive.count('GET /files')).toBe(n)
  })
  test('xattr 의 item-id 를 확인해 쓰고, 404 면 이름 걷기로 넘어간다', async () => {
    const ws0 = drive.mkdirs('ws')
    const a = setup({ xattr: async () => ws0 })
    expect(await a.session.locator.rootId(a.ws)).toBe(ws0)
    expect(drive.count('GET /files')).toBe(0) // 목록 조회 없이
    const b = setup({ xattr: async () => 'idMISSING1' })
    expect(await b.session.locator.rootId(b.ws)).toBe(ws0)
    expect(drive.count('GET /files')).toBeGreaterThan(0)
  })
  test('따옴표가 든 이름도 안전하게 찾는다', async () => {
    const { ws, session } = setup()
    drive.put(['ws', 'p', "it's.json"], '{}')
    expect((await session.locator.lookup(ws, ['p', "it's.json"]))?.id).toBeDefined()
  })
  test('xattr 이름 상수', () => { expect(XATTR_ITEM_ID).toBe('com.google.drivefs.item-id#S') })
})

describe('RoutedTransport 폴백', () => {
  const mk = () => {
    const s = setup(); const fb: string[] = []
    return { ...s, fb, r: new RoutedTransport(s.t, new FolderTransport(), op => fb.push(op)) }
  }
  test('API 가 되면 폴더에는 쓰지 않는다 / 계약 파일이 아니면 폴더로', async () => {
    const { ws, r } = mk()
    await r.writeNew(ws, 'p/comments/a.json', commentJson('a'))
    expect(drive.text(['ws', 'p', 'comments', 'a.json'])).not.toBeNull()
    expect(existsSync(join(ws.path, 'p/comments/a.json'))).toBe(false)
    await r.writeNew(ws, 'p/project.json', '{"schema":1,"id":"p","title":"t","created":"2026-01-01T00:00:00.000Z"}')
    expect(existsSync(join(ws.path, 'p/project.json'))).toBe(true)
    expect(drive.find(['ws', 'p', 'project.json'])).toBeUndefined()
  })
  test('5xx·네트워크 오류면 폴더로 쓰고 알림은 한 번만', async () => {
    const { ws, r, fb } = mk()
    drive.fail = r2 => (r2.includes('/files') && r2.startsWith('POST') ? 500 : null)
    await r.writeNew(ws, 'p/comments/a.json', commentJson('a'))
    drive.fail = () => 'network'
    await r.writeNew(ws, 'p/comments/b.json', commentJson('b'))
    expect(existsSync(join(ws.path, 'p/comments/a.json'))).toBe(true)
    expect(existsSync(join(ws.path, 'p/comments/b.json'))).toBe(true)
    expect(fb.length).toBe(1)
  })
  test('읽기·나열은 로컬 폴더가 먼저 — 변경 감시가 알린 파일만 폴더에 오기 전까지 API 로 (요청 0건)', async () => {
    const { ws, r } = mk()
    drive.put(['ws', 'p', 'comments', 'remote.json'], commentJson('remote'))
    mkdirSync(join(ws.path, 'p/comments'), { recursive: true }); writeFileSync(join(ws.path, 'p/comments/local.json'), commentJson('local'))
    drive.calls.length = 0
    expect(await r.list(ws, 'p/comments')).toEqual(['local.json'])
    expect(await r.read(ws, 'p/comments/remote.json')).toBeNull()
    expect(await r.exists(ws, 'p/comments/remote.json')).toBe(false)
    expect(drive.calls.length).toBe(0) // 읽기는 드라이브를 부르지 않는다
    expect(dec(await r.fetchChanged(ws, 'p/comments/remote.json'))).toContain('remote')
    expect((await r.list(ws, 'p/comments')).sort()).toEqual(['local.json', 'remote.json'])
    expect(await r.exists(ws, 'p/comments/remote.json')).toBe(true)
    expect(dec(await r.readStrict(ws, 'p/comments/remote.json'))).toContain('remote')
    expect((await r.list(ws, 'p')).includes('comments')).toBe(true)
    drive.fail = () => 'network'
    expect(await r.list(ws, 'p/comments')).toContain('local.json')
  })
  test('hot 파일을 API 로 읽다 실패해도(속도 제한·오류) 던지지 않고 폴더 결과(없음)로 계속한다', async () => {
    const { ws, r } = mk()
    drive.put(['ws', 'p', 'comments', 'a.json'], commentJson('a'))
    await r.fetchChanged(ws, 'p/comments/a.json')
    drive.fail = x => (x === 'GET /files/:id' ? 503 : null)
    expect(await r.readStrict(ws, 'p/comments/a.json')).toBeNull()
    mkdirSync(join(ws.path, 'p/comments'), { recursive: true }); writeFileSync(join(ws.path, 'p/comments/a.json'), commentJson('a'))
    expect(dec(await r.readStrict(ws, 'p/comments/a.json'))).toContain('"a"')
  })
})

describe('전체 흐름 (store → transportFor → 가짜 드라이브)', () => {
  test('코멘트·답글·진행은 API 로 쓰이고, 폰이 올린 요청은 로컬 폴더에 없어도 보이고 진행을 쓸 수 있다', async () => {
    const root = tempRoot()
    const { session } = fakeSession(drive, { parts: ['My Drive', 'ws'] })
    setDriveSession({ ...session, matches: () => true })
    drive.mkdirs('ws', 'demo')
    await initProject('demo') // 폴더 전송 (project.json 은 API 대상이 아님)
    expect(existsSync(join(root, 'demo/project.json'))).toBe(true)
    expect(transportFor({ name: 'x', path: root }).kind).toBe('gdrive-api')
    const c = await addComment('demo', { text: 'hello' })
    expect(drive.text(['ws', 'demo', 'comments', `${c.id}.json`])).toContain('hello')
    expect(existsSync(join(root, 'demo/comments', `${c.id}.json`))).toBe(false)
    expect((await listComments('demo')).map(x => x.id)).toEqual([c.id])
    const rp = await addReply('demo', c.id, { text: 'ok', author: 'ai' } as any)
    expect(drive.text(['ws', 'demo', 'replies', c.id, `${rp.id}.json`])).toContain('"ok"')
    const rid = uid()
    drive.put(['ws', 'demo', 'requests', `${rid}.json`], JSON.stringify({ schema: 1, id: rid, type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: 'm', created: iso() }))
    expect(existsSync(join(root, 'demo/requests', `${rid}.json`))).toBe(false)
    await (transportFor({ name: 'x', path: root }) as RoutedTransport).fetchChanged({ name: 'x', path: root }, `demo/requests/${rid}.json`) // 변경 감시가 알림
    expect((await listRequests('demo')).map(r => r.id)).toEqual([rid])
    expect((await pendingRequests(undefined, null, () => {})).map(r => r.id)).toEqual([rid])
    await addProgress('demo', rid, 'received', 'x', 'claude') // 요청이 로컬에 없어도 "요청 없음" 이 아님
    expect([...drive.files.values()].filter(f => f.parents[0] && drive.files.get(f.parents[0])?.name === rid).length).toBe(1)
  })
  test('CLIPMENT_GDRIVE=0 이거나 다른 계정 폴더면 폴더 전송', async () => {
    const root = tempRoot()
    const { session } = fakeSession(drive)
    setDriveSession({ ...session, matches: () => true })
    process.env.CLIPMENT_GDRIVE = '0'
    expect(transportFor({ name: 'x', path: root }).kind).toBe('folder')
    delete process.env.CLIPMENT_GDRIVE
    setDriveSession({ ...session, matches: () => false })
    expect(transportFor({ name: 'x', path: root }).kind).toBe('folder')
    setDriveSession(null)
    expect(transportFor({ name: 'x', path: root }).kind).toBe('folder')
  })
})

describe('인증', () => {
  test('401 이면 토큰을 새로 받아 한 번 다시 보낸다', async () => {
    const { auth } = fakeSession(drive)
    const api = new DriveApi(auth, { rps: 1_000_000 })
    await api.meta('root', 'id')
    expect(drive.tokenCalls).toBe(1)
    drive.validToken = 'REVOKED' // 서버가 토큰을 무효화
    expect((await api.meta('root', 'id')).id).toBe('root-id')
    expect(drive.tokenCalls).toBe(2)
  })
  test('동시에 여러 요청이 와도 토큰 갱신은 한 번', async () => {
    const { auth } = fakeSession(drive)
    await Promise.all([auth.accessToken(), auth.accessToken(), auth.accessToken()])
    expect(drive.tokenCalls).toBe(1)
  })
  test('리프레시 토큰이 없거나 거부되면 로그인 안내 오류', async () => {
    const kc = new MemKeychain()
    const a = new DriveAuth({ account: 'a@x.com', client: { client_id: 'c', client_secret: 's' }, keychain: kc, fetch: drive.fetch })
    await expect(a.accessToken()).rejects.toBeInstanceOf(DriveAuthError)
    kc.m.set('a@x.com', 'WRONG')
    await expect(a.accessToken()).rejects.toThrow('만료')
  })
  test('키체인: 비밀은 인자가 아니라 표준 입력으로 넘기고, 이상한 문자는 거부', async () => {
    const calls: { cmd: string; args: string[]; stdin?: string }[] = []
    const kc = macKeychain(async (cmd, args, stdin) => { calls.push({ cmd, args, stdin }); return { code: 0, out: args.includes('-w') ? 'RT-secret\n' : '' } })
    await kc.set('me@x.com', '1//abc-DEF_ghi')
    expect(calls[0]!.args).toEqual(['-i'])
    expect(calls[0]!.args.join(' ')).not.toContain('abc')
    expect(calls[0]!.stdin).toContain('add-generic-password -U -s clipment-gdrive -a "me@x.com" -w "1//abc-DEF_ghi"')
    expect(await kc.get('me@x.com')).toBe('RT-secret')
    expect(calls[1]!.args).toEqual(['find-generic-password', '-s', 'clipment-gdrive', '-a', 'me@x.com', '-w'])
    await expect(kc.set('me@x.com', 'a" b')).rejects.toThrow()
    await expect(kc.set('a"b@x.com', 'abc')).rejects.toThrow()
    await kc.remove('me@x.com')
    expect(calls[2]!.args.slice(0, 1)).toEqual(['delete-generic-password'])
  })
})

describe('로그인 (루프백 + PKCE)', () => {
  test('S256 챌린지·state 를 확인하고 토큰을 키체인에, 계정을 파일에 저장 / 로그아웃은 둘 다 지운다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gd-login-')); const accountFile = join(dir, 'gdrive.json')
    const kc = new MemKeychain(); let tokenBody: URLSearchParams | null = null
    const f = async (url: string, init: RequestInit = {}) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) { tokenBody = new URLSearchParams(String(init.body)); return new Response(JSON.stringify({ access_token: 'AT', refresh_token: '1//RT-new', expires_in: 3600 })) }
      if (url.includes('/about')) return new Response(JSON.stringify({ user: { emailAddress: 'Me@X.com' } }))
      return new Response('', { status: 404 })
    }
    let authUrl!: URL
    const email = await driveLogin({
      client: { client_id: 'cid', client_secret: 'sec' }, keychain: kc, fetch: f, accountFile, print: () => {},
      open: url => { authUrl = new URL(url); const q = authUrl.searchParams; void fetch(`${q.get('redirect_uri')}/?code=CODE&state=${q.get('state')}`) },
    })
    expect(email).toBe('Me@X.com')
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authUrl.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive')
    expect(authUrl.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    const v = tokenBody!.get('code_verifier')!
    expect(createHash('sha256').update(v).digest('base64url')).toBe(authUrl.searchParams.get('code_challenge')!)
    expect(tokenBody!.get('code')).toBe('CODE')
    expect(kc.m.get('Me@X.com')).toBe('1//RT-new')
    expect(readAccount(accountFile)).toBe('Me@X.com')
    expect(await driveLogout(kc, accountFile)).toBe('Me@X.com')
    expect(kc.m.size).toBe(0)
    expect(readAccount(accountFile)).toBeNull()
  })
  test('state 가 틀린 콜백은 무시하고, 리프레시 토큰이 없으면 실패', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gd-login-'))
    const f = async (url: string) => (url.includes('token') ? new Response(JSON.stringify({ access_token: 'AT' })) : new Response('{}'))
    await expect(driveLogin({
      client: { client_id: 'c', client_secret: 's' }, keychain: new MemKeychain(), fetch: f, accountFile: join(dir, 'g.json'), print: () => {},
      open: async url => { const q = new URL(url).searchParams; const base = q.get('redirect_uri')!; const bad = await fetch(`${base}/?code=X&state=WRONG`); expect(bad.status).toBe(400); void fetch(`${base}/?code=C&state=${q.get('state')}`) },
    })).rejects.toThrow('리프레시 토큰')
  })
})

describe('변경 감시', () => {
  const memTokens = (): PageTokenStore & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, get: a => m.get(a) ?? null, set: (a, t) => { m.set(a, t) } } }
  const mkLoop = (ws: Workspace, over: Partial<ConstructorParameters<typeof GDriveChangeLoop>[0]> = {}) => {
    const f = fakeSession(drive)
    const events: DriveChangeEvent[] = []
    const tokens = memTokens()
    const loop = new GDriveChangeLoop({ session: f.session, workspaces: () => [ws], onChange: async e => { events.push(e) }, tokens, sleep: async () => {}, ...over })
    return { loop, events, tokens, ...f }
  }
  test('첫 호출은 시작 토큰만 받고, 이후 새 코멘트·요청·답글만 알린다 (그 밖의 파일·워크스페이스 밖은 무시)', async () => {
    const ws = wsOf(); drive.mkdirs('ws', 'p')
    drive.put(['ws', 'p', 'comments', 'old.json'], '{}')
    const { loop, events, tokens } = mkLoop(ws)
    await loop.step()
    expect(events).toEqual([])
    expect(tokens.m.get('me@x.com')).toBe(String(drive.changeLog.length))
    drive.put(['ws', 'p', 'comments', 'c1.json'], commentJson('c1'))
    drive.put(['ws', 'p', 'requests', 'r1.json'], '{}')
    drive.put(['ws', 'p', 'replies', 'c1', 'x1.json'], '{}')
    drive.put(['ws', 'p', 'video.json'], '{}')            // 관련 없는 위치
    drive.put(['ws', 'p', 'progress', 'r1', 'g.json'], '{}') // 맥이 쓰는 종류
    drive.put(['other', 'p', 'comments', 'z.json'], '{}')    // 등록 안 된 폴더
    await loop.step()
    expect(events.map(e => `${e.kind}:${e.rel}`).sort()).toEqual(['comment:p/comments/c1.json', 'reply:p/replies/c1/x1.json', 'request:p/requests/r1.json'])
  })
  test('호출은 겹치지 않는다 (느린 서버에서도 동시 1)', async () => {
    const ws = wsOf(); drive.mkdirs('ws', 'p'); drive.delayMs = 15
    let n = 0
    const { loop } = mkLoop(ws, { sleep: async () => { if (++n >= 4) loop.stop() } })
    drive.put(['ws', 'p', 'comments', 'a.json'], '{}')
    await loop.step() // 토큰
    for (let i = 0; i < 6; i++) drive.put(['ws', 'p', 'comments', `c${i}.json`], '{}')
    await loop.run()
    expect(drive.maxInflight).toBe(1)
  })
  test('5xx·네트워크 오류는 30s·60s·120s… 최대 5분으로 늦추고, 성공하면 5초로 돌아온다', async () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000])
    const ws = wsOf(); drive.mkdirs('ws', 'p')
    const waits: number[] = []
    const { loop, tokens } = mkLoop(ws, { sleep: async ms => { waits.push(ms); if (waits.length >= 6) loop.stop() } })
    tokens.m.set('me@x.com', '0')
    let k = 0
    drive.fail = r => (r === 'GET /changes' ? (++k === 1 ? 500 : k === 2 ? 503 : k === 3 ? 'network' : null) : null)
    await loop.run()
    expect(waits.slice(0, 4)).toEqual([30_000, 60_000, 120_000, 5000])
  })
  test('처리에 실패하면 페이지 토큰을 앞으로 보내지 않고, 다음에 같은 변경을 다시 준다', async () => {
    const ws = wsOf(); drive.mkdirs('ws', 'p')
    let boom = true; const seen: string[] = []
    const { loop, tokens } = mkLoop(ws, { onChange: async e => { if (boom) throw new Error('읽기 실패'); seen.push(e.rel) } })
    await loop.step()
    const t0 = tokens.m.get('me@x.com')!
    drive.put(['ws', 'p', 'comments', 'a.json'], commentJson('a'))
    await expect(loop.step()).rejects.toThrow('읽기 실패')
    expect(tokens.m.get('me@x.com')).toBe(t0)
    boom = false
    await loop.step()
    expect(seen).toEqual(['p/comments/a.json'])
    expect(tokens.m.get('me@x.com')).toBe(String(drive.changeLog.length))
    await loop.step()
    expect(seen.length).toBe(1) // 다시 오지 않음
  })
  test('여러 쪽(nextPageToken)을 모두 처리하고 마지막에 새 토큰', async () => {
    const ws = wsOf(); drive.mkdirs('ws', 'p')
    const { loop, events } = mkLoop(ws)
    await loop.step()
    for (let i = 0; i < 5; i++) drive.put(['ws', 'p', 'comments', `c${i}.json`], '{}')
    await loop.step()
    expect(events.length).toBe(5)
  })
  test('API 와 폴더로 같은 요청이 모두 도착해도 한 번만 처리한다 (데몬 알림 1회)', async () => {
    const root = tempRoot(); process.env.CLIPMENT_HOME = mkdtempSync(join(tmpdir(), 'gd-home-'))
    const f = fakeSession(drive); setDriveSession({ ...f.session, matches: () => true })
    drive.mkdirs('ws', 'demo')
    await initProject('demo')
    const ws = { name: root.split('/').pop()!, path: root }
    const notes: string[] = []
    const d = new Daemon({ env: fakeEnv(), notifier: async (t, b) => { notes.push(b) }, runner: async () => ({ code: 0, signal: null, timedOut: false, output: '' }), config: () => ({ ...DEFAULT_CONFIG, autoRun: 'off', renderTimeline: false }), noWatch: true, logger: new Logger(join(root, '..', 'd.log')), appDir: process.cwd() })
    let woke = 0; const origWake = d.wake; d.wake = () => { woke++; origWake() }
    const loop = new GDriveChangeLoop({ session: f.session, workspaces: () => [ws], tokens: memTokens(), sleep: async () => {}, onChange: async ev => { await (transportFor(ev.ws) as RoutedTransport).fetchChanged(ev.ws, ev.rel); d.wake() } })
    await loop.step(); await d.tick()
    const rid = uid()
    const body = JSON.stringify({ schema: 1, id: rid, type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: 'm', created: iso() })
    drive.put(['ws', 'demo', 'requests', `${rid}.json`], body)
    await loop.step()
    expect(woke).toBe(1)
    expect(await d.tick()).toBe(true)
    expect(notes.length).toBe(1)
    mkdirSync(join(root, 'demo/requests'), { recursive: true }); writeFileSync(join(root, 'demo/requests', `${rid}.json`), body) // 폴더 동기화가 뒤늦게 도착
    await d.tick(); await d.tick()
    expect(notes.length).toBe(1)
    expect((await pendingRequests(undefined, null, () => {})).filter(r => r.id === rid).length).toBe(1)
  })
})
