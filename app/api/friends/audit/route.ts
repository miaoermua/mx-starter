import { NextRequest, NextResponse } from 'next/server'
import { MX_CORE_URL } from '@/lib/api/config'
import { proxyRequest } from '@/lib/api/http'

/**
 * 友链自助申请代理 route（M1/A17）
 *
 * POST /api/friends/audit { name, url, avatar, description }
 * 转发到 core POST /links/audit
 *
 * 转发经 lib/api/http.ts 的 SDK proxy 出口（UA / 访客 IP 注入与 SSR 同规则）。
 */
export async function POST(request: NextRequest) {
  const body = await request.json()

  if (!MX_CORE_URL) {
    return NextResponse.json({ ok: true, message: '申请成功（mock），等待审核！', mock: true })
  }

  const { status, body: data } = await proxyRequest('POST', 'links/audit', body)
  return NextResponse.json(data ?? {}, { status })
}

/** GET /api/friends/audit → 查询是否可申请（{ can }） */
export async function GET() {
  if (!MX_CORE_URL) {
    return NextResponse.json({ can: true, mock: true })
  }
  const { status, body: data } = await proxyRequest('GET', 'links/audit')
  return NextResponse.json(data ?? {}, { status })
}