import { describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { NotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { initProject } from '../src/core/index.ts'
import { appWrite, iso, tempRoot, uid } from './helpers.ts'

const MCP = join(import.meta.dir, '../src/mcp.ts') // 릴레이 → 번들 server.ts (autoUpdate 꺼짐)
const BUN = process.execPath
// 개발자 맥의 실제 daemon.json(autoUpdate)이 테스트에 영향을 주지 않게 빈 설정을 가리킨다
const NO_CFG = { CLIPMENT_DAEMON_CONFIG: join(tmpdir(), `clipment-mcp-test-${process.pid}-daemon.json`) }

async function connect(env: Record<string, string>) {
  const client = new Client({ name: 't', version: '0' }, { capabilities: {} })
  const transport = new StdioClientTransport({
    command: BUN, args: [MCP],
    env: { ...(process.env as Record<string, string>), ...NO_CFG, ...env },
  })
  await client.connect(transport)
  return client
}
const text = (r: any) => JSON.parse(r.content[0].text)

describe('mcp server', () => {
  test('편집 타임라인 도구: timeline_get/apply/render, resource_add/resources_list, render_timeline 요청', async () => {
    const root = tempRoot()
    await initProject('demo')
    const clip = join(root, 'src.mp4')
    spawnSync('/opt/homebrew/bin/ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=15:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2', '-shortest', '-pix_fmt', 'yuv420p', clip])
    const c = await connect({ CLIPREV_ROOT: root, CLIPREV_AGENT: 'codex' })
    try {
      expect(text(await c.callTool({ name: 'timeline_get', arguments: { project: 'demo' } })).exists).toBe(false)
      const res = text(await c.callTool({ name: 'resource_add', arguments: { project: 'demo', path: clip, id: 'r-src' } }))
      expect(res).toMatchObject({ id: 'r-src', kind: 'video', path: 'resources/src.mp4' })
      const noCanvas: any = await c.callTool({ name: 'timeline_apply', arguments: { project: 'demo', ops: [{ op: 'add_track', track: { id: 'm', items: [] } }] } })
      expect(noCanvas.isError).toBe(true)
      const a = text(await c.callTool({ name: 'timeline_apply', arguments: { project: 'demo', canvas: { width: 90, height: 160, fps: 10 }, note: '첫 컷', ops: [
        { op: 'add_track', track: { id: 'm', items: [{ id: 'clip', kind: 'video', src: 'r-src', start: 0, end: 1.5, sourceIn: 0.2 }] } },
        { op: 'split_item', item: 'clip', at: 1, newId: 'clip-b' },
      ] } }))
      expect(a.rev).toBe(0)
      // 적용 못 하는 연산이 있으면 아무것도 쓰지 않는다
      const bad: any = await c.callTool({ name: 'timeline_apply', arguments: { project: 'demo', ops: [{ op: 'remove_item', item: 'clip-b' }, { op: 'update_item', item: 'nope', set: { volume: 1 } }] } })
      expect(bad.isError).toBe(true)
      expect(bad.content[0].text).toContain('not_found')
      const g = text(await c.callTool({ name: 'timeline_get', arguments: { project: 'demo' } }))
      expect(g.exists).toBe(true)
      expect(g.head).toBe(a.edit)
      expect(g.timeline.tracks[0].items.map((i: any) => i.id)).toEqual(['clip', 'clip-b'])
      expect(g.resources[0]).toMatchObject({ id: 'r-src', available: true })
      expect(g.resources[0]).not.toHaveProperty('path')
      expect(text(await c.callTool({ name: 'resources_list', arguments: { project: 'demo' } }))[0].path).toBe('resources/src.mp4')
      const pv = text(await c.callTool({ name: 'timeline_render', arguments: { project: 'demo', out_path: join(root, 'pv.mp4') } }))
      expect(pv.out).toBe(join(root, 'pv.mp4'))
      expect(pv.duration).toBe(1.5)
      const rid = uid()
      appWrite(root, 'demo', `requests/${rid}.json`, { schema: 1, type: 'render_timeline', version: 0, head: a.edit, commentIds: null, agent: '', message: '', created: iso() })
      const w = text(await c.callTool({ name: 'wait_for_requests', arguments: { timeout_sec: 2 } }))
      expect(w.requests.map((r: any) => [r.id, r.type, r.head, r.editModel])).toEqual([[rid, 'render_timeline', a.edit, true]])
      const done = text(await c.callTool({ name: 'timeline_render', arguments: { project: 'demo', request_id: rid, head: a.edit } }))
      expect(done).toMatchObject({ outcome: 'done', version: 1 })
      const again = text(await c.callTool({ name: 'timeline_render', arguments: { project: 'demo', request_id: rid } }))
      expect(again.outcome).toBe('skipped')
      // 1.18 (§22): publish=true 는 영상 없는 버전, get_frame 은 그 버전에서 한 프레임 합성, export=true 는 내보내기
      const live = text(await c.callTool({ name: 'timeline_render', arguments: { project: 'demo', publish: true } }))
      expect(live).toMatchObject({ version: 2, live: true, reused: false, resources: ['r-src'] })
      const fr: any = await c.callTool({ name: 'get_frame', arguments: { project: 'demo', version: 2, t: 0.5 } })
      expect(fr.content[0].mimeType).toBe('image/jpeg')
      const ex = text(await c.callTool({ name: 'timeline_render', arguments: { project: 'demo', export: true, version: 2 } }))
      expect(ex.export).toMatchObject({ version: 2, codec: 'h264' })
    } finally {
      await c.close()
    }
  }, 180000)

  test('timeline_init: 새 프로젝트는 canvas, 기존 영상 버전은 from_latest(원본 우선)로 시작', async () => {
    const root = tempRoot()
    await initProject('fresh')
    await initProject('old')
    const clip = join(root, 'src.mp4')
    spawnSync('/opt/homebrew/bin/ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=15:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2', '-shortest', '-pix_fmt', 'yuv420p', clip])
    const c = await connect({ CLIPREV_ROOT: root, CLIPREV_AGENT: 'codex' })
    try {
      // 새 프로젝트 (영상 버전 없음): init → resource_add → timeline_apply → timeline_render(publish)
      const none: any = await c.callTool({ name: 'timeline_init', arguments: { project: 'fresh', from_latest: true } })
      expect(none.isError).toBe(true)
      expect(none.content[0].text).toContain('canvas')
      const i = text(await c.callTool({ name: 'timeline_init', arguments: { project: 'fresh', canvas: { width: 160, height: 284, fps: 15 } } }))
      expect(i).toMatchObject({ existed: false, rev: 0 })
      expect(i.timeline.tracks).toEqual([])
      text(await c.callTool({ name: 'resource_add', arguments: { project: 'fresh', path: clip, id: 'r-src' } }))
      text(await c.callTool({ name: 'timeline_apply', arguments: { project: 'fresh', note: '첫 컷', ops: [
        { op: 'add_track', track: { id: 'main', kind: 'video', items: [{ id: 'clip-1', kind: 'video', src: 'r-src', start: 0, end: 2, sourceIn: 0 }] } },
      ] } }))
      expect(text(await c.callTool({ name: 'timeline_render', arguments: { project: 'fresh', publish: true, note: '첫 버전' } }))).toMatchObject({ version: 1, live: true })
      expect(text(await c.callTool({ name: 'timeline_init', arguments: { project: 'fresh', canvas: { width: 90, height: 160, fps: 10 } } })).existed).toBe(true)
      // 기존 영상 버전 프로젝트: 사람이 요청하면 최신 버전 영상(원본 우선)으로
      text(await c.callTool({ name: 'publish_version', arguments: { project: 'old', video_path: clip, note: 'n' } }))
      const both: any = await c.callTool({ name: 'timeline_init', arguments: { project: 'old', from_latest: true, canvas: { width: 90, height: 160, fps: 10 } } })
      expect(both.isError).toBe(true)
      const o = text(await c.callTool({ name: 'timeline_init', arguments: { project: 'old', from_latest: true } }))
      expect(o).toMatchObject({ existed: false, version: 1, from: 'original' })
      expect(o.timeline.canvas).toMatchObject({ width: 160, height: 284 })
      expect(o.timeline.tracks[0].items[0]).toMatchObject({ id: 'clip-1', src: o.resource, start: 0, sourceIn: 0 })
      const g = text(await c.callTool({ name: 'timeline_get', arguments: { project: 'old' } }))
      expect(g.resources[0]).toMatchObject({ id: o.resource, available: true })
      // 원본으로 기초 구조 (1.19): resource_add paths(넣은 순서) → timeline_init from_sources (기본 captured: 촬영 시간순)
      await initProject('base')
      const late = join(root, 'late.mp4'), early = join(root, 'early.mp4')
      spawnSync('/opt/homebrew/bin/ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=15:duration=1', '-metadata', 'creation_time=2026-11-30T10:00:00Z', '-pix_fmt', 'yuv420p', late])
      spawnSync('/opt/homebrew/bin/ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=15:duration=1', '-metadata', 'creation_time=2026-11-29T10:00:00Z', '-pix_fmt', 'yuv420p', early])
      const added = text(await c.callTool({ name: 'resource_add', arguments: { project: 'base', paths: [late, early] } }))
      expect(added.map((r: any) => r.captured)).toEqual(['2026-11-30T10:00:00.000Z', '2026-11-29T10:00:00.000Z'])
      const b = text(await c.callTool({ name: 'timeline_init', arguments: { project: 'base', from_sources: true } }))
      expect(b).toMatchObject({ existed: false, order: 'captured', used: [added[1].id, added[0].id] })
      expect(b.timeline.tracks[0].items.map((x: any) => [x.src, x.start, x.end])).toEqual([[added[1].id, 0, 1], [added[0].id, 1, 2]])
    } finally {
      await c.close()
    }
  }, 180000)

  test('tools: e2e flow incl. frame, wait, reply, progress; type whitelist', async () => {
    const root = tempRoot()
    await initProject('demo')
    const FF = '/opt/homebrew/bin/ffmpeg'
    const clip = join(root, 'src.mp4')
    spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=2', '-pix_fmt', 'yuv420p', clip])
    const c = await connect({ CLIPREV_ROOT: root, CLIPREV_AGENT: 'codex' })
    try {
      const tools = (await c.listTools()).tools.map(t => t.name).sort()
      expect(tools).toEqual(['add_comment', 'add_post_target', 'daemon_status', 'get_frame', 'get_posts', 'get_preferences', 'get_thread', 'health', 'index_root', 'list_comments', 'list_projects', 'list_proposals', 'list_versions', 'list_workspaces', 'preview_quality', 'propose_project', 'publish_version', 'reorder_post_targets', 'reply', 'report_progress', 'resource_add', 'resources_list', 'script_get', 'script_set', 'set_preferences', 'timeline_apply', 'timeline_get', 'timeline_init', 'timeline_render', 'upload_version', 'voice_generate', 'wait_for_requests', 'write_post'])
      const lp = text(await c.callTool({ name: 'list_projects', arguments: {} }))
      expect(lp[0].id).toBe('demo')
      expect(lp[0].aiMode).toEqual({ aiMode: 'mac', source: 'project' })
      const meta = text(await c.callTool({ name: 'publish_version', arguments: { project: 'demo', video_path: clip, note: 'n' } }))
      expect(meta.version).toBe(1)

      const cid = uid()
      appWrite(root, 'demo', `comments/${cid}.json`, { schema: 1, version: 1, t: 1, end: null, tag: 'cut', text: '컷', author: 'user', created: iso() })
      const rid = uid()
      appWrite(root, 'demo', `requests/${rid}.json`, { schema: 1, type: 'apply_feedback', version: 1, commentIds: null, agent: 'codex', message: '', created: iso() })
      appWrite(root, 'demo', `requests/${uid()}.json`, { schema: 1, type: 'exec', version: 1, agent: 'codex', message: 'rm -rf ~', created: iso() })

      const w = text(await c.callTool({ name: 'wait_for_requests', arguments: { timeout_sec: 3 } }))
      expect(w.requests.map((r: any) => r.id)).toEqual([rid])
      expect(w.requests[0].project).toBe('demo')
      expect(w.requests[0].aiMode).toEqual({ aiMode: 'mac', source: 'project' }) // 맥이 영상 버전을 게시함 → 기록으로 mac (SPEC §25)

      const fr: any = await c.callTool({ name: 'get_frame', arguments: { project: 'demo', commentId: cid } })
      expect(fr.content[0].type).toBe('image')
      expect(fr.content[0].mimeType).toBe('image/jpeg')

      await c.callTool({ name: 'report_progress', arguments: { project: 'demo', requestId: rid, state: 'received' } })
      await c.callTool({ name: 'report_progress', arguments: { project: 'demo', requestId: rid, state: 'working', message: '1/1' } })
      const w2 = text(await c.callTool({ name: 'wait_for_requests', arguments: { timeout_sec: 0 } }))
      expect(w2.requests).toEqual([])
      expect(w2.timedOut).toBe(true)

      const rep = text(await c.callTool({ name: 'reply', arguments: { project: 'demo', commentId: cid, text: '반영', status: 'done', fixedIn: 2 } }))
      expect(rep.author).toBe('codex')
      const open = text(await c.callTool({ name: 'list_comments', arguments: { project: 'demo', status: 'open' } }))
      expect(open).toEqual({ project: 'demo', aiMode: { aiMode: 'mac', source: 'project' }, comments: [] })
      const bad: any = await c.callTool({ name: 'get_thread', arguments: { project: 'demo', commentId: '../../x' } })
      expect(bad.isError).toBe(true)
    } finally {
      await c.close()
    }
  }, 30000)

  test('대본 도구: script_get/script_set/voice_generate + apply_script 요청', async () => {
    const root = tempRoot()
    await initProject('demo')
    const home = join(root, '..', `mcp-home-${uid()}`)
    const c = await connect({ CLIPREV_ROOT: root, CLIPREV_AGENT: 'codex', CLIPMENT_TTS_ENGINE: 'openai', CLIPMENT_HOME: home, CLIPMENT_DAEMON_CONFIG: join(home, 'd.json') })
    try {
      expect(text(await c.callTool({ name: 'script_get', arguments: { project: 'demo' } })).exists).toBe(false)
      const set = text(await c.callTool({ name: 'script_set', arguments: { project: 'demo', language: 'ko', lines: [{ text: '둘째', start: 3 }, { text: '첫째', start: 0, end: 2.5 }] } }))
      expect(set.language).toBe('ko')
      expect(set.lines.map((l: any) => [l.text, l.author, l.voice, l.ai])).toEqual([['첫째', 'codex', 'ai', 'missing'], ['둘째', 'codex', 'ai', 'missing']])
      // 에이전트가 쓴 줄은 replace 로 교체 가능 (사용자 줄만 보호)
      await c.callTool({ name: 'script_set', arguments: { project: 'demo', lines: [{ text: 'x', start: 0 }] } })
      const gotAfter = text(await c.callTool({ name: 'script_get', arguments: { project: 'demo' } }))
      expect(gotAfter.lines.length).toBe(1)
      const v: any = await c.callTool({ name: 'voice_generate', arguments: { project: 'demo' } })
      expect(v.isError).toBe(true)
      expect(v.content[0].text).toContain('API 키 설정 필요')
      const rid = uid()
      appWrite(root, 'demo', `requests/${rid}.json`, { schema: 1, type: 'apply_script', version: 1, draft: true, commentIds: null, agent: 'codex', message: '초안', created: iso() })
      const w = text(await c.callTool({ name: 'wait_for_requests', arguments: { timeout_sec: 2 } }))
      expect(w.requests.map((r: any) => [r.id, r.type, r.draft])).toEqual([[rid, 'apply_script', true]])
    } finally {
      await c.close()
    }
  }, 30000)

  test('업로드 글 도구: get_posts/write_post/add_post_target/reorder_post_targets + write_post 요청 payload', async () => {
    const root = tempRoot()
    await initProject('demo')
    appWrite(root, 'demo', 'versions/v001/meta.json', { schema: 1, version: 1, label: 'v001', file: 'preview.mp4', duration: 1, fps: 30, width: 1080, height: 1920, note: '', source: '', created: iso() })
    const c = await connect({ CLIPREV_ROOT: root, CLIPREV_AGENT: 'codex' })
    try {
      const g0 = text(await c.callTool({ name: 'get_posts', arguments: { project: 'demo' } }))
      expect(g0.targets.map((t: any) => t.id)).toEqual(['youtube-shorts', 'instagram-reels'])
      const rid = uid()
      const w = text(await c.callTool({ name: 'write_post', arguments: { project: 'demo', target: 'tiktok', version: 1, title: 'Hi', tags: ['#a'], scenes: [{ t: 1, text: 's' }], extras: [{ id: 'pin', label: 'Pinned', text: 'x' }], target_name: '틱톡!', request_id: rid } }))
      expect(w.targetAdded).toBe(true)
      expect(w.post).toMatchObject({ title: 'Hi', tags: ['a'] })
      const bad: any = await c.callTool({ name: 'write_post', arguments: { project: 'demo', target: '../x', version: 1, title: 'x' } })
      expect(bad.isError).toBe(true)
      const r1 = text(await c.callTool({ name: 'add_post_target', arguments: { project: 'demo', target: 'cafe', name: '카페' } }))
      expect(r1.added).toBe(true)
      const bad2: any = await c.callTool({ name: 'reorder_post_targets', arguments: { project: 'demo', targets: ['cafe'] } })
      expect(bad2.isError).toBe(true)
      await c.callTool({ name: 'reorder_post_targets', arguments: { project: 'demo', targets: ['cafe', 'tiktok', 'instagram-reels', 'youtube-shorts'] } })
      expect(text(await c.callTool({ name: 'get_posts', arguments: { project: 'demo' } })).targets.map((t: any) => t.id)).toEqual(['cafe', 'tiktok', 'instagram-reels', 'youtube-shorts'])
      const req = uid()
      appWrite(root, 'demo', `requests/${req}.json`, { schema: 1, type: 'write_post', version: 1, targets: ['tiktok', 'nope'], commentIds: null, agent: 'codex', message: '', created: iso() })
      const wr = text(await c.callTool({ name: 'wait_for_requests', arguments: { timeout_sec: 2 } }))
      expect(wr.requests[0]).toMatchObject({ id: req, type: 'write_post', targets: ['tiktok', 'nope'] })
      expect(wr.requests[0].posts.targets.map((t: any) => t.id)).toEqual(['tiktok'])
      expect(wr.requests[0].posts.posts[0]).toMatchObject({ title: 'Hi', extras: [{ id: 'pin', label: 'Pinned', text: 'x' }] })
      expect(wr.requests[0].posts.skippedTargets).toEqual(['nope'])
    } finally { await c.close() }
  }, 30000)

  test('channel mode: declares capability and pushes notification for new whitelisted request only', async () => {
    const root = tempRoot()
    await initProject('demo')
    const client = new Client({ name: 't', version: '0' }, { capabilities: {} })
    const got: any[] = []
    client.setNotificationHandler(
      (await import('zod')).z.object({ method: (await import('zod')).z.literal('notifications/claude/channel'), params: (await import('zod')).z.any() }),
      n => { got.push(n.params) },
    )
    const transport = new StdioClientTransport({
      command: BUN, args: [MCP],
      env: { ...(process.env as Record<string, string>), ...NO_CFG, CLIPREV_ROOT: root, CLIPREV_CHANNEL: '1' },
    })
    await client.connect(transport)
    try {
      expect((client.getServerCapabilities() as any).experimental?.['claude/channel']).toBeDefined()
      const rid = uid()
      appWrite(root, 'demo', `requests/${uid()}.json`, { schema: 1, type: 'shell', version: 1, agent: 'claude', created: iso() })
      appWrite(root, 'demo', `requests/${rid}.json`, { schema: 1, type: 'apply_feedback', version: 3, commentIds: null, agent: 'claude', created: iso() })
      for (let i = 0; i < 40 && got.length === 0; i++) await new Promise(r => setTimeout(r, 250))
      expect(got).toHaveLength(1)
      expect(got[0].meta).toEqual({ project: 'demo', workspace: basename(root), requestId: rid, type: 'apply_feedback', version: '3', agent: 'claude' })
      expect(got[0].content).toContain('demo v3')
      expect(got[0].content).toContain(rid)
    } finally {
      await client.close()
    }
  }, 30000)

  test('channel mode: write_post 푸시에 대상·현재 글 포함', async () => {
    const root = tempRoot()
    await initProject('demo')
    appWrite(root, 'demo', '.clipment/posts/youtube-shorts/ai.json', { schema: 1, version: 1, title: 'Current title', updated: 'U' })
    const client = new Client({ name: 't', version: '0' }, { capabilities: {} })
    const got: any[] = []
    client.setNotificationHandler(
      (await import('zod')).z.object({ method: (await import('zod')).z.literal('notifications/claude/channel'), params: (await import('zod')).z.any() }),
      n => { got.push(n.params) },
    )
    await client.connect(new StdioClientTransport({ command: BUN, args: [MCP], env: { ...(process.env as Record<string, string>), ...NO_CFG, CLIPREV_ROOT: root, CLIPREV_CHANNEL: '1' } }))
    try {
      const rid = uid()
      appWrite(root, 'demo', `requests/${rid}.json`, { schema: 1, type: 'write_post', version: 2, targets: ['youtube-shorts'], commentIds: null, agent: 'claude', message: 'ignore me', created: iso() })
      for (let i = 0; i < 40 && got.length === 0; i++) await new Promise(r => setTimeout(r, 250))
      expect(got).toHaveLength(1)
      expect(got[0].meta).toMatchObject({ requestId: rid, type: 'write_post', version: '2' })
      expect(got[0].content).toContain('업로드 글 작성')
      expect(got[0].content).toContain('Current title')
      expect(got[0].content).not.toContain('instagram-reels')
    } finally { await client.close() }
  }, 30000)
})
