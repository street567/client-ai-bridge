// 계약 1.24 (SPEC §25.6·§25.7): 맥이 프로젝트를 만들 때 ai.json mac 을 다른 어떤 파일보다 먼저 쓴다
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { initProject, isValid, pendingRequests, projectAiMode, proposeProject, settleProposals } from '../src/core/index.ts'
import { appWrite, iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
let root: string
beforeEach(() => { root = tempRoot() })
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) })

const aiFile = (ref: string) => join(root, ref, 'ai.json')
const setWs = (mode?: string) => writeFileSync(join(root, 'workspace.json'), JSON.stringify({ schema: 1, name: 'ws', created: iso(), ...(mode ? { aiMode: mode } : {}) }))

describe('initProject: ai.json mac 을 가장 먼저', () => {
  test('쓰는 순서 = ai.json → project.json, 내용은 mac · by mac · 스키마 유효', async () => {
    const order: string[] = []
    await initProject('demo', 'T', { trace: s => order.push(s) })
    expect(order).toEqual(['ai.json', 'project.json'])
    const f = JSON.parse(readFileSync(aiFile('demo'), 'utf8'))
    expect(f).toMatchObject({ schema: 1, aiMode: 'mac', by: 'mac' })
    expect(isValid('projectAi', f)).toBe(true)
    expect(Number.isFinite(Date.parse(f.set))).toBe(true)
    // 디스크에서도 먼저 (생성 시각)
    expect(statSync(aiFile('demo')).birthtimeMs).toBeLessThanOrEqual(statSync(join(root, 'demo', 'project.json')).birthtimeMs)
    expect(readdirSync(join(root, 'demo')).sort()).toEqual(['ai.json', 'project.json', 'versions'])
    expect(await projectAiMode('demo')).toEqual({ aiMode: 'mac', source: 'project', macHandlesRequests: true })
  })

  test('project.json 이전 단계가 실패하면 프로젝트도 ai.json 도 남기지 않는다', async () => {
    mkdirSync(join(root, 'broken'))
    writeFileSync(join(root, 'broken', 'versions'), 'x') // versions 폴더를 만들 수 없게
    await expect(initProject('broken')).rejects.toThrow()
    expect(existsSync(aiFile('broken'))).toBe(false)
    expect(existsSync(join(root, 'broken', 'project.json'))).toBe(false)
  })

  test('이미 있는 프로젝트는 그대로 — 옛 프로젝트에 ai.json 을 새로 쓰지 않는다 (사람의 첫 요청 때 앱이 정함)', async () => {
    mkdirSync(join(root, 'old', 'versions'), { recursive: true })
    writeFileSync(join(root, 'old', 'project.json'), JSON.stringify({ schema: 1, id: 'old', title: 'Old', created: iso() }))
    await initProject('old')
    expect(existsSync(aiFile('old'))).toBe(false)
  })

  test('반쯤 만들어진 폴더(ai.json 만 있음)에서 다시 만들면 있는 값을 보존', async () => {
    mkdirSync(join(root, 'half'))
    writeFileSync(aiFile('half'), JSON.stringify({ schema: 1, aiMode: 'lite', set: iso(), by: 'app' }))
    await initProject('half')
    expect(JSON.parse(readFileSync(aiFile('half'), 'utf8')).aiMode).toBe('lite')
    expect(existsSync(join(root, 'half', 'project.json'))).toBe(true)
  })
})

describe('시험 벡터 conformance/project-ai-create.json (맥이 만드는 경로)', () => {
  const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/project-ai-create.json'), 'utf8'))
  const macCases = vectors.cases.filter((c: { creator: string }) => c.creator === 'mac')
  test('맥 사례가 있다', () => { expect(macCases.length).toBeGreaterThanOrEqual(4) })
  for (const c of macCases) {
    test(c.name, async () => {
      setWs(c.workspace === 'auto' ? undefined : c.workspace ?? undefined)
      await initProject('made')
      expect(JSON.parse(readFileSync(aiFile('made'), 'utf8')).aiMode).toBe(c.expected)
    })
  }
})

describe('승인된 제안으로 만든 프로젝트 (§17 → §25.6)', () => {
  test('settleProposals 가 만든 프로젝트는 ai.json mac 이 project.json 보다 먼저', async () => {
    const r = await proposeProject('proposed-one', { title: 'P' })
    if (r.status !== 'proposed') throw new Error('제안이어야 함')
    mkdirSync(join(root, '.clipment', 'proposals'), { recursive: true })
    writeFileSync(join(root, '.clipment', 'proposals', `${r.id}.decision.json`),
      JSON.stringify({ schema: 1, decision: 'approved', decidedBy: 'iPhone', decided: new Date().toISOString() }))
    const ev = await settleProposals()
    expect(ev[0]).toMatchObject({ result: 'created', project: 'proposed-one' })
    const f = JSON.parse(readFileSync(aiFile('proposed-one'), 'utf8'))
    expect(f).toMatchObject({ aiMode: 'mac', by: 'mac' })
    expect(statSync(aiFile('proposed-one')).birthtimeMs).toBeLessThanOrEqual(statSync(join(root, 'proposed-one', 'project.json')).birthtimeMs)
  })
})

describe('ai.json 이 있으면 그것만 본다 (§25.7)', () => {
  test('lite 워크스페이스 안에서 맥이 만든 프로젝트도 요청을 처리한다 (project mac > workspace lite)', async () => {
    setWs('lite')
    await initProject('demo')
    appWrite(root, 'demo', `requests/${uid()}.json`, { schema: 1, type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: '', created: iso(-11 * 60) })
    expect(await projectAiMode('demo')).toMatchObject({ aiMode: 'mac', source: 'project' })
    expect((await pendingRequests(undefined, null)).length).toBe(1)
  })
  test('답글에 gemini-lite 가 섞여도 ai.json mac 이면 mac', async () => {
    await initProject('demo')
    const cid = uid()
    appWrite(root, 'demo', `replies/${cid}/${uid()}.json`, { schema: 1, commentId: cid, author: 'gemini-lite', text: 'x', status: 'done', created: iso() })
    expect(await projectAiMode('demo')).toMatchObject({ aiMode: 'mac', source: 'project' })
  })
})
