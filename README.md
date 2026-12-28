[中文](./README.md) | [English](./README_EN.md)

# @dsh-external/ui-prompt-optimizer

## 介绍

`ui-prompt-optimizer` 是 DSH 客户端的「优化提示词」插件。它在会话聊天输入区添加一个图标按钮，点击后打开**优化预览面板**：由所选模型把当前未发送的草稿改写成一个或多个候选版本，你可以先预览、换一批、切换改写模板，确认后才替换聊天框里的原文；替换后按钮变为「撤回」，一键恢复原始提示词。

适配 **DSH 0.4.0-rc.1**，亮色与暗色主题均可正常显示。本插件是 **Web 客户端插件**，对 DSH 的 Web 与桌面端界面生效；TUI、ACP、headless 等非 Web 客户端不加载浏览器侧 UI。

## 安装

```bash
# 构建（Node.js 22/24+，不需要额外的 dsh 源码 checkout）
npm install
npm run build

# 从本地目录安装到 profile（或用生成的 tgz）
dsh plugin --profile desktop add E:/Git/dsh-plugin/ui-prompt-optimizer
```

也可以在 DSH 的「插件」页安装，或用打包文件：

```bash
npm pack   # 生成 dsh-external-ui-prompt-optimizer-<版本>.tgz
```

构建产物：host 为**自包含**的 `lib/index.js`（内联 zod 与 `@deepseek-ai/dsh-*` helper），client 为 `lib/client.js`。官方渠道把插件装进 profile 后，宿主只从插件自身目录解析运行期依赖，未打包的 `lib/index.js` 会让该行以 `failed to import` 停用。

## 使用

1. 启动 DSH 并进入一个会话。
2. 在聊天框输入尚未发送的草稿。
3. 点击输入区工具行中的「优化提示词」星形按钮。
4. 在弹出的**优化预览面板**中等待候选生成；可选择改写模板、点击「换一批」重新生成。
5. 在候选卡片上点「使用此版本」才会替换草稿；「复制」可复制单个候选；「关闭」或 `Esc` 放弃本次优化。
6. 替换后按钮变为「撤回」图标，点击恢复原始提示词，确认后正常发送即可。

生成失败、超时或部分候选失败都会在面板内直接显示原因，不会静默无反应；关闭面板会取消仍在生成的请求。

## 设置

设置 → **提示词优化**（亮/暗主题均可读）。

| 配置项 | 控件 | 说明 |
|---|---|---|
| 优化模型 | 下拉选择 | 「跟随默认模型选择」或任意已注册的 provider/model |
| 思考强度 | 分级选择器 | 「跟随模型默认」或所选模型提供的档位，逐档说明速度与质量 |
| 系统提示词 | 多行文本 | 自定义改写用的系统提示词；留空使用内置提示词 |
| 风格要求 | 预设 + 文本 | 简洁 / 详细 / 结构化 / 委婉礼貌 / 保留原风格，可再手动改写 |
| 提示词模板 | 列表 | 命名保存常用改写要求，在预览面板里按次选用 |
| 候选版本数 | 下拉 | 一次优化生成 1–8 个候选 |
| 并发请求数 | 下拉 | 同时生成的候选数量 1–8 |
| 单个候选超时 | 数字（秒） | 5–300 秒；超时候选计为失败，其余照常返回 |

- 配置保存在**部署侧**（所有会话、所有浏览器共用）；浏览器另存一份本地镜像，只用于首屏立即回显。
- 保存后下一次优化立即使用新配置，无需重启。
- 未挂载存储服务的部署只能读取，保存按钮会禁用并给出说明。

### 数据结构与存储键

```ts
interface PromptOptimizerConfig {
  /** 优化路由；null = 跟随默认模型选择 */
  model: { provider: string; model: string } | null
  /** 思考强度 id；null = 跟随有效模型默认档 */
  reasoningEffort: string | null
  /** 完整系统提示词覆盖；null = 内置提示词 */
  systemPrompt: string | null
  /** 追加在系统提示词后的风格要求；null = 无 */
  style: string | null
  /** 命名改写模板 */
  templates: { id: string; name: string; instruction: string }[]
  /** 一次生成的候选数（1-8） */
  candidateCount: number
  /** 同时生成的候选数（1-8） */
  concurrency: number
  /** 单个候选超时（毫秒，5000-300000） */
  timeoutMs: number
}
```

| 位置 | 键 |
|---|---|
| DSH 存储域 | `dsh_external_prompt_optimizer`（version `1`） |
| 表 | `config` |
| 行键（单例） | `default` |
| 浏览器镜像（localStorage） | `dsh-external/ui-prompt-optimizer/config` |

旧版本保存的配置无需迁移：新增字段按默认值补齐（候选 2 个、并发 2、单候选超时 60 秒）。

## 功能

- **预览后替换**：候选先在浮层面板预览，点「使用此版本」才写入草稿；面板不覆盖用户在生成期间的新输入。
- **多候选**：一次生成多个改写版本并排对比，可「换一批」。
- **模板与风格**：系统提示词、风格要求、命名模板三级定制，模板在预览面板按次选用。
- **并发与超时**：候选按并发上限并行生成，每个候选有独立时限；断开连接或关闭面板会中止全部在途生成；部分失败返回成功的候选并注明失败原因。
- **撤回**：替换后一键恢复原始提示词；清空草稿自动复位。
- **面板可折叠、可缩放**：头部折叠按钮或**点击面板外的区域**都会把面板收成标题栏（不中断生成，候选仍在；折叠时保留自定义宽度、底边位置不变，高度自动收起），左上角手柄可拖拽调整宽高（限制在窗口内）；关闭按钮或 `Esc` 才退出。折叠、关闭、换一批均为图标按钮（悬停显示名称）；面板为不透明底，不使用透明或毛玻璃效果。
- **过渡动画**：面板出现、折叠/展开与关闭都带平滑过渡（仅位移与尺寸变化，无透明渐变；拖拽缩放保持即时跟手）；系统开启「减少动态效果」时自动禁用动画。
- **主题适配**：全部使用 DSH 双主题 token（`--dsw-alias-*`），无亮色回退值，亮/暗主题下均清晰可读。

### Host API

插件内部使用以下接口，普通用户不需要直接调用。桌面端与 Web 端经同一 webServer 路由访问（桌面端由 `dsh-app://app` 代理并携带登录凭据）。

**优化提示词**

```http
POST /@dsh-external/ui-prompt-optimizer/api/optimize
Content-Type: application/json
```

请求体：

```json
{
  "prompt": "要优化的草稿",
  "candidates": 2,
  "templateId": null,
  "style": null,
  "systemPrompt": null
}
```

`candidates`（1-8）、`templateId`、`style`、`systemPrompt` 均可省略，省略时使用已保存设置。

成功响应：

```json
{ "candidates": ["候选一", "候选二"], "errors": [], "optimized": "候选一" }
```

全部失败返回 `502` 并附 `errors`；请求非法返回 `400`；没有可用模型返回 `503`。

**读取设置**

```http
GET /@dsh-external/ui-prompt-optimizer/api/config
```

返回 `{ "config": …, "defaults": …, "selection": …, "storage": true }`。

**保存 / 恢复设置**

```http
PUT    /@dsh-external/ui-prompt-optimizer/api/config
DELETE /@dsh-external/ui-prompt-optimizer/api/config
```

**模型目录**

```http
GET /@dsh-external/ui-prompt-optimizer/api/models
```

返回各 provider 的模型与思考档位。

## 开发

```bash
npm install        # 依赖固定对齐 DSH 0.4.0-rc.1（dsh-llm / dsh-storage-domain 0.4.0-rc.1、React 19）
npm run typecheck  # host（tsc）+ client（tsc）双侧类型检查
npm run build      # tsc 产出类型声明，tsdown 打包 host 自包含 bundle 与 client bundle
```

| 文件 | 职责 |
|---|---|
| `src/shared.ts` | 双半共享的配置契约、默认值、风格预设、系统提示词装配 |
| `src/index.ts` | Host 半：设置存储、模型目录、候选并发生成（超时/中止） |
| `src/client/index.ts` | 浏览器半：按钮、优化预览面板、主题化样式 |
| `src/client/settings.ts` | 设置页 |
| `src/client/api.ts` | Host API 的类型化封装 |

插件页显示的名称、描述与图标来自 `locale/en.json` / `locale/zh.json` 的 `meta.title` / `meta.description`（按界面语言取值）与根目录 `icon.svg`（由 `package.json` 的 `icon` 声明），图标沿用 DSH 内置/实验性插件的 36×36 蓝系渐变风格。

兼容性：DSH `0.4.0-rc.1`（已实测）；`webServer`/`llm`/`storageDomain`/`agentDefaultModel` 服务与 composer/设置 slot 均按 0.4.0-rc.1 契约使用。
