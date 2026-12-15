/**
 * mx 标准 Markdown 扩展（按 core 的语法契约实现，独立编写）
 *
 * 语法与产物（与 core 服务端渲染同构，class 契约不变）：
 * - ||剧透||                      → <span class="spoiler">
 * - $行内公式$                    → <span class="katex-render">（公式渲染交给主题，通常接 KaTeX）
 * - {GH@user} {TW@user} {TG@user} → <a class="mention">
 * - ::: gallery ... :::           → <div class="container">（图片组）
 * - ::: banner {params} ... :::   → <div class="container banner {params}">
 * - ::: info / warning / success … → <div class="container info …">（提示容器，文案中性）
 * - ::: details 概要 ... :::      → <details><summary>（折叠块）
 * - > [!NOTE] …                   → <div class="alert alert-note">（GitHub Alerts）
 * - ![!图注](src)                 → <figure><img><figcaption>
 * - ```mermaid                    → <pre class="mermaid">
 *
 * 同时提供通用渲染器覆盖：标题锚点 id、站外链接、代码语言 class。
 * renderer 覆盖一律用 marked 18 的 token 签名（heading(token: Heading) 等），
 * 参考 Folio（design 仓库）src/lib/content/markdown.ts 的写法。
 *
 * 代码高亮在 lib/markdown.ts 走 marked 18 的 async walker + lib/highlight.ts（shiki）；
 * 本文件只依赖 marked，可单独测试（同步管线下的代码块降级为转义纯文本）。
 */

import {
  Marked,
  type TokenizerAndRendererExtension,
  type Token,
  type Tokens,
} from 'marked'

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const escapeAttr = (s: string) => escapeHtml(s).replace(/"/g, '&quot;')

/** 站内链接判定（/ 开头、hash、mailto/tel、同源） */
export function isInternal(href: string): boolean {
  if (!href) return true
  if (href.startsWith('/')) return true
  if (href.startsWith('#')) return true
  if (href.startsWith('mailto:') || href.startsWith('tel:')) return true
  try {
    const u = new URL(href)
    return u.hostname === (typeof window !== 'undefined' ? window.location.hostname : 'localhost')
  } catch {
    return false
  }
}

/* ---------- 提示容器 / GitHub Alerts 的类型表 ---------- */

/** 作者可写的 `::: xxx` 提示类型（文案中性，不带 i18n） */
export const CONTAINER_NOTICES = ['info', 'success', 'warning', 'error', 'danger', 'note'] as const
export type ContainerNotice = (typeof CONTAINER_NOTICES)[number]

/** GitHub Alerts 的类型；渲染层与 `:::` 共用同一组 class 前缀 */
export const ALERT_TYPES = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const

/* ---------- ||spoiler|| ---------- */

const spoiler: TokenizerAndRendererExtension = {
  name: 'spoiler',
  level: 'inline',
  start(src: string) {
    return src.indexOf('||')
  },
  tokenizer(src: string) {
    const match = /^\|\|([\S\s]+?)\|\|(?!\|)/.exec(src)
    if (!match) return undefined
    return {
      type: 'spoiler',
      raw: match[0],
      tokens: this.lexer.inlineTokens(match[1].trim()),
    }
  },
  renderer(token) {
    const t = token as Token & { tokens?: Token[] }
    const inner = t.tokens ? this.parser.parseInline(t.tokens) : ''
    return `<span class="spoiler">${inner}</span>`
  },
}

/* ---------- $行内公式$ ---------- */

const inlineMath: TokenizerAndRendererExtension = {
  name: 'katex',
  level: 'inline',
  start(src: string) {
    return src.indexOf('$')
  },
  tokenizer(src: string) {
    const match = /^\$([\S\s]+?)\$(?!\$)/.exec(src)
    if (!match) return undefined
    return { type: 'katex', raw: match[0], text: match[1].trim() }
  },
  renderer(token) {
    const text = typeof (token as unknown as { text?: unknown }).text === 'string' ? (token as unknown as { text: string }).text : ''
    return `<span class="katex-render">${escapeHtml(text)}</span>`
  },
}

/* ---------- {GH@user} / {TW@user} / {TG@user} ---------- */

const MENTION_HOSTS: Record<string, string> = {
  GH: 'https://github.com/',
  TW: 'https://twitter.com/',
  TG: 'https://t.me/',
}

const mention: TokenizerAndRendererExtension = {
  name: 'mention',
  level: 'inline',
  start(src: string) {
    return src.indexOf('{')
  },
  tokenizer(src: string) {
    const match = /^{((?<prefix>GH|TW|TG)@(?<name>\w+\b))}\s?/.exec(src)
    if (!match) return undefined
    const { prefix, name } = match.groups as { prefix: string; name: string }
    return { type: 'mention', raw: match[0], prefix, text: name }
  },
  renderer(token) {
    const t = token as unknown as { prefix: string; text: string }
    const href = `${MENTION_HOSTS[t.prefix]}${escapeAttr(t.text)}`
    return `<a class="mention" href="${href}" target="_blank" rel="noreferrer nofollow">${escapeHtml(t.text)}</a>`
  },
}

/* ---------- ::: gallery / ::: banner {params} ---------- */

const container: TokenizerAndRendererExtension = {
  name: 'container',
  level: 'block',
  start(src: string) {
    return src.indexOf(':::')
  },
  tokenizer(src: string) {
    const match = new RegExp(
      // 结尾换行可省略（文档末尾直接闭合 ::: 也能解析）
      '^\\s*::: *(?<name>(gallery|banner)) *({(?<params>(.*?))})? *\n(?<content>[\\s\\S]+?)\\s*::: *(?:\\n *)*\\n?',
    ).exec(src)
    if (!match) return undefined
    const { name, params, content } = match.groups as {
      name: string
      params?: string
      content: string
    }
    return {
      type: 'container',
      raw: match[0],
      name,
      params: params || '',
      images: this.lexer.inlineTokens(content),
      blocks: this.lexer.blockTokens(content),
    }
  },
  renderer(token) {
    const t = token as unknown as { name: string; params?: string; images?: Token[]; blocks?: Token[] }
    if (t.name === 'gallery') {
      return `<div class="container">${this.parser.parseInline(t.images ?? [])}</div>`
    }
    if (t.name === 'banner') {
      const cls = ['container', 'banner', t.params].filter(Boolean).join(' ')
      return `<div class="${cls}">${this.parser.parse(t.blocks ?? [])}</div>`
    }
    return ''
  },
}

/* ---------- ::: info / ::: details / ::: warning …（提示容器与折叠块） ---------- */

const noticeContainer: TokenizerAndRendererExtension = {
  name: 'noticeContainer',
  level: 'block',
  start(src: string) {
    return src.indexOf(':::')
  },
  tokenizer(src: string) {
    // 与 gallery/banner 容器互斥：那两个名字由 container 扩展消费，这里不认
    const match = /^::: *(?<name>[a-zA-Z][\w-]*) *(?<title>[^\n]*)\n(?<content>[\s\S]+?)\n?:::[ \t]*(?:\n|$)/.exec(
      src,
    )
    if (!match) return undefined
    const { name, title, content } = match.groups as {
      name: string
      title: string
      content: string
    }
    const kind = name.toLowerCase()
    if (kind === 'gallery' || kind === 'banner') return undefined
    if (kind !== 'details' && !(CONTAINER_NOTICES as readonly string[]).includes(kind)) {
      return undefined
    }
    const token: Token = {
      type: 'noticeContainer',
      raw: match[0],
      kind,
      title: title.trim(),
      blocks: this.lexer.blockTokens(content),
    }
    return token
  },
  renderer(token) {
    const t = token as unknown as { kind: string; title?: string; blocks?: Token[] }
    const body = this.parser.parse(t.blocks ?? [])
    if (t.kind === 'details') {
      // 折叠块：原生 <details>，标题中性（"Details"），文案不带 i18n
      const summary = t.title?.trim() || 'Details'
      return `<details class="container details"><summary>${escapeHtml(summary)}</summary><div class="details-body">${body}</div></details>`
    }
    // 提示容器：class 契约 `<div class="container {type}">`，标题行只在作者显式给标题时出现
    const cls = ['container', t.kind].filter(Boolean).join(' ')
    const heading = t.title?.trim()
      ? `<p class="notice-title">${escapeHtml(t.title.trim())}</p>`
      : ''
    return `<div class="${cls}">${heading}<div class="notice-body">${body}</div></div>`
  },
}

/* ---------- GitHub Alerts（> [!NOTE]） ---------- */

const ALERT_HEADER = /^ {0,3}>[ \t]?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i
const QUOTE_LINE = /^ {0,3}>[ \t]?(.*)$/

/** NOTE → info 语气归一（与容器共用同一组 class 后缀） */
function alertClass(type: string): string {
  const t = type.toUpperCase() === 'NOTE' ? 'info' : type.toLowerCase()
  return t
}

const githubAlert: TokenizerAndRendererExtension = {
  name: 'githubAlert',
  level: 'block',
  start(src: string) {
    const index = src.search(/^ {0,3}>[ \t]?\[!/m)
    return index >= 0 ? index : undefined
  },
  tokenizer(src: string) {
    const firstBreak = src.indexOf('\n')
    const firstLine = (firstBreak === -1 ? src : src.slice(0, firstBreak)).replace(/\r$/, '')
    const header = ALERT_HEADER.exec(firstLine)
    if (!header) return undefined

    let offset = firstBreak === -1 ? src.length : firstBreak + 1
    const body: string[] = []
    while (offset < src.length) {
      const next = src.indexOf('\n', offset)
      const end = next === -1 ? src.length : next
      const line = src.slice(offset, end).replace(/\r$/, '')
      const quoted = QUOTE_LINE.exec(line)
      if (!quoted) break
      body.push(quoted[1] ?? '')
      if (next === -1) {
        offset = src.length
        break
      }
      offset = end + 1
    }

    const token: Token = {
      type: 'githubAlert',
      raw: src.slice(0, offset),
      alertType: header[1].toUpperCase(),
      blocks: this.lexer.blockTokens(body.join('\n')),
    }
    return token
  },
  renderer(token) {
    const t = token as unknown as { alertType: string; blocks?: Token[] }
    const body = this.parser.parse(t.blocks ?? [])
    const cls = ['alert', `alert-${alertClass(t.alertType)}`].join(' ')
    // 标题行用类型名本身（NOTE / TIP / …），中性文案，不引 i18n
    return `<div class="${cls}"><p class="alert-title">${escapeHtml(t.alertType)}</p><div class="alert-body">${body}</div></div>`
  },
}

/* ---------- 渲染器覆盖（marked 18 token 签名） ---------- */

/** 创建一次渲染用的实例（标题序号每次从 1 开始，避免模块级状态） */
export function createMarked(options: { async?: boolean } = {}) {
  let headingIndex = 0

  const instance = new Marked({
    gfm: true,
    breaks: false,
    async: options.async ?? false,
    extensions: [spoiler, inlineMath, mention, container, noticeContainer, githubAlert],
  })

  instance.use({
    renderer: {
      heading(token: Tokens.Heading) {
        headingIndex += 1
        return `<h${token.depth} id="title-${headingIndex}">${token.text}</h${token.depth}>`
      },
      link(token: Tokens.Link) {
        const safe = escapeAttr(token.href)
        const titleAttr = token.title ? ` title="${escapeAttr(token.title)}"` : ''
        if (isInternal(token.href)) return `<a href="${safe}"${titleAttr}>${token.text}</a>`
        return `<a href="${safe}"${titleAttr} target="_blank" rel="noreferrer">${token.text}</a>`
      },
      image(token: Tokens.Image) {
        if (typeof token.href !== 'string') return ''
        const rawAlt = token.text || ''
        // alt 以 ! 或 ¡ 开头 → 输出 figure + figcaption
        const isCaption = /^[!¡]/.test(rawAlt)
        // 标记后的空格一并剥掉：`![! 图注]` 的 figcaption 不留前导空格
        const caption = rawAlt.replace(/^[!¡]\s*/, '')
        const safeSrc = escapeAttr(token.href)
        if (!isCaption) return `<img src="${safeSrc}" alt="${escapeAttr(rawAlt)}">`
        return `<figure><img src="${safeSrc}" alt="${escapeAttr(caption)}"><figcaption>${escapeHtml(caption)}</figcaption></figure>`
      },
      code(token: Tokens.Code) {
        if (token.lang === 'mermaid') return `<pre class="mermaid">${escapeHtml(token.text)}</pre>`
        const lang = token.lang ? ` class="language-${escapeAttr(token.lang)}"` : ''
        return `<pre><code${lang}>${escapeHtml(token.text)}</code></pre>`
      },
    },
  })

  return instance
}