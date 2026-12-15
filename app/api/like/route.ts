import { NextRequest, NextResponse } from 'next/server'
import { MX_CORE_URL } from '@/lib/api/config'
import { proxyRequest } from '@/lib/api/http'

/**
 * 点赞代理 route（M8）
 *
 * 客户端不直接调 core（跨域 + SpiderGuard），走同源 route 代理。
 * POST /api/activity/like { id, type }
 *
 * 转发经 lib/api/http.ts 的 SDK proxy 出口（UA / 访客 IP 注入与 SSR 同规则）。
 */
export async function POST(request: NextRequest) {
  if (!MX_CORE_URL) {
    // mock 环境：直接返回成功
    return NextResponse.json({ ok: true, mock: true })
  }

  const body = await request.json()
  const { status, body: data } = await proxyRequest('POST', 'activity/like', body)

  return NextResponse.json(data ?? {}, { status })
}