/**
 * 代码高亮（Shiki，服务端）—— 仅服务端使用
 *
 * 与旧 Prism 客户端高亮的差别：
 *   - 高亮在 SSR 阶段完成，浏览器零高亮 JS（旧 public/vendor/prism.js 已移除）；
 *   - 产物保持 starter 现有形态：`<pre><code class="language-xxx">`，
 *     主题作者按 class 上色即可，**不产出**带标题栏 / 行号槽的成品代码卡片；
 *   - 双主题（light/dark）走 `--shiki-light` / `--shiki-dark` 变量
 *     （`defaultColor: false`），切主题只需 CSS 变量，不重写 HTML。
 *
 * 语言集与别名表刻意克制（脚手架不为每种语言打包词法）；未注册的语言
 * 降级为转义纯文本 + language class，不抛错——内容仍然可读。
 */

import type { Highlighter } from 'shiki'

/** Shiki 内置语言 id（bundled 子集，按需加载） */
const LANGS = [
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'json',
  'css',
  'html',
  // shiki 4 的 bundled 子集里 bash 系只有 `bash`（`shell-script` 需要外部加载，
  // 放进 langs 会让 createHighlighter 直接抛 ShikiError）
  'bash',
  'sql',
  'python',
  'rust',
  'go',
  'yaml',
  'markdown',
  'diff',
] as const

/** 常见缩写别名 → 语言 id */
const ALIASES: Record<string, string> = {
  ts: 'typescript',
  js: 'javascript',
  sh: 'bash',
  zsh: 'bash',
  shell: 'bash',
  bash: 'bash',
  yml: 'yaml',
  md: 'markdown',
  py: 'python',
  rs: 'rust',
  golang: 'go',
  html: 'html',
}

let highlighterPromise: Promise<Highlighter> | null = null

function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = import('shiki').then(({ createHighlighter }) =>
      createHighlighter({
        themes: ['vitesse-light', 'vitesse-dark'],
        langs: [...LANGS],
      }),
    )
  }
  return highlighterPromise
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/** 归一语言标识：未知语言返回 undefined（调用方降级纯文本） */
export function normalizeLang(language: string | undefined): string | undefined {
  if (!language) return undefined
  const raw = language.trim().split(/\s+/)[0]?.toLowerCase()
  if (!raw) return undefined
  const normalized = ALIASES[raw] ?? raw
  return (LANGS as readonly string[]).includes(normalized) ? normalized : undefined
}

/**
 * 高亮一段代码，产出 starter 现有形态的代码块 HTML。
 *
 * 输出结构（无论走不走 Shiki 都一致）：
 *   `<pre><code class="language-xxx">…</code></pre>`
 * Shiki 命中时 class 上追加 `shiki` 与双主题变量样式；未命中时纯转义文本。
 */
export async function highlightBlock(code: string, language: string | undefined): Promise<string> {
  const normalized = normalizeLang(language)
  // 无语言 / 未注册语言：保持旧 Prism 时代的产物形态（只有 language class）
  if (!normalized) {
    const cls = language ? ` class="language-${escapeHtml(language.trim().split(/\s+/)[0])}"` : ''
    return `<pre><code${cls}>${escapeHtml(code)}</code></pre>`
  }

  try {
    const highlighter = await getHighlighter()
    const html = highlighter.codeToHtml(code, {
      lang: normalized,
      themes: { light: 'vitesse-light', dark: 'vitesse-dark' },
      defaultColor: false,
    })
    // Shiki 产出的 <pre> 自带 shiki 与主题变量 class；这里把语言标识统一成
    // starter 契约的 `language-xxx`，主题作者按这个 class 上色
    return html.replace(/<pre([^>]*)>/, (_m, attrs: string) => {
      const cls = /class="([^"]*)"/.exec(attrs)?.[1] ?? ''
      const merged = [`language-${normalized}`, cls].filter(Boolean).join(' ')
      return attrs.includes('class=')
        ? `<pre${attrs.replace(/class="[^"]*"/, `class="${merged}"`)}>`
        : `<pre${attrs} class="${merged}">`
    })
  } catch {
    // 高亮失败只影响着色，不影响内容：降级为转义纯文本
    return `<pre><code class="language-${escapeHtml(normalized)}">${escapeHtml(code)}</code></pre>`
  }
}