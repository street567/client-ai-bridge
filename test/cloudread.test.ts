// 구글 드라이브 dataless 파일: 읽기가 EDEADLK 등으로 실패해도 "코멘트 0개"로 보지 않는다 (readJsonStrict · CloudReadError)
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CloudReadError, getComment, getThread, initProject, listComments, listProgress, listReplies, pendingRequests, readJsonStrict, setStrictIo,
} from '../src/core/index.ts'
import { runJob } from '../src/daemon/autorun.ts'
import type { Runner } from '../src/daemon/runner.ts'
import { appWrite, iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
beforeEach(() => {
  process.env.CLIPMENT_HOME = mkdtempSync(join(tmpdir(), 'clipment-cloudread-'))
  process.env.CLIPMENT_MACHINE = 'Test Mac'
})
afterEach(() => { process.env = { ...saved }; setStrictIo(null) })

const ioErr = (code: string) => Object.assign(new Error(`${code}: Resource deadlock avoided`), { code })
/** 이름에 needle 이 들어간 파일만 code 오류로 읽히게 한다 (dataless 흉내) */
const failOn = (needle: string, code = 'EDEADLK') => setStrictIo({
  readFile: async p => { if (p.includes(needle)) throw ioErr(code); return readFile(p, 'utf8') },
})
const comment = (root: string, version = 1) => {
  const cid = uid()
  appWrite(root, 'demo', `comments/${cid}.json`, { schema: 1, version, t: 1, end: null, tag: 'cut', text: '컷', author: 'user', created: iso() })
  return cid
}

describe('readJsonStrict', () => {
  test('없음·JSON 깨짐은 null(예전과 같음), 그 밖의 입출력 오류는 CloudReadError(path, code)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'strict-'))
    expect(await readJsonStrict(join(d, 'none.json'))).toBeNull()
    writeFileSync(join(d, 'half.json'), '{"a":')
    expect(await readJsonStrict(join(d, 'half.json'))).toBeNull()
    writeFileSync(join(d, 'ok.json'), '{"a":1}')
    expect(await readJsonStrict(join(d, 'ok.json'))).toEqual({ a: 1 })
    for (const code of ['EDEADLK', 'EAGAIN', 'EIO', 'ETIMEDOUT']) {
      failOn('ok.json', code)
      const e = await readJsonStrict(join(d, 'ok.json')).catch(x => x)
      expect(e).toBeInstanceOf(CloudReadError)
      expect(e.code).toBe(code)
      expect(e.path).toBe(join(d, 'ok.json'))
    }
  })
})

describe('코멘트 읽기', () => {
  test('코멘트·답글 파일을 못 읽으면 listComments·listReplies·getComment·getThread 가 CloudReadError', async () => {
    const root = tempRoot(); await initProject('demo')
    const a = comment(root), b = comment(root)
    appWrite(root, 'demo', `replies/${a}/${uid()}.json`, { schema: 1, text: '확인', author: 'codex', created: iso() })
    expect((await listComments('demo', { status: 'open' })).length).toBe(2)
    failOn(b)
    await expect(listComments('demo', { status: 'open' })).rejects.toBeInstanceOf(CloudReadError)
    await expect(getComment('demo', b)).rejects.toBeInstanceOf(CloudReadError)
    await expect(getThread('demo', b)).rejects.toBeInstanceOf(CloudReadError)
    failOn('/replies/')
    await expect(listReplies('demo', a)).rejects.toBeInstanceOf(CloudReadError)
    await expect(listComments('demo')).rejects.toBeInstanceOf(CloudReadError)
    // 폴더 나열 실패도 0개가 아니다
    setStrictIo({ readdir: async () => { throw ioErr('EDEADLK') } })
    await expect(listComments('demo')).rejects.toBeInstanceOf(CloudReadError)
  })

  test('없는 코멘트·깨진 JSON 은 예전처럼 건너뜀', async () => {
    const root = tempRoot(); await initProject('demo')
    comment(root)
    appWrite(root, 'demo', `comments/${uid()}.json`, 'x') // JSON 문자열 "x" → 코멘트 아님
    writeFileSync(join(root, 'demo', 'comments', `${uid()}.json`), '{"schema":') // 동기화 중
    expect((await listComments('demo')).length).toBe(1)
    expect(await getComment('demo', uid())).toBeNull()
  })
})

describe('자동 처리', () => {
  const base = { appDir: '/app', bun: '/bin/bun', workDir: tmpdir(), timeoutMs: 60_000, log: () => {} }
  test('코멘트를 못 읽으면 claude 를 띄우지 않고 failed(cloud_offline) — done 으로 끝나지 않는다', async () => {
    const root = tempRoot(); await initProject('demo')
    const cid = comment(root)
    const rid = uid()
    appWrite(root, 'demo', `requests/${rid}.json`, { schema: 1, type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: 'm', created: iso() })
    const r = (await pendingRequests(undefined, null)).find(x => x.id === rid)!
    failOn(cid)
    const calls: string[] = []
    const run: Runner = async cmd => { calls.push(cmd); return { code: 0, signal: null, timedOut: false, output: '' } }
    expect(await runJob(r, 'claude', { ...base, run })).toBe('blocked')
    expect(calls).toEqual([])
    const ev = await listProgress(r.ref, rid)
    expect(ev.map(e => [e.state, e.code])).toEqual([['failed', 'cloud_offline']])
    expect(ev[0]!.message).toContain('EDEADLK')
  })
})

describe('MCP list_comments', () => {
  test('읽을 수 없는 코멘트 파일이 있으면 빈 목록이 아니라 오류', async () => {
    const root = tempRoot(); await initProject('demo')
    comment(root)
    const bad = comment(root)
    chmodSync(join(root, 'demo', 'comments', `${bad}.json`), 0o000) // 다른 프로세스라 주입 대신 EACCES 로 입출력 오류를 만든다
    const client = new Client({ name: 't', version: '0' }, { capabilities: {} })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(import.meta.dir, '../src/mcp.ts')],
      env: { ...(process.env as Record<string, string>), CLIPREV_ROOT: root, CLIPREV_AGENT: 'codex', CLIPMENT_DAEMON_CONFIG: join(root, 'no-daemon.json') },
    }))
    try {
      const res: any = await client.callTool({ name: 'list_comments', arguments: { project: 'demo', status: 'open' } })
      expect(res.isError).toBe(true)
      expect(res.content[0].text).toContain('클라우드 파일을 읽지 못했습니다(EACCES)')
    } finally {
      await client.close()
      chmodSync(join(root, 'demo', 'comments', `${bad}.json`), 0o644)
    }
  }, 30_000)
})
