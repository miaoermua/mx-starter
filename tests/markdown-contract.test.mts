/**
 * Markdown 产物契约测试（node --test）
 *
 * 锁定 lib/markdown.ts 全管线（marked 18 lexer/renderer/扩展 + shiki 高亮）
 * 的 HTML 产物形态。class 契约变化必须走这里的断言，不能悄悄改产物。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { renderMarkdown, renderMarkdownSegments } from '../lib/markdown.ts'

/* ---------- 行内标记 ---------- */

test('spoiler：||text|| → <span class="spoiler">，内部行内 Markdown 保留', async () => {
  const html = await renderMarkdown('看这里||**剧透**内容||结束')
  assert.match(html, /<span class="spoiler"><strong>剧透<\/strong>内容<\/span>/)
})

test('katex：$E=mc^2$ → <span class="katex-render">（公式源码转义保留）', async () => {
  const html = await renderMarkdown('质能方程 $E=mc^2$ 很好')
  assert.match(html, /<span class="katex-render">E=mc\^2<\/span>/)
})

test('mention：{GH@user} → <a class="mention">，未知前缀不解析', async () => {
  const html = await renderMarkdown('作者 {GH@miaoer}，另一个 {XX@nope}')
  assert.match(html, /<a class="mention" href="https:\/\/github\.com\/miaoer"/)
  assert.match(html, /target="_blank"/)
  // XX 不在平台表内，原样输出
  assert.match(html, /\{XX@nope\}/)
})

/* ---------- 容器 ---------- */

test('gallery：::: gallery → <div class="container"> 图片组', async () => {
  const html = await renderMarkdown('::: gallery\n![一](/a.jpg)\n![二](/b.jpg)\n:::')
  assert.match(html, /<div class="container">/)
  const imgs = html.match(/<img src="\/[ab]\.jpg" alt="[^"]*">/g) ?? []
  assert.equal(imgs.length, 2)
})

test('banner：::: banner {info} → <div class="container banner info">', async () => {
  const html = await renderMarkdown('::: banner {info}\n通栏提示 **内容**\n:::')
  assert.match(html, /<div class="container banner info">/)
  assert.match(html, /<strong>内容<\/strong>/)
})

test('notice 容器：::: info / ::: warning → <div class="container {type}">', async () => {
  const info = await renderMarkdown('::: info\n提示信息\n:::')
  assert.match(info, /<div class="container info">/)
  assert.match(info, /提示信息/)

  const warning = await renderMarkdown('::: warning\n小心\n:::')
  assert.match(warning, /<div class="container warning">/)
})

test('notice 容器：作者显式标题进 <p class="notice-title">，无标题不出标题行', async () => {
  const titled = await renderMarkdown('::: success 部署完成\n正文\n:::')
  assert.match(titled, /<div class="container success">/)
  assert.match(titled, /<p class="notice-title">部署完成<\/p>/)

  const plain = await renderMarkdown('::: info\n正文\n:::')
  assert.doesNotMatch(plain, /notice-title/)
})

test('notice 容器：未注册的 ::: xxx 不消费，原文按普通文本输出', async () => {
  const html = await renderMarkdown('::: unknown-type\n内容\n:::')
  assert.doesNotMatch(html, /class="container unknown-type"/)
  // 容器语法不被吞：::: 原文仍在产物里
  assert.match(html, /:::/)
})

test('details：::: details 概要 → <details><summary>，无标题用中性 "Details"', async () => {
  const titled = await renderMarkdown('::: details 点我展开\n折叠内容\n:::')
  assert.match(titled, /<details class="container details">/)
  assert.match(titled, /<summary>点我展开<\/summary>/)
  assert.match(titled, /折叠内容/)

  const plain = await renderMarkdown('::: details\n折叠内容\n:::')
  assert.match(plain, /<summary>Details<\/summary>/)
})

test('GitHub Alerts：> [!NOTE] → <div class="alert alert-info">（NOTE 归一为 info 语气）', async () => {
  const html = await renderMarkdown('> [!NOTE]\n> 提示信息，支持 **Markdown**')
  assert.match(html, /<div class="alert alert-info">/)
  assert.match(html, /<p class="alert-title">NOTE<\/p>/)
  assert.match(html, /<strong>Markdown<\/strong>/)
})

test('GitHub Alerts：五种类型都识别，WARNING/CAUTION 各自成类', async () => {
  for (const [type, cls] of [
    ['TIP', 'alert-tip'],
    ['IMPORTANT', 'alert-important'],
    ['WARNING', 'alert-warning'],
    ['CAUTION', 'alert-caution'],
  ] as const) {
    const html = await renderMarkdown(`> [!${type}]\n> 内容`)
    assert.match(html, new RegExp(`<div class="alert ${cls}">`), type)
  }
})

test('普通引用块不受 Alerts 扩展影响', async () => {
  const html = await renderMarkdown('> 这是一段普通引用')
  assert.match(html, /<blockquote>/)
  assert.doesNotMatch(html, /class="alert/)
})

/* ---------- 图片与代码 ---------- */

test('行内图注：![!图注](src) → figure + figcaption；普通 alt 仍是 img', async () => {
  const html = await renderMarkdown('![! beautiful sunset](/img.jpg)\n\n![plain](/x.png)')
  assert.match(html, /<figure><img src="\/img\.jpg" alt="beautiful sunset"><figcaption>beautiful sunset<\/figcaption><\/figure>/)
  assert.match(html, /<img src="\/x\.png" alt="plain">/)
})

test('mermaid：```mermaid → <pre class="mermaid">，源码转义', async () => {
  const html = await renderMarkdown('```mermaid\ngraph TD; A-->B;\n```')
  assert.match(html, /<pre class="mermaid">graph TD; A--&gt;B;<\/pre>/)
})

test('代码块：shiki 命中 → <pre><code class="language-…">，且带 shiki 双主题类', async () => {
  const html = await renderMarkdown('```typescript\nconst a = 1\n```')
  assert.match(html, /<pre[^>]*class="[^"]*language-typescript[^"]*"[^>]*>/)
  assert.match(html, /<code/)
  // shiki 命中时 pre 上还有主题变量类
  assert.match(html, /shiki/)
  assert.match(html, /--shiki-light/)
  assert.match(html, /--shiki-dark/)
})

test('代码块：别名归一（```ts → language-typescript）', async () => {
  const html = await renderMarkdown('```ts\nconst a = 1\n```')
  assert.match(html, /class="[^"]*language-typescript[^"]*"/)
})

test('代码块：未注册语言降级为转义纯文本，class 契约不变', async () => {
  const html = await renderMarkdown('```brainfuck\n++>++\n```')
  assert.match(html, /<pre><code class="language-brainfuck">\+\+&gt;\+\+<\/code><\/pre>/)
})

test('代码块：无语言 → 只有转义文本，无 language class', async () => {
  const html = await renderMarkdown('```\nplain <b>text</b>\n```')
  assert.match(html, /<pre><code>plain &lt;b&gt;text&lt;\/b&gt;<\/code><\/pre>/)
})

/* ---------- 渲染器覆盖 ---------- */

test('标题锚点：id="title-N" 按出现顺序编号', async () => {
  const html = await renderMarkdown('# 一\n\n## 二\n\n### 三')
  assert.match(html, /<h1 id="title-1">/)
  assert.match(html, /<h2 id="title-2">/)
  assert.match(html, /<h3 id="title-3">/)
})

test('站外链接自动 target=_blank；站内链接不加', async () => {
  const html = await renderMarkdown('[外链](https://example.com)\n\n[站内](/posts/a/b)')
  assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noreferrer">/)
  assert.match(html, /<a href="\/posts\/a\/b">站内<\/a>/)
})

test('每次渲染标题序号从 1 重开（无模块级状态泄漏）', async () => {
  await renderMarkdown('# 甲\n\n# 乙')
  const html = await renderMarkdown('# 丙')
  assert.match(html, /<h1 id="title-1">丙<\/h1>/)
})

/* ---------- 链接卡片分段（脚手架自带扩展组） ---------- */

test('链接卡片：脚注引用切成 card 分段，定义行不进正文', async () => {
  const { segments, cards } = await renderMarkdownSegments(
    '正文一段\n\n[^1]\n\n[^1]: https://example.com/page\n',
  )
  assert.equal(cards.length, 1)
  assert.equal(cards[0].source, 'external')
  assert.equal(cards[0].url, 'https://example.com/page')
  assert.equal(segments.some((s) => s.type === 'card' && s.ref === '1'), true)
  for (const s of segments) {
    if (s.type === 'html') assert.doesNotMatch(s.html, /\[\^1\]:/)
  }
})

test('链接卡片：self 路径识别 notes/posts 两类', async () => {
  const { cards } = await renderMarkdownSegments(
    '[^1]\n\n[^2]\n\n[^1]: notes/111\n\n[^2]: posts/cat/slug\n',
  )
  assert.equal(cards.length, 2)
  assert.equal(cards[0].source, 'self')
  assert.equal(cards[0].id, 'notes/111')
  assert.equal(cards[1].source, 'self')
  assert.equal(cards[1].id, 'posts/cat/slug')
})

test('无卡片时单段 html，分段渲染与普通渲染等价', async () => {
  const text = '# 标题\n\n正文 **粗体**'
  const { segments, cards } = await renderMarkdownSegments(text)
  assert.equal(cards.length, 0)
  assert.equal(segments.length, 1)
  const seg = segments[0]
  assert.equal(seg.type, 'html')
  if (seg.type === 'html') {
    assert.equal(seg.html, await renderMarkdown(text))
  }
})