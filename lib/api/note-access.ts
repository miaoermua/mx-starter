import { adaptNote, type Note } from './adapter'
import {
  ApiError,
  NetworkError,
  NotFoundError,
  NOTE_FORBIDDEN_CODE,
  PasswordRequiredError,
} from './http'

/**
 * 加密日记的访问判定。
 *
 * core v12.x 的密码错误/缺失都用 `BizException(ErrorCodeEnum.NoteForbidden)` 抛出，
 * 响应是 HTTP **403** + 扁平 `{ ok: 0, code: 14000, message: '不要偷看人家的小心思啦~' }`。
 * 「403」+「业务码 14000」的联合判据收敛在 lib/api/http.ts 的 mapResponseError
 * （全仓唯一判定点）：只有同时满足才抛 PasswordRequiredError，WAF / 反向代理
 * 返回的 403 HTML、其他业务 403（如 CommentForbidden 14005）都是 ApiError，
 * 避免把故障混淆成密码页。
 *
 * 本模块只做「错误类型 → 页面动作」的翻译，不再自己读状态码。
 */

export { NOTE_FORBIDDEN_CODE }

export type NoteAccessReason = 'ok' | 'password' | 'not-found' | 'error'

export interface NoteAccess {
  note: Note | null
  /** true = 日记存在但密码缺失/错误，页面应展示密码表单而非 404 */
  locked: boolean
  reason: NoteAccessReason
}

/**
 * 把 http 层的抛错（或成功 body）翻译成页面需要的状态。四种 reason 互斥：
 *
 * - `ok`：正常渲染（传入的是 apiGet 成功返回的 body）；
 * - `password`：展示密码表单（只有 PasswordRequiredError 会走到这里）；
 * - `not-found`：真正的 404 / 非法 id 的 422（NotFoundError）；
 * - `error`：基础设施故障（ApiError / NetworkError / 未知错误），必须报错或可重试，
 *   **不能降级成 404**——那会把 Core 宕机伪装成内容不存在。
 */
export function classifyNoteAccess(input: Record<string, unknown> | unknown): NoteAccess {
  if (input instanceof PasswordRequiredError) {
    return { note: null, locked: true, reason: 'password' }
  }
  if (input instanceof NotFoundError) {
    return { note: null, locked: false, reason: 'not-found' }
  }
  if (
    input instanceof ApiError ||
    input instanceof NetworkError ||
    input instanceof Error
  ) {
    return { note: null, locked: false, reason: 'error' }
  }
  // 走到这里说明 apiGet 正常返回：body 就是日记本体（v2 单层形态）
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return { note: adaptNote(input as Record<string, unknown>), locked: false, reason: 'ok' }
  }
  return { note: null, locked: false, reason: 'error' }
}

export type NotePageAction = 'render' | 'password' | 'not-found' | 'error'

/** 把 NoteAccess 收敛成页面分支动作 */
export function resolveNotePageAction(access: NoteAccess): NotePageAction {
  switch (access.reason) {
    case 'ok':
      // 兜底：reason 与 note 不一致时按故障处理，绝不静默渲染空白页
      return access.note ? 'render' : 'error'
    case 'password':
      return 'password'
    case 'not-found':
      return 'not-found'
    default:
      return 'error'
  }
}