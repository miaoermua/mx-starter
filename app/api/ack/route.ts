import { NextRequest, NextResponse } from 'next/server'
import { MX_CORE_URL } from '@/lib/api/config'
import { proxyRequest } from '@/lib/api/http'

/**
 * 阅读数上报代理 route（M8）
 *
 * POST /api/ack 上报阅读。客户端调 /api/ack，本 route 转发到 core。
 * 转发经 lib/api/http.ts 的 SDK proxy 出口（UA / 访客 IP 注入与 SSR 同规则）。
 */
export async function POST(request: NextRequest) {
  if (!MX_CORE_URL) {
    return NextResponse.json({ ok: true, mock: true })
  }

  const body = await request.json()
  const { status, body: data } = await proxyRequest('POST', 'ack', body)

  return NextResponse.json(data ?? {}, { status })
}