/**
 * Markdown 渲染管线（marked 18，服务端）
 *
 * 语法能力见 lib/markdown-extensions.ts（mx 标准扩展 + marked 18 token 签名的渲染器覆盖）。
 * 代码高亮走 marked 18 的 async walker：代码 token 在 walkTokens 阶段经
 * lib/highlight.ts（shiki）预渲染成 HTML 挂在 token 上，renderer.code 直接透传，
 * 产物保持 `<pre><code class="language-xxx">` 形态（浏览器零高亮 JS）。
 *
 * 渲染是异步的（marked async 实例），调用方必须 await。
 * 本文件只负责：调用渲染实例、链接卡片分段（脚手架自带，可整组移除）。
 */

import { createMarked, escapeHtml } from './markdown-extensions'
import { highlightBlock } from './highlight'
import { extractFootnoteCards, type LinkCardRef } from './link-cards'
import { extractHeadings, firstLevel, type TocHeading } from './toc'

// TOC 纯函数已拆到 ./toc（客户端 ArticleTree 直接用，避免把本模块的
// marked / link-preview / shiki 链打进浏览器）。这里 re-export 保持既有引用可用。
export { extractHeadings, firstLevel }
export type { TocHeading }

/** 代码 token 上挂预渲染 HTML 的私有字段（walkTokens 写入、renderer 读取） */
type CodeTokenWithHtml = { type: string; lang?: string; text: string; renderedHtml?: string }

/**
 * 渲染 Markdown 为 HTML（每次调用独立实例，标题序号从 1 开始）。
 *
 * mermaid 保持旧产物 `<pre class="mermaid">`（渲染交主题客户端补水）；
 * 其余代码块交 shiki（未注册语言 / 无语言降级为转义纯文本，产物形态不变）。
 */
export async function renderMarkdown(text: string): Promise<string> {
  if (!text) return ''

  const instance = createMarked({ async: true })
  instance.use({
    walkTokens(token) {
      if (token.type !== 'code') return
      const code = token as unknown as CodeTokenWithHtml
      if (/^mermaid\b/i.test((code.lang ?? '').trim())) return
      // 异步 walker：marked 会 await 这个 promise 再继续渲染
      return highlightBlock(code.text, code.lang).then((html) => {
        code.renderedHtml = html
      })
    },
    renderer: {
      code(token) {
        const code = token as unknown as CodeTokenWithHtml
        if (/^mermaid\b/i.test((code.lang ?? '').trim())) {
          return `<pre class="mermaid">${escapeHtml(code.text)}</pre>`
        }
        // walkTokens 阶段已预渲染；同步兜底（理论上不会走到）保持旧形态
        return code.renderedHtml ?? `<pre><code>${escapeHtml(code.text)}</code></pre>`
      },
    },
  })

  const html = await instance.parse(text)
  return typeof html === 'string' ? html : ''
}

/* ---------- 链接卡片分段渲染 —— 【脚手架自带：kami 扩展移植，可整组移除】 ---------- */

export type MarkdownSegment = { type: 'html'; html: string } | { type: 'card'; ref: string }

export interface MarkdownSegmentsResult {
  segments: MarkdownSegment[]
  cards: LinkCardRef[]
}

/**
 * 渲染含链接卡片脚注的 Markdown，切成「HTML 片段 / 卡片」分段数组。
 *
 * [^N]: URL 定义 + 正文 [^N] 引用（语法见 lib/link-cards.ts）。
 * 实现：extractFootnoteCards 把引用替换为占位注释（独占段落，marked 按 html block
 * 原样透传），渲染后按注释 split 成段。无卡片时单段 html，输出与 renderMarkdown 一致。
 */
export async function renderMarkdownSegments(text: string): Promise<MarkdownSegmentsResult> {
  const { body, cards } = extractFootnoteCards(text)
  const html = await renderMarkdown(body)
  if (!cards.length) {
    return { segments: [{ type: 'html', html }], cards }
  }

  const parts = html.split(/<!--linkcard:([\w-]+)-->/)
  const segments: MarkdownSegment[] = []
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      if (parts[i]) segments.push({ type: 'html', html: parts[i] })
    } else {
      segments.push({ type: 'card', ref: parts[i] })
    }
  }
  if (!segments.length) {
    segments.push({ type: 'html', html })
  }
  return { segments, cards }
}