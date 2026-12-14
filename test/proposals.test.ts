import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { initProject, listProposalEntries, parseProposal, pendingProposals, proposeProject, publishVersion, recentDecided, settleProposals, workspaces } from '../src/core/index.ts'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { tempRoot, uid } from './helpers.ts'

const SPEC = join(import.meta.dir, '../spec')
const saved = { ...process.env }
let base: string, A: string, B: string

/** 워크스페이스 둘 (A = "alpha", B = "beta", B 의 workspace.json 이름은 "Beta Space") */
beforeEach(() => {
  base = tempRoot()
  A = join(base, 'alpha'); B = join(base, 'beta')
  mkdirSync(A, { recursive: true }); mkdirSync(B, { recursive: true })
  writeFileSync(join(B, 'workspace.json'), JSON.stringify({ schema: 1, name: 'Beta Space', created: new Date().toISOString() }))
  delete process.env.CLIPREV_ROOT
  writeFileSync(process.env.CLIPREV_CONFIG!, JSON.stringify({ workspaces: [{ name: 'alpha', path: A }, { name: 'beta', path: B }] }))
  process.env.CLIPMENT_MACHINE = 'TestMac'
  process.env.CLIPREV_AGENT = 'claude'
})
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) })

const pdir = (ws: string) => join(ws, '.clipment', 'proposals')
const phone = (ws: string, id: string, d: Record<string, unknown>) => {
  mkdirSync(pdir(ws), { recursive: true })
  writeFileSync(join(pdir(ws), `${id}.decision.json`), JSON.stringify({ schema: 1, decidedBy: 'iPhone', decided: new Date().toISOString(), ...d }))
}
const tree = (d: string): string[] => existsSync(d) ? readdirSync(d, { recursive: true } as any).map(String).sort() : []
const projectsIn = (ws: string) => readdirSync(ws).filter(n => existsSync(join(ws, n, 'project.json')))

async function validator(name: string) {
  const Ajv = (await import('ajv/dist/2020.js')).default
  return new Ajv({ strict: false, allErrors: true }).compile(JSON.parse(readFileSync(join(SPEC, 'schemas', `${name}.schema.json`), 'utf8')))
}

describe('제안 쓰기 (init/propose)', () => {
  test('어느 워크스페이스에 init 해도 폴더는 없고 스키마에 맞는 제안 파일만 생긴다', async () => {
    const r = await proposeProject('beta/slide-profile-repair', { title: '슬라이드 프로필 수리', note: '메모' })
    expect(r.status).toBe('proposed')
    if (r.status !== 'proposed') throw new Error()
    expect(existsSync(join(B, 'slide-profile-repair'))).toBe(false)
    expect(projectsIn(A)).toEqual([]); expect(projectsIn(B)).toEqual([])
    const file = join(pdir(B), `${r.id}.json`)
    const j = JSON.parse(readFileSync(file, 'utf8'))
    const v = await validator('proposal')
    expect(v(j)).toBe(true)
    expect(j).toMatchObject({ kind: 'create_project', project: 'slide-profile-repair', workspace: 'beta', title: '슬라이드 프로필 수리', by: { agent: 'claude', machine: 'TestMac' } })
    expect(r.message).toContain('아이폰')
    // 다른 워크스페이스에도 아무 것도 안 생김
    expect(tree(A).filter(n => !n.startsWith('workspace.json'))).toEqual([])
  })

  test('같은 slug 의 대기 제안은 중복으로 만들지 않고 같은 id 를 돌려준다', async () => {
    const a = await proposeProject('alpha/dup'); const b = await proposeProject('alpha/dup')
    if (a.status !== 'proposed' || b.status !== 'proposed') throw new Error()
    expect(b.id).toBe(a.id); expect(b.duplicate).toBe(true)
    expect(readdirSync(pdir(A)).filter(n => !n.startsWith('.'))).toEqual([`${a.id}.json`])
    // 다른 워크스페이스는 별개
    const c = await proposeProject('beta/dup'); if (c.status !== 'proposed') throw new Error()
    expect(c.id).not.toBe(a.id)
  })

  test('이미 있는 프로젝트에는 제안하지 않는다', async () => {
    await initProject('alpha/old')
    const r = await proposeProject('alpha/old')
    expect(r.status).toBe('exists')
    expect(existsSync(pdir(A))).toBe(false)
  })

  test('잘못된 slug 와 모호한 워크스페이스는 거부', async () => {
    await expect(proposeProject('alpha/../escape')).rejects.toThrow()
    await expect(proposeProject('alpha/Bad_Slug')).rejects.toThrow()
    await expect(proposeProject('nope/x')).rejects.toThrow()
    await expect(proposeProject('x')).rejects.toThrow() // 워크스페이스가 둘이면 지정해야 함
    expect(tree(pdir(A))).toEqual([])
  })
})

describe('publish 가드', () => {
  test('제안만 있는 프로젝트에 publish 하면 승인 대기 오류, 파일은 하나도 안 생긴다', async () => {
    await proposeProject('alpha/wait')
    const before = [...tree(A), ...tree(B)]
    await expect(publishVersion('alpha/wait', '/nonexistent.mp4')).rejects.toThrow(/승인 대기/)
    expect([...tree(A), ...tree(B)]).toEqual(before)
    expect(existsSync(join(A, 'wait'))).toBe(false)
  })
  test('프로젝트도 제안도 없으면 "프로젝트 없음" 오류, 만들지 않는다', async () => {
    const before = [...tree(A), ...tree(B)]
    await expect(publishVersion('alpha/ghost', '/nonexistent.mp4')).rejects.toThrow(/프로젝트 없음/)
    await expect(publishVersion('ghost2', '/nonexistent.mp4')).rejects.toThrow()
    expect([...tree(A), ...tree(B)]).toEqual(before)
  })
  test('거절된 제안 뒤에는 거절 안내', async () => {
    const r = await proposeProject('alpha/no'); if (r.status !== 'proposed') throw new Error()
    phone(A, r.id, { decision: 'rejected' })
    await expect(publishVersion('alpha/no', '/nonexistent.mp4')).rejects.toThrow(/거절/)
    expect(existsSync(join(A, 'no'))).toBe(false)
  })
  test('승인 뒤에는 publish 직전에 프로젝트가 만들어져 통과한다 (영상 없음 오류까지 진행)', async () => {
    const r = await proposeProject('alpha/ok'); if (r.status !== 'proposed') throw new Error()
    phone(A, r.id, { decision: 'approved' })
    await expect(publishVersion('alpha/ok', '/nonexistent.mp4')).rejects.toThrow(/영상 파일 없음/)
    expect(existsSync(join(A, 'ok', 'project.json'))).toBe(true)
  })
})

describe('결정 실행 (settle)', () => {
  test('승인 → 제안이 놓인 워크스페이스에 프로젝트 생성 + handled 파일(스키마 유효)', async () => {
    const r = await proposeProject('alpha/approved-one', { title: 'T' }); if (r.status !== 'proposed') throw new Error()
    expect(await settleProposals()).toEqual([]) // 결정 전에는 아무 것도 안 함
    expect(projectsIn(A)).toEqual([])
    phone(A, r.id, { decision: 'approved' })
    const ev = await settleProposals()
    expect(ev).toHaveLength(1); expect(ev[0]).toMatchObject({ result: 'created', workspace: 'alpha', project: 'approved-one' })
    expect(JSON.parse(readFileSync(join(A, 'approved-one', 'project.json'), 'utf8'))).toMatchObject({ id: 'approved-one', title: 'T' })
    expect(projectsIn(B)).toEqual([])
    const h = JSON.parse(readFileSync(join(pdir(A), `${r.id}.handled.json`), 'utf8'))
    expect((await validator('proposal-handled'))(h)).toBe(true)
    expect(h.result).toBe('created')
    // 한 번만 실행
    expect(await settleProposals()).toEqual([])
    expect((await pendingProposals())).toEqual([])
  })

  test('moved → 폰이 고른 워크스페이스에만 생성 (workspace.json 이름으로도 찾는다)', async () => {
    const r = await proposeProject('alpha/moved-one'); if (r.status !== 'proposed') throw new Error()
    phone(A, r.id, { decision: 'moved', workspace: 'Beta Space' })
    const ev = await settleProposals()
    expect(ev[0]).toMatchObject({ result: 'created', workspace: 'beta' })
    expect(existsSync(join(B, 'moved-one', 'project.json'))).toBe(true)
    expect(existsSync(join(A, 'moved-one'))).toBe(false)
    const d = await recentDecided({ machine: 'TestMac' })
    expect(d[0]).toMatchObject({ result: 'created', ref: 'beta/moved-one', decision: 'moved' })
    expect(d[0]!.next).toContain('beta/moved-one')
    expect((await recentDecided({ machine: 'OtherMac' }))).toEqual([])
  })

  test('rejected → 아무것도 만들지 않는다', async () => {
    const r = await proposeProject('alpha/rej'); if (r.status !== 'proposed') throw new Error()
    phone(A, r.id, { decision: 'rejected' })
    const ev = await settleProposals()
    expect(ev[0]!.result).toBe('rejected')
    expect(projectsIn(A)).toEqual([]); expect(projectsIn(B)).toEqual([])
    expect(existsSync(join(A, 'rej'))).toBe(false)
    expect((await recentDecided())[0]!.next).toContain('거절')
  })

  test('대상에 같은 프로젝트가 이미 있으면 건드리지 않는다 (exists)', async () => {
    await initProject('beta/there', '원래 제목')
    const r = await proposeProject('alpha/there'); if (r.status !== 'proposed') throw new Error()
    phone(A, r.id, { decision: 'moved', workspace: 'beta' })
    expect((await settleProposals())[0]!.result).toBe('exists')
    expect(JSON.parse(readFileSync(join(B, 'there', 'project.json'), 'utf8')).title).toBe('원래 제목')
  })

  test('등록되지 않은/모호한 이동 대상은 conflict 로 끝나고 아무것도 안 만든다', async () => {
    const r1 = await proposeProject('alpha/c1'); if (r1.status !== 'proposed') throw new Error()
    phone(A, r1.id, { decision: 'moved', workspace: 'unknown-ws' })
    const r2 = await proposeProject('alpha/c2'); if (r2.status !== 'proposed') throw new Error()
    phone(A, r2.id, { decision: 'moved', workspace: '../../outside' }) // 형식 자체가 무효 → 결정 무시
    await settleProposals()
    const h = JSON.parse(readFileSync(join(pdir(A), `${r1.id}.handled.json`), 'utf8'))
    expect(h.result).toBe('conflict')
    expect(existsSync(join(pdir(A), `${r2.id}.handled.json`))).toBe(false) // 형식이 무효인 결정은 아예 무시
    expect(projectsIn(A)).toEqual([]); expect(projectsIn(B)).toEqual([])
    expect(existsSync(join(base, 'outside'))).toBe(false)
  })

  test('오래된 제안: 목록에서 stale, 14일 뒤의 결정은 무효(stale)', async () => {
    const old = new Date(Date.now() - 20 * 24 * 3600_000)
    const r = await proposeProject('alpha/old1', { now: old }); if (r.status !== 'proposed') throw new Error()
    expect((await listProposalEntries({ name: 'alpha', path: A }))[0]!.state).toBe('stale')
    expect(await pendingProposals()).toEqual([])
    phone(A, r.id, { decision: 'approved' }) // 20일 뒤에 결정 → 무효
    expect((await settleProposals())[0]!.result).toBe('stale')
    expect(projectsIn(A)).toEqual([])
  })

  test('이미 처리된 제안의 나중 결정/중복 처리 무시 (먼저 쓴 handled 가 이김)', async () => {
    const r = await proposeProject('alpha/once'); if (r.status !== 'proposed') throw new Error()
    phone(A, r.id, { decision: 'rejected' })
    await settleProposals()
    phone(A, r.id, { decision: 'approved' }) // 덮어쓴 것처럼 보여도 이미 handled
    expect(await settleProposals()).toEqual([])
    expect(projectsIn(A)).toEqual([])
  })
})

describe('신뢰할 수 없는 파일 (경로 이탈 방지)', () => {
  const write = (ws: string, name: string, obj: unknown) => { mkdirSync(pdir(ws), { recursive: true }); writeFileSync(join(pdir(ws), name), JSON.stringify(obj)) }
  const good = (id: string, over: Record<string, unknown> = {}) => ({ schema: 1, id, kind: 'create_project', workspace: 'alpha', project: 'x', title: 'X', by: { agent: 'a', machine: 'm' }, created: new Date().toISOString(), ...over })

  test('slug 에 ../ 가 든 제안·UUID 아닌 id·다른 kind 는 무시되고 아무것도 만들지 않는다', async () => {
    const id1 = uid(), id2 = uid(), id3 = uid()
    write(A, `${id1}.json`, good(id1, { project: '../../evil' })); write(A, `${id1}.decision.json`, { decision: 'approved', decidedBy: 'x', decided: new Date().toISOString() })
    write(A, '../../etc.json', good('../../etc')); // 파일 이름이 UUID 가 아님
    write(A, `${id2}.json`, good(id3)) // id 불일치
    write(A, `${id2}.decision.json`, { decision: 'approved', decidedBy: 'x', decided: new Date().toISOString() })
    write(A, `${id3}.json`, good(id3, { kind: 'delete_project' })); write(A, `${id3}.decision.json`, { decision: 'approved', decidedBy: 'x', decided: new Date().toISOString() })
    expect(await settleProposals()).toEqual([])
    expect(projectsIn(A)).toEqual([]); expect(existsSync(join(base, 'evil'))).toBe(false)
    expect(parseProposal(good(id1, { project: 'a/b' }), id1)).toBeNull()
    expect(parseProposal(good('not-uuid'), 'not-uuid')).toBeNull()
  })

  test('결정의 workspace 가 경로여도 등록된 워크스페이스 밖에는 쓰지 않는다', async () => {
    for (const [i, w] of ['../outside', '/tmp/evil', '..', 'beta/../../x'].entries()) {
      const r = await proposeProject(`alpha/p${i}`); if (r.status !== 'proposed') throw new Error()
      phone(A, r.id, { decision: 'moved', workspace: w })
    }
    await settleProposals()
    expect(projectsIn(A)).toEqual([]); expect(projectsIn(B)).toEqual([])
    expect(existsSync(join(base, 'outside'))).toBe(false); expect(existsSync('/tmp/evil')).toBe(false)
  })

  test('제목·메모의 제어문자는 정리된다', async () => {
    const r = await proposeProject('alpha/clean', { title: 'a\nb\u0000c', note: 'x\ty' }); if (r.status !== 'proposed') throw new Error()
    const j = JSON.parse(readFileSync(join(pdir(A), `${r.id}.json`), 'utf8'))
    expect(j.title).toBe('a b c'); expect(j.note).toBe('x y')
  })
})

describe('구조 보장: 프로젝트 생성 경로', () => {
  test('CLI·MCP 서버 소스는 initProject 를 쓰지 않는다 (제안만)', () => {
    for (const f of ['src/cli.ts', 'src/server.ts']) expect(readFileSync(join(import.meta.dir, '..', f), 'utf8')).not.toMatch(/\binitProject\b/)
  })
  test('CLI init: 폴더를 만들지 않고 제안 id 를 돌려준다, proposals 는 승인 후 만든다', () => {
    const env = { ...process.env, CLIPREV_CONFIG: process.env.CLIPREV_CONFIG!, CLIPMENT_MACHINE: 'TestMac' }
    const cli = join(import.meta.dir, '../src/cli.ts')
    const run = (...a: string[]) => spawnSync(process.execPath, [cli, ...a], { encoding: 'utf8', env })
    const r = run('init', 'alpha/via-cli', '--title', 'CLI', '--json')
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout)
    expect(out.status).toBe('proposed'); expect(out.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(existsSync(join(A, 'via-cli'))).toBe(false)
    phone(A, out.id, { decision: 'approved' })
    expect(run('proposals').stdout).toContain('created')
    expect(existsSync(join(A, 'via-cli', 'project.json'))).toBe(true)
  })
})

describe('MCP', () => {
  test('propose_project 는 폴더를 만들지 않고, 승인되면 wait_for_requests 가 proposals 로 알려 준다', async () => {
    const client = new Client({ name: 't', version: '0' }, { capabilities: {} })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(import.meta.dir, '../src/mcp.ts')],
      env: { ...(process.env as Record<string, string>), CLIPMENT_DAEMON_CONFIG: join(tmpdir(), `clipment-prop-${process.pid}-daemon.json`) },
    }))
    try {
      const txt = (r: any) => JSON.parse(r.content[0].text)
      const p = txt(await client.callTool({ name: 'propose_project', arguments: { project: 'beta/from-mcp', title: 'M' } }))
      expect(p.status).toBe('proposed'); expect(existsSync(join(B, 'from-mcp'))).toBe(false)
      const pub: any = await client.callTool({ name: 'publish_version', arguments: { project: 'beta/from-mcp', video_path: '/nonexistent.mp4' } })
      expect(pub.isError).toBe(true); expect(pub.content[0].text).toContain('승인 대기')
      expect(existsSync(join(B, 'from-mcp'))).toBe(false)
      phone(B, p.id, { decision: 'approved' })
      const w = txt(await client.callTool({ name: 'wait_for_requests', arguments: { timeout_sec: 5 } }))
      expect(w.proposals).toHaveLength(1)
      expect(w.proposals[0]).toMatchObject({ result: 'created', ref: 'beta/from-mcp' })
      expect(existsSync(join(B, 'from-mcp', 'project.json'))).toBe(true)
    } finally { await client.close() }
  })
})

describe('자동 승인 (기본 켜짐, 2026-12-14)', () => {
  test('켜져 있으면 init 이 바로 프로젝트를 만들고 제안 파일은 남기지 않는다 → publish 가능', async () => {
    process.env.CLIPMENT_AUTO_APPROVE = '1'
    const r = await proposeProject('alpha/auto-new', { title: '자동 새 프로젝트' })
    expect(r.status).toBe('created')
    expect(projectsIn(A)).toEqual(['auto-new'])
    expect(JSON.parse(readFileSync(join(A, 'auto-new', 'project.json'), 'utf8')).title).toBe('자동 새 프로젝트')
    expect(tree(pdir(A))).toEqual([])
    expect(r.message).not.toContain('아이폰에서 승인해')
  })

  test('환경변수도 설정 파일도 없으면 기본은 켜짐, daemon.json autoApprove:false 면 제안 방식', async () => {
    const { autoApproveEnabled } = await import('../src/core/proposals.ts')
    delete process.env.CLIPMENT_AUTO_APPROVE
    const cfg = join(base, 'daemon.json')
    process.env.CLIPMENT_DAEMON_CONFIG = cfg
    expect(autoApproveEnabled()).toBe(true)
    writeFileSync(cfg, JSON.stringify({ notify: true }))
    expect(autoApproveEnabled()).toBe(true)
    writeFileSync(cfg, JSON.stringify({ autoApprove: false }))
    expect(autoApproveEnabled()).toBe(false)
    const r = await proposeProject('alpha/needs-ok')
    expect(r.status).toBe('proposed')
    expect(existsSync(join(A, 'needs-ok'))).toBe(false)
    process.env.CLIPMENT_AUTO_APPROVE = 'on' // 환경변수가 설정 파일보다 우선
    expect(autoApproveEnabled()).toBe(true)
  })

  test('자동 승인을 켜기 전에 올라간 대기 제안은 init·publish 때 만들어지고 처리됨(created)으로 닫힌다', async () => {
    process.env.CLIPMENT_AUTO_APPROVE = '0'
    const p = await proposeProject('beta/old-pending', { title: '예전 제안' })
    if (p.status !== 'proposed') throw new Error()
    process.env.CLIPMENT_AUTO_APPROVE = '1'
    const { requireProjectForPublish } = await import('../src/core/proposals.ts')
    await requireProjectForPublish('beta/old-pending')
    expect(projectsIn(B)).toEqual(['old-pending'])
    const handled = JSON.parse(readFileSync(join(pdir(B), `${p.id}.handled.json`), 'utf8'))
    expect(handled.result).toBe('created')
    expect((await pendingProposals()).length).toBe(0)
  })
})
