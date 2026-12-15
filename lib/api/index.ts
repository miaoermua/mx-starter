/**
 * API 客户端封装（v12.x，/api/v2，SDK 6.0.0）
 *
 * SSR 侧统一经 lib/api/http.ts 走 SDK 通用 proxy（UA 含 mx-space 绕过
 * SpiderGuard、访客 IP 注入、v2 扁平错误体映射都在那一层完成，见文件头注释）。
 * 客户端侧不直接调 core（避免暴露跨域与爬虫守卫问题），由 SSR 注水或 route handler 代理。
 *
 * 开发环境无 MX_CORE_URL 时走 mock（FRONTEND_PLAN S1 骨架阶段用假数据）。
 */

import { THEME_NAME, hasCore } from './config'
import {
  adaptCategory,
  adaptComment,
  adaptFriend,
  adaptNote,
  adaptPage,
  adaptPost,
  adaptPostDetail,
  adaptProject,
  adaptRecently,
  adaptSay,
  adaptTag,
  adaptTimeline,
  camelKeys,
  nestCommentReplies,
  parsePagination,
  unwrap,
  type Comment,
  type Category,
  type FriendLink,
  type Note,
  type PageDetail,
  type PostDetail,
  type PostSummary,
  type Project,
  type Recently,
  type Say,
  type Tag,
  type TimelineItem,
} from './adapter'
import { NotFoundError, apiGet } from './http'
import {
  mockAggregate,
  mockPosts,
  mockPostDetail,
  mockPage,
  mockComments,
  mockFriends,
  mockCategories,
  mockNote,
  mockSays,
  mockRecently,
} from './mock'
import { classifyNoteAccess, type NoteAccess } from './note-access'

/**
 * 通用 GET：SSR 直接打 core，返回原始 JSON body（不解信封、不改字段命名）。
 *
 * 错误语义（lib/api/http.ts 的 mapResponseError）：
 * - 404 / 「id|nid 非法」的 422 → NotFoundError，调用方按 null 兜底（等价旧「4xx 返回 null」）；
 * - 其余 4xx / 5xx（含 WAF 403、参数错误 422）→ ApiError 冒泡，**不吞掉**——
 *   那会把 Core 故障伪装成内容不存在；
 * - 传输层失败（DNS / 超时 / 连接被拒）→ NetworkError 冒泡，同样不得降级成 404。
 */
async function get<T>(path: string): Promise<T | null> {
  if (!hasCore()) {
    // 开发环境无 core，返回 null 由调用方走 mock
    return null
  }
  try {
    return await apiGet<T>(path)
  } catch (error) {
    if (error instanceof NotFoundError) return null
    throw error
  }
}

/* ---------- 聚合根 ---------- */

export interface AggregateData {
  user?: { name?: string; avatar?: string; description?: string; url?: string }
  seo?: { title?: string; description?: string; keywords?: string }
  /** core v12.x 只返回 webUrl（adminUrl 已被 core 摘掉） */
  url?: { webUrl?: string }
  theme?: Record<string, unknown>
  commentOptions?: { disableComment?: boolean; allowGuestComment?: boolean }
  ai?: { enableSummary?: boolean }
  latestNoteId?: string | null
}

export async function fetchAggregate(themeName = THEME_NAME): Promise<AggregateData> {
  if (!hasCore()) return mockAggregate
  const raw = await get<Record<string, unknown>>(`aggregate?theme=${themeName}`)
  const a = camelKeys<Record<string, unknown>>(raw ?? {})
  return {
    user: a.user as AggregateData['user'],
    seo: a.seo as AggregateData['seo'],
    url: a.url as AggregateData['url'],
    theme: a.theme as AggregateData['theme'],
    commentOptions: a.commentOptions as AggregateData['commentOptions'],
    ai: a.ai as AggregateData['ai'],
    latestNoteId: (a.latestNoteId as string | null | undefined) ?? null,
  }
}

/* ---------- Snippet 主题配置（S6：GET /snippets/theme/:name，公开） ---------- */

export async function fetchSnippet(
  refType: string,
  name: string,
): Promise<Record<string, unknown> | null> {
  if (!hasCore()) return null
  const raw = await get<Record<string, unknown>>(`snippets/${refType}/${name}`)
  if (!raw) return null
  // core v12.x 直接返回 snippet 内容本身（可能是 JSON 对象，也可能是纯字符串）；
  // 旧版本是 { data: {...} } 信封，两者都兼容
  const inner = (raw as Record<string, unknown>).data
  const value = inner ?? raw
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/* ---------- 文章 ---------- */

export interface PostsListResult {
  items: PostSummary[]
  pagination?: ReturnType<typeof parsePagination>
}

export async function fetchPosts(page = 1, size = 10): Promise<PostsListResult> {
  if (!hasCore()) {
    return { items: mockPosts }
  }
  // truncate：core 会把 text 截断到指定长度，列表只需要摘要，避免整篇正文（含 Lexical 树）过网
  const raw = await get<unknown>(`posts?page=${page}&size=${size}&truncate=200`)
  const items = unwrap<Record<string, unknown>[]>(raw).map(adaptPost)
  const pagination = parsePagination(
    (raw as Record<string, unknown>)?.pagination as Record<string, unknown>,
  )
  return { items, pagination }
}

export async function fetchPostDetail(category: string, slug: string): Promise<PostDetail | null> {
  if (!hasCore()) {
    return mockPostDetail
  }
  const raw = await get<Record<string, unknown>>(`posts/${category}/${slug}`)
  if (!raw) return null
  return adaptPostDetail(raw)
}

/* ---------- 页面 ---------- */

/**
 * 页面列表（页脚「站点」栏用）。【脚手架自带：kami 扩展移植，可整组移除】
 *
 * aggregate 在 v12.x 不返回 pageMeta（线上实测只有 user/seo/url/theme 等），
 * 所以单独打 /pages 列表接口，返回 { data: [...], pagination } 信封。
 * 详见 docs/EXTRA_FEATURES.md 第 4 节。
 */
/** 独立页面摘要（顶栏菜单 / 页脚站点栏 / 站点页共用） */
export interface PageSummary {
  title: string
  slug: string
}

export async function fetchPages(): Promise<PageSummary[]> {
  if (!hasCore()) return [{ title: '关于', slug: 'about' }]
  // select 让 core 跳过正文（列表只需要标题与 slug）
  const raw = await get<unknown>('pages?size=50&select=title,slug')
  if (!raw) return []
  const arr = unwrap<Record<string, unknown>[]>(raw)
  if (!Array.isArray(arr)) return []
  return arr
    .map((p) => ({
      title: String(p.title ?? ''),
      slug: String(p.slug ?? ''),
    }))
    .filter((p) => p.slug)
}

export async function fetchPage(slug: string): Promise<PageDetail | null> {
  if (!hasCore()) {
    return mockPage(slug)
  }
  const raw = await get<Record<string, unknown>>(`pages/slug/${slug}`)
  if (!raw) return null
  return adaptPage(raw)
}

/* ---------- 分类 / 标签 ---------- */

export async function fetchCategories(): Promise<Category[]> {
  if (!hasCore()) return mockCategories
  const raw = await get<unknown>('categories')
  return unwrap<Record<string, unknown>[]>(raw).map(adaptCategory)
}

/** 标签聚合：GET /categories?type=tag → [{ name, count }] */
export async function fetchTags(): Promise<Tag[]> {
  if (!hasCore()) {
    const names = new Set(mockPosts.flatMap((p) => p.tags ?? []))
    return [...names].map((name) => ({
      name,
      count: mockPosts.filter((p) => p.tags?.includes(name)).length,
    }))
  }
  const raw = await get<unknown>('categories?type=tag')
  return unwrap<Record<string, unknown>[]>(raw).map(adaptTag)
}

export interface CategoryDetail {
  category: Category
  /** 该分类下全部文章（core 不在这里分页，前端自行分页或全量渲染） */
  posts: PostSummary[]
}

/**
 * 分类详情：GET /categories/:slug
 * core 返回 { data: { ...category, children: Post[] } }。
 * 注意 children 不过滤未发布，前端需要自己剔除 isPublished === false 的项。
 */
export async function fetchCategoryDetail(slug: string): Promise<CategoryDetail | null> {
  if (!hasCore()) {
    const category = mockCategories.find((c) => c.slug === slug)
    if (!category) return null
    return {
      category,
      posts: mockPosts.filter((p) => p.categorySlug === slug),
    }
  }
  const raw = await get<Record<string, unknown>>(`categories/${encodeURIComponent(slug)}`)
  if (!raw) return null
  const data = (raw.data ?? raw) as Record<string, unknown>
  const children = Array.isArray(data.children) ? (data.children as Record<string, unknown>[]) : []
  return {
    category: adaptCategory(data),
    posts: children.map(adaptPost).filter((p) => p.isPublished !== false),
  }
}

/**
 * 标签下的文章：GET /categories/:tag?tag=true → { tag, data: Post[] }。
 * 同样不过滤未发布，前端自行剔除。
 */
export async function fetchPostsByTag(tag: string): Promise<PostSummary[]> {
  if (!hasCore()) {
    return mockPosts.filter((p) => p.tags?.includes(tag))
  }
  const raw = await get<Record<string, unknown>>(`categories/${encodeURIComponent(tag)}?tag=true`)
  if (!raw) return []
  const arr = Array.isArray(raw.data) ? (raw.data as Record<string, unknown>[]) : []
  return arr.map(adaptPost).filter((p) => p.isPublished !== false)
}

/* ---------- 评论 ---------- */

export async function fetchComments(
  refId: string,
  page = 1,
  size = 10,
): Promise<{ items: Comment[]; pagination?: ReturnType<typeof parsePagination> }> {
  if (!hasCore()) {
    return { items: mockComments }
  }
  // ref 由路径里的 refId 决定，GET 不需要 ref 参数；sort 默认 pinned（置顶优先）
  const raw = await get<unknown>(`comments/ref/${refId}?page=${page}&size=${size}`)
  if (!raw) return { items: [] }
  const unwrapped = unwrap<Record<string, unknown>[]>(raw)
  const items = (Array.isArray(unwrapped) ? unwrapped : []).map(adaptComment)
  const pagination = parsePagination(
    (raw as Record<string, unknown>)?.pagination as Record<string, unknown>,
  )
  // core 的 replies 是扁平列表，按 parentCommentId 还原成树
  return { items: nestCommentReplies(items), pagination }
}

/* ---------- 友链 ---------- */

export async function fetchFriends(): Promise<FriendLink[]> {
  if (!hasCore()) return mockFriends
  const raw = await get<unknown>('links/all')
  return unwrap<Record<string, unknown>[]>(raw).map(adaptFriend)
}

/* ---------- 日记 Note（M3） ---------- */

/** 日记详情；有密码的日记需要传 password，否则 core 返回 403 且正文被隐藏 */
export type { NoteAccess }

export async function fetchNoteWithAccess(nid: string, password?: string): Promise<NoteAccess> {
  if (!hasCore()) {
    return { note: mockNote, locked: false, reason: 'ok' }
  }
  const qs = password ? `?password=${encodeURIComponent(password)}` : ''
  // 这里需要区分 403（加密日记）、404 与基础设施故障，不能吞错降级：
  // mapResponseError 的抛错分类（PasswordRequiredError / NotFoundError / ApiError /
  // NetworkError）就是 lib/api/note-access.ts 的判据，见 classifyNoteAccess
  try {
    const body = await apiGet<Record<string, unknown>>(`notes/nid/${nid}${qs}`)
    return classifyNoteAccess(body)
  } catch (error) {
    return classifyNoteAccess(error)
  }
}

export async function fetchNote(nid: string, password?: string): Promise<Note | null> {
  return (await fetchNoteWithAccess(nid, password)).note
}

export async function fetchNotes(size = 10): Promise<Note[]> {
  if (!hasCore()) return [mockNote]
  const raw = await get<unknown>(`notes?size=${size}`)
  return unwrap<Record<string, unknown>[]>(raw).map(adaptNote)
}

/* ---------- 说说 Say（M4） ---------- */

export async function fetchSays(size = 10): Promise<Say[]> {
  if (!hasCore()) return mockSays
  const raw = await get<unknown>(`says?size=${size}`)
  return unwrap<Record<string, unknown>[]>(raw).map(adaptSay)
}

/* ---------- 项目 Projects ---------- */

/** 项目列表：GET /projects（core v12.x 新增模块，访客可读） */
export async function fetchProjects(size = 50): Promise<Project[]> {
  if (!hasCore()) return []
  const raw = await get<unknown>(`projects?size=${size}`)
  return unwrap<Record<string, unknown>[]>(raw).map(adaptProject)
}

/* ---------- 动态 Recently（M4） ---------- */

export async function fetchRecently(size = 10): Promise<Recently[]> {
  if (!hasCore()) return mockRecently
  const raw = await get<unknown>(`recently?size=${size}`)
  return unwrap<Record<string, unknown>[]>(raw).map(adaptRecently)
}

/* ---------- 时间轴 Timeline（M2/M5） ---------- */

/**
 * 归档/时间轴：GET /aggregate/timeline
 * - `type` 在 core 里是数字枚举（0=post，1=note），传字符串会 422
 * - 不传 type 时同时返回 posts 与 notes
 * - `sort=-1` 倒序，`year` 可按年过滤（SQL 层过滤，不受条数限制）
 */
export async function fetchTimeline(
  type?: 'post' | 'note',
  options: { year?: number; sort?: 1 | -1 } = {},
): Promise<TimelineItem[]> {
  if (!hasCore()) {
    const posts = mockPosts.map((p) => ({
      id: p.id,
      title: p.title,
      slug: p.slug,
      category: p.category,
      categorySlug: p.categorySlug,
      created: p.created,
      type: 'post' as const,
    }))
    const notes = [
      {
        id: mockNote.id,
        title: mockNote.title ?? '',
        slug: String(mockNote.nid),
        nid: mockNote.nid,
        created: mockNote.created,
        type: 'note' as const,
      },
    ]
    return [...posts, ...notes]
      .filter((i) => (type ? i.type === type : true))
      .sort((a, b) => new Date(b.created).getTime() - new Date(a.created).getTime())
  }
  const params = new URLSearchParams()
  if (type) params.set('type', type === 'post' ? '0' : '1')
  if (options.year) params.set('year', String(options.year))
  if (options.sort) params.set('sort', String(options.sort))
  const qs = params.toString()
  const raw = await get<unknown>(`aggregate/timeline${qs ? `?${qs}` : ''}`)
  if (!raw) return []
  const data = (raw as Record<string, unknown>)?.data as Record<string, unknown> | undefined
  const posts = (data?.posts as Record<string, unknown>[]) || []
  const notes = (data?.notes as Record<string, unknown>[]) || []
  return [
    ...posts.map((p) => adaptTimeline(p, 'post')),
    ...notes.map((n) => adaptTimeline(n, 'note')),
  ].sort((a, b) => new Date(b.created).getTime() - new Date(a.created).getTime())
}

/* ---------- 搜索（S5） ---------- */

export async function fetchSearch(keyword: string): Promise<PostSummary[]> {
  if (!keyword.trim()) return []
  if (!hasCore()) {
    // mock：按标题/摘要模糊匹配
    const kw = keyword.toLowerCase()
    return mockPosts.filter(
      (p) => p.title.toLowerCase().includes(kw) || (p.summary || '').toLowerCase().includes(kw),
    )
  }
  const raw = await get<unknown>(`search/post?keyword=${encodeURIComponent(keyword)}`)
  const arr = unwrap<Record<string, unknown>[]>(raw)
  return (Array.isArray(arr) ? arr : []).map((item) => {
    const post = adaptPost(item)
    // core 的 highlight.snippet 为 string | null（没有命中片段时是 null），
    // 只有非空字符串才覆盖摘要，否则保留 adaptPost 的兜底结果
    const highlight = item.highlight as Record<string, unknown> | undefined
    const snippet = typeof highlight?.snippet === 'string' ? highlight.snippet.trim() : ''
    return snippet ? { ...post, summary: snippet } : post
  })
}

/* ---------- 上下篇（A8：core 文章详情不含 prev/next，前端按 created 查相邻） ---------- */

function timelineToSummary(item: TimelineItem): PostSummary {
  return {
    id: item.id,
    title: item.title,
    slug: item.slug,
    category: item.category,
    categorySlug: item.categorySlug,
    created: item.created,
  }
}

/**
 * 文章上下篇。
 * 旧实现请求的 `/categories/:slug/posts` 在 core 里不存在（404）；
 * 改用 `/aggregate/timeline?type=0` 一次拿到全部已发布文章（不分页），
 * 需要限定同分类时按 categorySlug 过滤。
 */
export async function fetchAdjacentPosts(
  currentId: string,
  _created: string,
  categorySlug?: string,
): Promise<{ prev: PostSummary | null; next: PostSummary | null }> {
  if (!hasCore()) {
    const all = mockPosts
    const idx = all.findIndex((p) => p.id === currentId)
    return {
      prev: idx > 0 ? all[idx - 1] : null,
      next: idx >= 0 && idx < all.length - 1 ? all[idx + 1] : null,
    }
  }
  const items = (await fetchTimeline('post'))
    .filter((item) => (categorySlug ? item.categorySlug === categorySlug : true))
    .map(timelineToSummary)
    .sort((a, b) => new Date(a.created).getTime() - new Date(b.created).getTime())
  const idx = items.findIndex((p) => p.id === currentId)
  if (idx === -1) return { prev: null, next: null }
  return {
    prev: idx > 0 ? items[idx - 1] : null,
    next: idx >= 0 && idx < items.length - 1 ? items[idx + 1] : null,
  }
}

/* ---------- 最近文章 / 热门文章 / 最近评论（侧栏与页脚 widget） ---------- */

/**
 * 最近文章：`sortBy` 必须是 core 认识的字段名（createdAt/modifiedAt/pinAt），
 * 传 `created` 会被忽略并退回「置顶优先」的默认排序。
 */
export async function fetchRecentPosts(size = 6): Promise<PostSummary[]> {
  if (!hasCore()) return mockPosts.slice(0, size)
  const raw = await get<unknown>(`posts?size=${size}&sortBy=createdAt&sortOrder=desc&truncate=200`)
  if (!raw) return []
  const unwrapped = unwrap<Record<string, unknown>[]>(raw)
  return (Array.isArray(unwrapped) ? unwrapped : []).map(adaptPost)
}

/** 热门文章：GET /aggregate/top 按阅读量排序，返回 { posts, notes } */
export async function fetchHotPosts(size = 6): Promise<PostSummary[]> {
  if (!hasCore()) return mockPosts.slice(0, size)
  const raw = await get<Record<string, unknown>>(`aggregate/top?size=${size}`)
  if (!raw) return []
  const posts = (raw.data ?? raw) as Record<string, unknown>
  const arr = Array.isArray(posts.posts) ? (posts.posts as Record<string, unknown>[]) : []
  return arr.map(adaptPost)
}

export interface RecentComment {
  author: string
  avatar?: string
  content: string
  /** 被评论内容的标题（core 直接给出） */
  title?: string
  link?: string
  created?: string
}

/**
 * 最近评论：GET /activity/recent → { like, comment, recent, post, note }
 * 字段名是单数 `comment`（旧实现读 `comments`，永远为空）。
 */
export async function fetchRecentComments(): Promise<RecentComment[]> {
  if (!hasCore()) {
    return mockComments.slice(0, 3).map((c) => ({
      author: c.author,
      content: c.content,
    }))
  }
  const raw = await get<Record<string, unknown>>('activity/recent')
  if (!raw) return []
  const payload = (raw.data ?? raw) as Record<string, unknown>
  const arr = Array.isArray(payload.comment) ? (payload.comment as Record<string, unknown>[]) : []
  return arr.map((c) => {
    const p = camelKeys<Record<string, unknown>>(c)
    const type = String(p.type ?? 'post').toLowerCase()
    const category = p.category as Record<string, unknown> | undefined
    let link: string | undefined
    if (type === 'note') {
      link = p.nid ? `/notes/${p.nid}` : undefined
    } else if (type === 'page') {
      link = p.slug ? `/pages/${p.slug}` : undefined
    } else if (p.slug) {
      link = `/posts/${category?.slug ?? 'uncategorized'}/${p.slug}`
    }
    return {
      author: String(p.author ?? ''),
      avatar: p.avatar as string | undefined,
      content: String(p.text ?? p.content ?? ''),
      title: p.title as string | undefined,
      link,
      created: (p.createdAt ?? p.created) as string | undefined,
    }
  })
}

export { hasCore, THEME_NAME }
export {
  ApiError,
  NetworkError,
  NotFoundError,
  PasswordRequiredError,
  NOTE_FORBIDDEN_CODE,
} from './http'
export type {
  Comment,
  Category,
  FriendLink,
  Note,
  PageDetail,
  PostDetail,
  PostSummary,
  Recently,
  Say,
  TimelineItem,
} from './adapter'