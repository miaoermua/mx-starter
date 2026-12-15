/**
 * SDK 6.0.0 统一 Client 与错误映射（仅服务端使用）
 *
 * lib/api 的 24 个数据方法只经这里的 `apiGet` / `apiPost` 走 SDK 的通用 proxy；
 * SDK 替换掉旧手写 fetch 层的「拼 URL → fetch → 解包」，对外语义保持不变：
 *   - `MX_CORE_URL` 为空走 mock（本层拦截，SDK 不启动）；
 *   - SSR UA（含 mx-space）与访客 IP 透传在适配器里注入（lib/api/proxy.ts）；
 *   - React `cache()` 的请求级去重照旧（lib/api/server.ts）。
 *
 * 三个必须显式覆盖的 SDK 默认行为（默认值都与本仓库契约冲突，
 * 注释里的源码依据来自 Folio 仓库实测，SDK 6.0.0 `HTTPClient`）：
 *
 *   transformResponse: (d) => d
 *     SDK 默认递归 camelcaseKeys（`content_format` → `contentFormat`）。
 *     lib/api/adapter.ts 按线上 snake_case 实测编写，并以 camelKeys 做双读；
 *     保留原始大小写才能让这套归一化继续成立。
 *     注意 SDK 用 `options.transformResponse || 默认值` 判断，传 null 会被覆盖，
 *     必须传一个 truthy 的恒等函数。
 *
 *   getDataFromResponse: (r) => r.data
 *     SDK 默认会解 `{ data, meta.pagination }` 信封并重组为 `{ data, pagination }`。
 *     v2 的 `/posts` 本身就是 `{ data, pagination }`，但 `/aggregate`、
 *     `/notes/nid/:nid` 等是裸对象或 `{ data }` 单层，adapter 的 unwrap 需要
 *     拿到原始 body 自己判断形状，所以这里只取 adapter 已解析好的 `data`。
 *
 *   customThrowResponseError: (e) => e
 *     SDK 默认构造 RequestError 时假设错误体是 `{ error: { code, message } }`
 *     （v3 形态）；线上 v2 是扁平 `{ ok: 0, message }`，SDK 会解析出空 message。
 *     这里把 adapter reject 的原始响应对象原样抛出，由 `mapResponseError`
 *     按语义映射（403+14000 / 404 / 422 判别）。该对象的 `data` 是解析后的
 *     错误体，`status` 是 HTTP 状态码。
 *
 * API 前缀保持 `/api/v2`：SDK 版本与 Core API 版本是两个独立维度，前缀由
 * endpoint 决定，与 `@mx-space/api-client@6.0.0` 无关。
 *
 * 不注入 Controller（源码依据，SDK 6.0.0）：
 *   - `proxy` getter 只引用 `that.endpoint` 与 `that.options`，零 controller 引用；
 *   - `createClient` 对 `controllers` 是 `if (controllers) client.injectControllers(...)`，
 *     `ClientOptions` 是 Partial，可省略；
 *   - 不注入时访问 `client.post` 等 Controller 方法才抛 ReferenceError；
 *     本仓库只走 `proxy`。
 */

import { createClient, type HTTPClient, type IRequestAdapter } from '@mx-space/api-client'

import { MX_CORE_URL, MX_SSR_UA, apiUrl, hasCore } from './config'
import { ipForwardHeaders } from './proxy'

/* ---------- 错误映射（对齐 Folio 的 v2 语义） ---------- */

/** 日记密码保护的业务码（core: ErrorCodeEnum.NoteForbidden） */
export const NOTE_FORBIDDEN_CODE = 14000

/**
 * 上游对「id / nid 本身不合法」返回 422 时的报文形态（实测 core 12.x）：
 *
 *   GET /api/v2/notes/0     → 422 `{"message":"id: Invalid entity id"}`
 *   GET /api/v2/notes/nid/0 → 422 `{"message":"nid: Invalid input"}`
 *
 * 这类 422 对调用方的语义是「你要的这个实体不存在」。但**不能把所有 422 都
 * 当不存在**——`sortBy=publishedAt` 这类参数错误同样返回 422，那是调用方写错
 * 了请求，必须继续以 ApiError 冒泡，否则会被静默吞掉。
 * 因此只认「字段名恰好是 id 或 nid」且「错误性质是 Invalid」的报文。
 */
const INVALID_ENTITY_ID = /^(?:id|nid):\s*Invalid\b/i

/** core v2 的扁平错误体：{ ok: 0, code?, message } */
export interface CoreErrorBody {
  code?: number | string
  message?: string
}

/** 403 + 业务码 14000：日记需要密码（与 lib/api/note-access.ts 同一判据） */
export class PasswordRequiredError extends Error {
  readonly path: string
  readonly body: CoreErrorBody | null
  constructor(path: string, body: CoreErrorBody | null) {
    super(`note ${path} requires password`)
    this.name = 'PasswordRequiredError'
    this.path = path
    this.body = body
  }
}

/** 404 / 「id|nid 非法」的 422：资源不存在 */
export class NotFoundError extends Error {
  readonly path: string
  readonly body: CoreErrorBody | null
  constructor(path: string, body: CoreErrorBody | null) {
    super(`resource not found: ${path}`)
    this.name = 'NotFoundError'
    this.path = path
    this.body = body
  }
}

/** 其余非 2xx（含 429、WAF 403、5xx 冒泡）：接口故障 */
export class ApiError extends Error {
  readonly status: number
  readonly code: number | string | null
  readonly path: string
  readonly body: unknown
  constructor(status: number, code: number | string | null, path: string, body: unknown) {
    super(`core API ${path} returned ${status}`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.path = path
    this.body = body
  }
}

/** 连接 / DNS / 超时等传输层失败（区别于「资源不存在」，不得降级成 404） */
export class NetworkError extends Error {
  readonly path: string
  constructor(path: string, cause?: unknown) {
    super(`core API unreachable: ${path}`)
    this.name = 'NetworkError'
    this.path = path
    if (cause !== undefined) this.cause = cause
  }
}

/** 读扁平错误体的 code / message（数字与字符串 code 都收，与旧 note-access 一致） */
export function parseCoreError(body: unknown): { code: number | null; message: string | null } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { code: null, message: null }
  }
  const candidate = body as CoreErrorBody
  const rawCode = candidate.code
  const code =
    typeof rawCode === 'number'
      ? rawCode
      : typeof rawCode === 'string' && rawCode.trim() !== '' && Number.isFinite(Number(rawCode))
        ? Number(rawCode)
        : null
  const message = typeof candidate.message === 'string' ? candidate.message : null
  return { code, message }
}

/**
 * 把「状态码 + 错误体」翻译成四类错误。
 * 403 必须同时满足业务码 14000 才算密码问题：WAF / 代理返回的 403 HTML、
 * 其他业务 403（如评论禁止 14005）都归为 ApiError，避免把故障混淆成密码页。
 */
export function mapResponseError(path: string, status: number, body: unknown): never {
  const { code, message } = parseCoreError(body)

  if (status === 403 && code === NOTE_FORBIDDEN_CODE) {
    throw new PasswordRequiredError(path, body as CoreErrorBody | null)
  }
  if (status === 404) {
    throw new NotFoundError(path, body as CoreErrorBody | null)
  }
  if (status === 422 && message && INVALID_ENTITY_ID.test(message)) {
    throw new NotFoundError(path, body as CoreErrorBody | null)
  }
  throw new ApiError(status, code, path, body)
}

/* ---------- SSR 请求头 ---------- */

/**
 * SSR 专用 headers：UA 含 mx-space 绕过 SpiderGuard（R7），并按可信代理层数
 * 从 XFF 链右侧取访客 IP 注入（规则与 route handler 共用 ipForwardHeaders，
 * 见 lib/api/proxy.ts）。构建期（无请求上下文）取不到 headers，忽略即可。
 *
 * `next/headers` 用动态 import：本文件被 node --test 直接加载（错误映射测试）
 * 时没有 Next 的模块解析，静态 import 会让整个文件加载失败；动态 import
 * 只在真正发请求（适配器被调用）时才发生，且失败按「无请求上下文」处理。
 */
async function ssrHeaders(): Promise<Record<string, string>> {
  const out: Record<string, string> = {
    'User-Agent': MX_SSR_UA,
    Accept: 'application/json',
  }
  try {
    const { headers } = await import('next/headers')
    Object.assign(out, ipForwardHeaders(await headers()))
  } catch {
    // 无请求上下文（或模块不可解析）
  }
  return out
}

/* ---------- SDK 请求适配器 ---------- */

/**
 * SDK 的响应形态（对齐其自带 fetchAdaptor 的契约）：
 * 成功 resolve `{ ...response, data, status, ok }`，失败 reject 同一形态。
 *
 * `data` 是 `any` 而不是 `unknown`：SDK 的 `IAdaptorRequestResponseType<P>`
 * 要求 `data: P`，而适配器在请求发起前无法预知 P（泛型由调用方指定）。
 * fetchAdaptor 的 .data 同样落在 `any` 语义上，这里保持一致。
 */
type AdapterResponse = Record<string, any> & {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- SDK 契约要求 data: P（泛型由调用方定），适配器只能给 any
  data: any
  status: number
  statusText: string
  headers: Headers
  url: string
  ok: boolean
}

/** 读取响应体：JSON 则解析，非 JSON 保留原文（反代返回的 HTML 错误页便于定位） */
async function readBody(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type')?.split(';')[0].trim() || ''
  if (type === 'application/json') {
    try {
      return await response.json()
    } catch {
      return response.text()
    }
  }
  return response.text()
}

async function wrapResponse(response: Response): Promise<AdapterResponse> {
  const data = await readBody(response)
  const wrapped: AdapterResponse = {
    data,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    url: response.url,
    ok: response.ok,
  }
  return response.ok ? wrapped : Promise.reject(wrapped)
}

/** 把 SDK 的 options 翻译成 fetch init：注入 UA 与 IP 头，data 自动 JSON 序列化 */
function toFetchInit(
  options: Record<string, unknown> = {},
  ssr: Record<string, string>,
): RequestInit {
  const { headers, data, ...rest } = options as {
    headers?: HeadersInit
    data?: unknown
    [key: string]: unknown
  }
  const init: RequestInit = { ...(rest as object) }
  const merged = new Headers(ssr)
  if (headers) {
    for (const [k, v] of new Headers(headers).entries()) merged.set(k, v)
  }
  if (data !== undefined) {
    init.body = typeof data === 'object' ? JSON.stringify(data) : String(data)
    if (!merged.has('content-type')) merged.set('content-type', 'application/json')
  }
  init.headers = merged
  return init
}

/**
 * 仅服务端的 SDK 适配器：所有方法走同一个 fetch 出口，保证 UA / IP / 响应形态一致。
 *
 * 返回类型用 SDK 的 `IRequestAdapter<unknown, {}>`：
 * - 泛型 T 取 `unknown`（send 的 options 只按结构消费），
 * - `responseWrapper` 声明为 `{}` —— SDK 的 `IRequestAdapter<T, Response>` 约定
 *   `Response extends undefined ? {} : { responseWrapper: Response }`，传非 undefined
 *   的 Response 才允许挂 `responseWrapper` 字段（本适配器确实挂了它）。
 * 各方法的 `IAdaptorRequestResponseType<P>` 要求 `data: P`；适配器在发起前无法
 * 预知调用方的 P，send 的返回值把 `data` 定为 `any`（与 SDK 自带 fetchAdaptor
 * 的宽松语义一致），类型即闭合，无需对返回值做断言。
 *
 * `responseWrapper` 的泛型参数：SDK 约定 `Response extends undefined ? {} :
 * { responseWrapper: Response }`，要挂 `responseWrapper` 字段就得给非 undefined
 * 的 Response。这里传 `Record<string, never>`（空对象类型）而不是字面量 `{}`——
 * `{}` 类型被 lint 禁（no-empty-object-type），空记录类型语义等价。
 */
function makeAdapter(ssrHeadersProvider: () => Promise<Record<string, string>>): IRequestAdapter<unknown, Record<string, never>> {
  const send = async (url: string, options: Record<string, unknown> = {}): Promise<AdapterResponse> => {
    const response = await fetch(url, toFetchInit(options, await ssrHeadersProvider()))
    return wrapResponse(response)
  }
  return Object.preventExtensions({
    default: send,
    get: (url: string, options?: Record<string, unknown>) => send(url, { ...options, method: 'GET' }),
    post: (url: string, options: Record<string, unknown>) => send(url, { ...options, method: 'POST' }),
    patch: (url: string, options: Record<string, unknown>) => send(url, { ...options, method: 'PATCH' }),
    put: (url: string, options: Record<string, unknown>) => send(url, { ...options, method: 'PUT' }),
    delete: (url: string, options?: Record<string, unknown>) => send(url, { ...options, method: 'DELETE' }),
    responseWrapper: {},
  })
}

/* ---------- SDK Client 单例（惰性，按 MX_CORE_URL 缓存） ---------- */

let cachedClient: HTTPClient<IRequestAdapter, unknown> | null = null
let cachedEndpoint = ''

/** 仅供测试重置单例 */
export function resetSdkClient(): void {
  cachedClient = null
  cachedEndpoint = ''
}

/**
 * 取（惰性创建）SDK Client。每次调用重新比对 MX_CORE_URL：环境变量在测试与
 * 多租户场景下可能变化，不能在模块加载时固化。
 */
function getSdkClient(): HTTPClient<IRequestAdapter, unknown> {
  if (cachedClient && cachedEndpoint === MX_CORE_URL) return cachedClient
  cachedEndpoint = MX_CORE_URL
  cachedClient = createClient(makeAdapter(ssrHeaders))(apiUrl(''), {
    transformResponse: (data) => data,
    getDataFromResponse: <T>(response: unknown) =>
      ((response as { data?: unknown } | null | undefined)?.data ?? null) as T,
    customThrowResponseError: (error) => error,
  })
  return cachedClient
}

/** SDK proxy 以「无前导斜杠的相对路径」寻址；传入 `/posts` 会拼成 `//posts`，进入 SDK 前剥掉 */
function toSdkPath(path: string): string {
  return path.replace(/^\/+/, '')
}

/* ---------- route handler 代理出口 ---------- */

/**
 * route handler 的转发形态：状态码 + 原始 body（不做 4xx 语义映射——
 * 代理 route 要按上游状态码原样回给浏览器，映射只属于 SSR 数据出口）。
 */
export interface ProxiedResponse {
  status: number
  body: unknown
}

/**
 * 走同一个 SDK proxy 出口的通用转发：GET / POST 都经 adapter 的统一 fetch
 * 出口（UA 含 mx-space、访客 IP 注入规则与 SSR 完全一致）。
 * mock 环境（MX_CORE_URL 为空）由调用方短路，本函数不处理。
 */
export async function proxyRequest(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<ProxiedResponse> {
  const sdk = getSdkClient()
  const target = sdk.proxy(toSdkPath(path))
  const send =
    method === 'GET'
      ? target.get({})
      : target.post({ data: (body ?? {}) as Record<string, unknown> })
  try {
    const response = await send
    // 成功响应在 SDK 类型上是 ResponseProxyResult（data + $meta 等），但运行时
    // 是我们自己的 adapter resolve 的 AdapterResponse（带 status）。窄断言到
    // AdapterResponse——它正是 wrapResponse 的返回类型，非凭空构造。
    const { status, data } = response as unknown as AdapterResponse
    return { status, body: stripSdkMeta(data) }
  } catch (error) {
    // customThrowResponseError 原样抛的是 adapter reject 的响应对象
    if (error && typeof error === 'object' && typeof (error as { status?: unknown }).status === 'number') {
      const { status, data } = error as { status: number; data: unknown }
      return { status, body: data }
    }
    // 传输层失败（DNS / 连接 / 超时）：route 无法代答，交给调用方兜底
    throw new NetworkError(path, error)
  }
}

/* ---------- 对 lib/api 暴露的请求出口 ---------- */

/**
 * GET core 接口，返回原始 body（不解信封、不改字段命名）。
 * 4xx / 5xx 走 mapResponseError；传输失败抛 NetworkError。
 */
export async function apiGet<T>(path: string): Promise<T> {
  let response: unknown
  try {
    response = await getSdkClient().proxy(toSdkPath(path)).get({})
  } catch (error) {
    throwTransportOrMapped(path, error)
  }
  // SDK 挂在响应上的不可枚举元数据（$request 等）原样保留请求参数，
  // 出口统一剥掉（浅拷贝，可见字段不变）
  return stripSdkMeta(response) as T
}

/** POST core 接口（写操作只允许在 route handler 调用），语义与 apiGet 一致 */
export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  let response: unknown
  try {
    response = await getSdkClient().proxy(toSdkPath(path)).post({ data: body as Record<string, unknown> })
  } catch (error) {
    throwTransportOrMapped(path, error)
  }
  return stripSdkMeta(response) as T
}

/**
 * customThrowResponseError 原样抛出的是 adapter reject 的响应对象：
 * 有数字 status 的是 HTTP 响应（交给 mapResponseError）；其余
 * （fetch 自身的 TypeError / AbortError）是传输层失败，包成 NetworkError。
 */
function throwTransportOrMapped(path: string, error: unknown): never {
  if (!error || typeof error !== 'object' || typeof (error as { status?: unknown }).status !== 'number') {
    throw new NetworkError(path, error)
  }
  const { status, data } = error as { status: number; data: unknown }
  mapResponseError(path, status, data)
}

/** 剥掉 SDK 挂在响应对象上的不可枚举元数据（$raw / $request / $meta 等） */
function stripSdkMeta<T>(value: T): T {
  if (Array.isArray(value)) return [...value] as T
  if (value && typeof value === 'object') return { ...value } as T
  return value
}

export { hasCore }