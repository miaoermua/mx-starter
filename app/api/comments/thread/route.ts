import { NextRequest, NextResponse } from 'next/server'
import { adaptComment, buildReplyTree } from '@/lib/api/adapter'
import { MX_CORE_URL } from '@/lib/api/config'
import { proxyRequest } from '@/lib/api/http'

/**
 * 长评论线程补齐 route
 *
 * core 对超过阈值的线程只返回头部 + 尾部（replyWindow.hasHidden = true），
 * 中间的回复要通过 GET /comments/thread/:rootCommentId?cursor= 逐批取。
 *
 * GET /api/comments/thread?rootId=xxx&cursor=yyy
 *
 * 转发经 lib/api/http.ts 的 SDK proxy 出口（UA / 访客 IP 注入与 SSR 同规则）。
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const rootId = searchParams.get('rootId')
  const cursor = searchParams.get('cursor')
  const size = searchParams.get('size') ?? '10'

  if (!rootId) {
    return NextResponse.json({ error: 'missing rootId' }, { status: 400 })
  }

  if (!MX_CORE_URL) {
    return NextResponse.json({ items: [], done: true, remaining: 0 })
  }

  const qs = new URLSearchParams({ size })
  if (cursor) qs.set('cursor', cursor)

  const { status, body: raw } = await proxyRequest('GET', `comments/thread/${rootId}?${qs}`)

  if (status < 200 || status >= 300) {
    return NextResponse.json({ error: 'upstream error', status }, { status })
  }

  const payload = (raw ?? {}) as Record<string, unknown>
  const replies = Array.isArray(payload.replies)
    ? (payload.replies as Record<string, unknown>[]).map(adaptComment)
    : []

  return NextResponse.json({
    items: buildReplyTree(replies, rootId),
    nextCursor: payload.nextCursor ?? null,
    remaining: payload.remaining ?? 0,
    done: Boolean(payload.done),
  })
}