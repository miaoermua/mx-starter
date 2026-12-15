# AGENTS.md

面向在此仓库工作的 AI 编码助手与人类贡献者的约束与指引。

## 定位

Mix Space **通用主题脚手架**：core v12.x（API v2，SDK 6.0.0）+ Next.js 16 App Router（React 19）。
目标是覆盖 mx 全部访客侧特性的通用模板——仓库不附带任何主题 CSS，价值在数据层与页面骨架。
许可证 GPL-3.0。

## 架构红线

1. **数据只能经 `lib/api/index.ts` 的 24 个方法获取**。页面/组件禁止直接 fetch core。SSR 请求统一经 `lib/api/http.ts` 走 SDK 6.0.0 的通用 proxy（UA / 访客 IP / 错误映射都在那一层），route handler 的转发走同文件的 `proxyRequest`。
2. **core 响应形状的差异（信封、分页、字段命名）只允许改 `lib/api/adapter.ts`**，且必须收敛在这一个文件里。业务代码看到的永远是 adapter 归一化后的 camelCase 模型。
3. `MX_CORE_URL` 为空时必须能完整跑（mock 兜底，`lib/api/mock.ts`）。新增数据方法必须同时补 mock 分支。
4. 页面默认是 Server Component（`async function` + `await` 取数）。客户端组件仅限交互必需（评论表单、点赞、灯箱、运行时效果），放 `components/` 对应目录。
5. 不引入 CSS 框架、不内联大段样式。组件输出带语义化 className 的裸 DOM，样式归主题作者。
6. 不保留任何特定主题的专属实现（壁纸 API、夜间自动切换、复制提示、主题私有配置项等）。通用能力才进脚手架；`lib/theme-config.ts` 只放最小通用字段（background / custom_css / custom_script），扩展字段由主题自己加。
7. 通用的 DOM 钩子保持稳定：`.head-menu`、`.search-btn`、`.toggle-btn`、`.light-btn`、`.to-top`、`.comment-item`、`.comment-child`。ThemeRuntime 依赖它们，改名必须同步。

## 环境变量

见 `.env.example`：`MX_CORE_URL`（空 = mock）、`MX_API_PREFIX`（固定 /api/v2）、`MX_SSR_UA`（必须含 mx-space，否则被 SpiderGuard 拦）、`MX_THEME_NAME`（对应后台 Snippet name）、`MX_TRUSTED_PROXY_HOPS`（XFF 链路层数）、`DEV_ORIGINS`（开发时额外可信 dev origin，手机真机预览用）。

## 运行时与工具链

- Node.js >= 22.12、pnpm 10（`packageManager` 字段已锁定），lock 文件入库。
- Next 16 / React 19：路由的 `params` 与 `searchParams` 是 **Promise**，必须 `await`；`headers()` / `cookies()` 同理。新加动态路由不要写成同步解构。
- TypeScript 6：`baseUrl` 已废弃，路径别名只靠 `paths`（相对 tsconfig 解析）。
- ESLint 用扁平配置 `eslint.config.mjs`（`eslint-config-next` 16 直接导出数组）；`next lint` 已移除，脚本是 `eslint .`。
- Prettier 只做格式，不含 Tailwind 插件（本仓库不引入 CSS 框架）。
- `.github/dependabot.yml` 每周检查 npm 与 GitHub Actions 更新，依赖升级走 PR 评审。
- **pnpm workspace 陷阱**：家目录 `/Users/miaoer` 有一个旧的 pnpm workspace（`pnpm-workspace.yaml`），裸跑 `pnpm install` / `pnpm verify` 会把本仓库吸进那个 workspace 解析依赖。所有 pnpm 命令必须带 `--ignore-workspace`（如 `pnpm --ignore-workspace verify`）；`next build` 也会打一条忽略警告，属正常现象。

## SDK 6.0.0 的三个覆盖陷阱（lib/api/http.ts 已处理，改动前必读）

SDK 的默认行为与本仓库契约冲突，全部在 `createClient` 的 options 里显式覆盖：

1. **`transformResponse`**：SDK 默认递归 camelcaseKeys。adapter 按线上 snake_case 编写，必须传恒等函数 `(d) => d`。注意 SDK 用 `options.transformResponse || 默认值` 判断——传 `null` 会被默认值覆盖，必须传 truthy 函数。
2. **`getDataFromResponse`**：SDK 默认解 `{ data, meta.pagination }` 信封并重组。v2 各接口信封形态不一（裸对象 / `{ data }` / `{ data, pagination }`），adapter 需要原始 body 自己判形状，这里只取已解析好的 `data`。
3. **`customThrowResponseError`**：SDK 默认假设错误体是 v3 的 `{ error: { code, message } }`，v2 是扁平 `{ ok: 0, code?, message }`，默认解析会得到空 message。这里原样抛出 adapter 的响应对象，由 `mapResponseError` 按语义映射：403 + 业务码 14000 → `PasswordRequiredError`；404 → `NotFoundError`；422 且 message 形如 `id|nid: Invalid …` → `NotFoundError`（其余 422 是参数错误，`ApiError` 冒泡）；其余 → `ApiError`；传输层失败 → `NetworkError`。

API 前缀 `/api/v2` 由 endpoint 决定，与 SDK 版本是两个独立维度。

## 命令

- `pnpm dev` 开发（mock 模式零依赖）
- `pnpm typecheck` 提交前必须全绿
- `pnpm lint` / `pnpm build`
- `pnpm test`（node --test，不额外引入测试框架；被测试直接加载的模块不能带 TypeScript parameter property，Node 的 strip-only 模式不支持）
- `pnpm format` / `pnpm format:check`
- `pnpm verify` typecheck → lint → test → build 全跑（同样要 `--ignore-workspace`）

## 版本与分支

- `main`：API v2（core v12.x），唯一受支持的主线。
- v3 适配：从 main 切 `next` 分支开发，成熟前不要合回；v3 定案后翻转默认分支，v2 留维护分支。
- core 若发布 v13+，不要在 main 上兼容两代，走 next 分支。

## Markdown 扩展

`lib/markdown-extensions.ts` 是 mx 标准语法的唯一实现处（spoiler / katex / mention / gallery / banner / notice 容器 / details / GitHub Alerts / figure / mermaid），`lib/markdown.ts` 只做调用（marked 18 async 管线 + shiki 高亮接线）与链接卡片分段。

- marked 18 的 renderer 覆盖是 **token 签名**（`heading(token: Heading)`、`link(token: Link)`、`image(token: Image)`、`code(token: Code)`），不再是多参数位置形式；扩展 token 的自定义字段经 `as unknown as` 收窄读取。
- 代码高亮在 SSR 阶段由 `lib/highlight.ts`（shiki 4，双主题 CSS 变量）完成，浏览器零高亮 JS；产物保持 `<pre><code class="language-xxx">` 形态（shiki 命中时 pre 上追加 `language-xxx` 与主题变量类）。未注册语言降级为转义纯文本，不抛错。注意 shiki 4 的 bundled 子集里 bash 系只有 `bash`（`shell-script` 需要外部加载，放进 langs 会让 createHighlighter 抛错）。
- 提示容器（`::: info` 等）与 GitHub Alerts（`> [!NOTE]`）的文案是中性英文 / 类型名本身，**不引 i18n**。
- 产物契约由 `tests/markdown-contract.test.mts` 锁定，改语法先看这份测试。
- **新增语法必须对齐 core 的语法契约**（产物 class 与结构一致），不要在语法层自创新写法。
- core 的 `apps/` 是 AGPL-3.0，**不要拷贝其源码**；按语法行为独立实现，本仓库是 GPL-3.0。
- 语法实现只依赖 marked，不要在这里引入 React 或数据层依赖。

## 可选扩展

`app/api/link-preview/`、`lib/link-cards.ts`、`lib/link-preview.ts`、`components/content/LinkCard.tsx` 是一组（链接卡片，通用形态：self 卡走数据层、external 卡走 og 抓取、gh 卡直连 GitHub 公共 API，**不接 core 的 enrichment 服务**），互相依赖，增删必须整组进行。文件头有标注。

## 协作约定

- 不要执行 `git commit` / `git push`，改动只落工作区，由用户自行提交。
- 不要把 `docs/` 级别的长篇设计文档搬进仓库；设计讨论放 issue 或用户自己的笔记。
- 新增依赖需要明确理由（当前运行时依赖 6 个：next / react / react-dom / @mx-space/api-client / marked / shiki）。
- 本仓库只承担脚手架职责：CSS 框架、i18n 框架、测试框架、主题专属配置都不进这里。`design`（Folio）那类完整主题的实现不能整包复制过来。