import { NextRequest, NextResponse } from 'next/server'
import { MX_CORE_URL } from '@/lib/api/config'
import { proxyRequest } from '@/lib/api/http'

/**
 * 评论回复代理 route（C7）
 *
 * POST /api/comment/reply { id, author, mail, url, text }
 * 转发到 core POST /comments/guest/reply/:id
 *
 * id = 被回复的评论 ID。core 的回复路由只读 path + body，既不需要文章 id
 * 也不需要 ref（refType 从被回复评论上继承），所以 body 里的 ref 一并丢弃。
 *
 * 转发经 lib/api/http.ts 的 SDK proxy 出口（UA / 访客 IP 注入与 SSR 同规则）。
 */
export async function POST(request: NextRequest) {
  const body = await request.json()
  const { id, ref: _ref, ...payload } = body

  if (!id) {
    return NextResponse.json({ error: 'missing id' }, { status: 400 })
  }

  if (!MX_CORE_URL) {
    return NextResponse.json({ ok: true, needAudit: true, mock: true })
  }

  const { status, body: data } = await proxyRequest('POST', `comments/guest/reply/${id}`, payload)

  // core v12.x 的 state 是数字枚举（1 = Read，即无需审核）
  const parsed = (data ?? {}) as Record<string, unknown>
  const doc = (parsed.data ?? parsed) as Record<string, unknown>
  const needAudit = status >= 200 && status < 300 && doc?.state !== undefined && Number(doc.state) !== 1
  return NextResponse.json({ ...parsed, needAudit }, { status })
}