import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ApiError,
  NetworkError,
  NotFoundError,
  NOTE_FORBIDDEN_CODE,
  PasswordRequiredError,
  mapResponseError,
} from '../lib/api/http.ts'
import { classifyNoteAccess, resolveNotePageAction } from '../lib/api/note-access.ts'

// http 层对 v2 扁平错误体的映射判据（403+14000 / 404 / 422-invalid-id）：
// 这里从 mapResponseError 的抛错分类反推语义，保证与线上实测行为一致。

function mappedError(status: number, body: unknown): unknown {
  try {
    mapResponseError('/notes/nid/7', status, body)
  } catch (error) {
    return error
  }
  return null
}

// core 的 BizException 响应：{ ok: 0, code: 14000, message: '不要偷看人家的小心思啦~' }
const forbiddenBody = { ok: 0, code: NOTE_FORBIDDEN_CODE, message: '不要偷看人家的小心思啦~' }

test('403 + 业务码 14000 → PasswordRequiredError（判密码）', () => {
  assert.ok(mappedError(403, forbiddenBody) instanceof PasswordRequiredError)
})

test('403 + 字符串业务码 "14000" 也判为密码', () => {
  assert.ok(mappedError(403, { code: '14000', message: 'x' }) instanceof PasswordRequiredError)
})

test('403 + 其他业务码（如评论禁止 14005）不当作密码错误', () => {
  assert.ok(mappedError(403, { ok: 0, code: 14005, message: '禁止评论' }) instanceof ApiError)
})

test('403 + 无响应体（WAF / 代理返回 HTML）不当作密码错误', () => {
  assert.ok(mappedError(403, null) instanceof ApiError)
  assert.ok(mappedError(403, '<html>forbidden</html>') instanceof ApiError)
  assert.ok(mappedError(403, {}) instanceof ApiError)
  assert.ok(mappedError(403, { code: 'oops' }) instanceof ApiError)
})

test('404 → NotFoundError（不存在，不展示密码页）', () => {
  assert.ok(mappedError(404, { ok: 0, code: 14004, message: 'not found' }) instanceof NotFoundError)
})

test('422 + 「id/nid 非法」→ NotFoundError（语义是不存在）', () => {
  assert.ok(mappedError(422, { message: 'id: Invalid entity id' }) instanceof NotFoundError)
  assert.ok(mappedError(422, { message: 'nid: Invalid input' }) instanceof NotFoundError)
})

test('422 + 参数错误（如 sortBy 不认）→ ApiError，不被静默吞掉', () => {
  assert.ok(mappedError(422, { message: "sortBy: 'created' is not allowed" }) instanceof ApiError)
})

test('5xx / 其他状态码 → ApiError，不展示密码页', () => {
  for (const status of [400, 401, 429, 500, 502, 503]) {
    assert.ok(mappedError(status, { ok: 0, code: 14000 }) instanceof ApiError, `status ${status}`)
  }
})

/* ---------- classifyNoteAccess：http 层抛错 → 页面状态 ---------- */

test('成功 body（apiGet 返回值）→ 正常日记', () => {
  const result = classifyNoteAccess({ id: 'n2', nid: 8, content: 'hello' })
  assert.equal(result.locked, false)
  assert.equal(result.reason, 'ok')
  assert.equal(result.note?.nid, 8)
  assert.equal(result.note?.content, 'hello')
})

test('成功 body 的 lexical 正文降级用 text', () => {
  const result = classifyNoteAccess({
    id: 'n1',
    nid: 7,
    content_format: 'lexical',
    content: '{"root":{}}',
    text: '纯文本降级',
  })
  assert.equal(result.reason, 'ok')
  assert.equal(result.note?.content, '纯文本降级')
})

test('PasswordRequiredError → 需要密码', () => {
  const result = classifyNoteAccess(new PasswordRequiredError('/notes/nid/7', forbiddenBody))
  assert.equal(result.locked, true)
  assert.equal(result.reason, 'password')
  assert.equal(result.note, null)
})

test('NotFoundError → 不存在，不展示密码页', () => {
  const result = classifyNoteAccess(new NotFoundError('/notes/nid/7', null))
  assert.equal(result.locked, false)
  assert.equal(result.reason, 'not-found')
  assert.equal(result.note, null)
})

test('ApiError / NetworkError → error，不得降级成 404', () => {
  assert.equal(
    resolveNotePageAction(classifyNoteAccess(new ApiError(500, null, '/x', null))),
    'error',
  )
  assert.equal(
    resolveNotePageAction(classifyNoteAccess(new NetworkError('/x'))),
    'error',
  )
  assert.equal(resolveNotePageAction(classifyNoteAccess(new Error('boom'))), 'error')
})

test('200 但响应体异常时不抛异常', () => {
  for (const body of [null, 'text', [], { data: null }]) {
    assert.doesNotThrow(() => classifyNoteAccess(body))
  }
})

/* ---------- 页面动作：四种状态必须互斥且可区分 ---------- */

test('页面动作：正常响应 → render', () => {
  const access = classifyNoteAccess({ id: 'n1', nid: 1, content: 'x' })
  assert.equal(resolveNotePageAction(access), 'render')
})

test('页面动作：403 + 14000 → password（不跳 404）', () => {
  const access = classifyNoteAccess(new PasswordRequiredError('/notes/nid/7', forbiddenBody))
  assert.equal(resolveNotePageAction(access), 'password')
})

test('页面动作：404 → not-found', () => {
  const access = classifyNoteAccess(new NotFoundError('/notes/nid/7', { ok: 0, code: 14004 }))
  assert.equal(resolveNotePageAction(access), 'not-found')
})

test('页面动作：5xx / 429 / 网络错误 / 非 14000 的 403 → error', () => {
  const cases = [
    classifyNoteAccess(new ApiError(500, null, '/x', null)),
    classifyNoteAccess(new ApiError(502, 0, '/x', { ok: 0, code: 0 })),
    classifyNoteAccess(new ApiError(429, null, '/x', { message: 'too many' })),
    classifyNoteAccess(new ApiError(403, null, '/x', null)), // WAF / 反向代理的 403 HTML
    classifyNoteAccess(new ApiError(403, 14005, '/x', { ok: 0, code: 14005 })),
    classifyNoteAccess(new NetworkError('/x')),
  ]
  for (const access of cases) {
    assert.equal(resolveNotePageAction(access), 'error')
  }
})

test('页面动作：reason=ok 但 note 缺失时按故障处理，不渲染空白页', () => {
  assert.equal(resolveNotePageAction({ note: null, locked: false, reason: 'ok' }), 'error')
})

test('页面动作：password 时 note 为 null 也不会被当成 render', () => {
  assert.equal(resolveNotePageAction({ note: null, locked: true, reason: 'password' }), 'password')
})