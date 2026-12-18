// clipment link on|off|status|rotate — 맥 직접 연결 (SPEC §29). 비밀은 어디에도 출력하지 않는다.
import {
  DEFAULT_LINK_PORT, ValidationError, findTailscale, funnelOff, funnelOn, funnelStatus, newSecret, proposalMachine, readLinkState, realExec, removeLinkFiles,
  secretFingerprint, tailscaleUrl, workspaces, writeLinkFiles, writeLinkState, type Exec, type LinkState, type Workspace,
} from './core/index.ts'

export interface LinkCliDeps {
  exec?: Exec
  findBin?: () => string | null
  workspaces?: () => Workspace[]
  out?: (s: string) => void
  /** 상태(status) 확인용: 로컬 서버가 응답하는지 */
  probe?: (port: number, secret: string) => Promise<boolean>
  statePath?: string
}

async function probeLocal(port: number, secret: string): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(3000) })
    return r.ok
  } catch { return false }
}

export async function linkCmd(sub: string | undefined, o: { port?: string } = {}, d: LinkCliDeps = {}): Promise<number> {
  const exec = d.exec ?? realExec
  const out = d.out ?? ((s: string) => console.log(s))
  const list = (d.workspaces ?? workspaces)()
  const cur = readLinkState(d.statePath)
  switch (sub) {
    case 'on': {
      const bin = (d.findBin ?? findTailscale)()
      if (!bin) { out('Tailscale 을 찾지 못했습니다 (tailscale 명령 또는 /Applications/Tailscale.app). 설치·로그인한 뒤 다시 실행하세요.'); return 1 }
      const port = o.port !== undefined ? Number(o.port) : cur?.port ?? DEFAULT_LINK_PORT
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new ValidationError(`포트는 1024~65535 사이 정수여야 합니다: ${o.port}`)
      const u = tailscaleUrl(bin, exec)
      if ('error' in u) { out(u.error); return 1 }
      const f = funnelOn(bin, port, exec)
      if (f.status !== 0) { out(`tailscale funnel 실패: ${(f.stderr || f.stdout).trim().slice(0, 400)}\n(tailnet 정책에서 Funnel 이 허용돼 있어야 합니다)`); return 1 }
      const st: LinkState = { schema: 1, enabled: true, port, secret: cur?.secret ?? newSecret(), url: u.url, machine: proposalMachine(), updated: new Date().toISOString() }
      writeLinkState(st, d.statePath)
      const n = await writeLinkFiles(list, st)
      out(`직접 연결 켬: ${st.url} → 127.0.0.1:${port} (워크스페이스 ${list.length}개 중 link.json ${n}개 씀). 데몬이 곧 서버를 엽니다 — 바로 열려면 clipment daemon restart`)
      out(`비밀 지문 ${secretFingerprint(st.secret)} (비밀 자체는 출력하지 않습니다. 워크스페이스 폴더의 .clipment/link.json 에 있으며 폴더에 접근할 수 있는 사람은 쓸 수 있습니다)`)
      return 0
    }
    case 'off': {
      const bin = (d.findBin ?? findTailscale)()
      let rc = 0
      if (bin) {
        const f = funnelOff(bin, exec)
        if (f.status !== 0) { out(`tailscale funnel 끄기 실패(이미 꺼져 있을 수 있음): ${(f.stderr || f.stdout).trim().slice(0, 300)}\n필요하면 직접: tailscale funnel reset`); rc = 0 }
      }
      if (cur) writeLinkState({ ...cur, enabled: false, updated: new Date().toISOString() }, d.statePath)
      const n = removeLinkFiles(list)
      out(`직접 연결 끔 (link.json ${n}개 지움). 데몬이 서버를 닫습니다.`)
      return rc
    }
    case 'rotate': {
      if (!cur) { out('켜진 적이 없습니다: clipment link on'); return 1 }
      const st: LinkState = { ...cur, secret: newSecret(), updated: new Date().toISOString() }
      writeLinkState(st, d.statePath)
      const n = cur.enabled ? await writeLinkFiles(list, st) : 0
      out(`비밀 교체 (지문 ${secretFingerprint(cur.secret)} → ${secretFingerprint(st.secret)})${cur.enabled ? `, link.json ${n}개 새로 씀` : ' — 꺼져 있어 파일은 쓰지 않았습니다'}. 옛 비밀은 곧바로 거절됩니다.`)
      return 0
    }
    case 'status':
    case undefined: {
      const bin = (d.findBin ?? findTailscale)()
      out(`직접 연결: ${cur?.enabled ? '켜짐' : '꺼짐'}${cur ? ` · 포트 ${cur.port} · ${cur.url} · 비밀 지문 ${secretFingerprint(cur.secret)}` : ''}`)
      if (cur?.enabled) out(`로컬 서버 응답: ${(await (d.probe ?? probeLocal)(cur.port, cur.secret)) ? '정상' : '없음 (데몬이 꺼져 있거나 아직 열지 않음)'}`)
      out(`Tailscale: ${bin ?? '없음'}`)
      if (bin) { const f = funnelStatus(bin, exec); out(`Funnel: ${(f.stdout || f.stderr).trim().split('\n').filter(l => !/^Warning:/.test(l)).slice(0, 6).join(' / ') || '(출력 없음)'}`) }
      let has = 0
      for (const w of list) { try { if ((await Bun.file(`${w.path}/.clipment/link.json`).exists())) has++ } catch {} }
      out(`link.json 이 있는 워크스페이스: ${has}/${list.length}`)
      return 0
    }
    default:
      out('사용: clipment link on [--port N] | off | status | rotate')
      return 1
  }
}
