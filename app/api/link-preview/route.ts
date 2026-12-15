/**
 * GET /api/link-preview?url=<http(s)://...> —— 【脚手架自带：通用形态，可整组移除】
 *
 * 外链卡片（LinkCard source=external）的 metadata 代理。
 * 核心逻辑在 lib/link-preview.ts（与 SSR 预取共用），本文件仅做参数校验与响应封装。
 *
 * 脚手架自带能力（通用形态），可按需整组删除。
 */

import { NextRequest, NextResponse } from 'next/server'
import { LinkPreviewError, fetchLinkMetadata } from '@/lib/link-preview'

export const runtime = 'nodejs'

export async function GET(req: NextRequest) {
  const queryValue = req.nextUrl.searchParams.get('url')
  if (!queryValue) {
    return NextResponse.json({ error: 'Missing url query parameter' }, { status: 400 })
  }

  try {
    const data = await fetchLinkMetadata(queryValue)
    return NextResponse.json(data)
  } catch (err) {
    if (err instanceof LinkPreviewError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    return NextResponse.json({ error: 'Failed to fetch metadata' }, { status: 500 })
  }
}
