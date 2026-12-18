# dsh-writing-preset

DeepSeek Harness（DSH）的「写作」预设：通用写作、干净上下文、直接写文件。

- 声明并验证的 DSH 版本：**0.3.0-rc.4**（`engines.dsh` 精确匹配；其它版本未测试，会被拒绝）
- 版本约定：插件版本跟随所支持的 DSH 版本，尾部 `.N` 是内部小版本，例如 `0.3.0-rc.4.0`
- 许可：[MIT](LICENSE)

## 它提供什么

- **人设**：一段很短的写作助手 prompt。`complete: true` 让系统提示词只剩这一段，可在 [cordis.patch.yml](cordis.patch.yml) 的 `persona.prefix` 修改。
- **工具（恰好 8 个）**：`read`、`write`、`edit`、`read_image`、`glob`、`grep`、`web_search`、`web_fetch`。由 `tool-registry-native` 的 allow 白名单限定；不声明 skill 工具、MCP 工具、shell、subagent、plan、todo、present 等。
- **文件护栏**：`fs-observation-policy` 要求覆盖或编辑前先读；读取后文件又变了会被拒绝，要求重读。
- **压缩**：`compaction-basic`、`command-compact`、`tool-result-pruner`。
- **上下文**：不加载 AGENTS.md（项目的和全局的都不加载）；保留必需的工作目录上下文。
- **飞书 CLI 遮蔽**：桌面 profile 如果装了 `@deepseek-ai/dsh-feishu`，宿主会给所有 agent 注册必需的 `feishu:cli` 运行时上下文。本预设用 [mute-feishu-cli-context.js](mute-feishu-cli-context.js) 在写作预设作用域里注册同名的空上下文，只把写作会话里这条盖掉；没装飞书也没有影响。
- **不包含**：固定写作流程、worldbook、写作技能、长期记忆、双模式等。

## 安装

Web 界面：**插件 → 添加插件 → 本地目录**，选择本仓库目录。

或用 DSH 的 `plugin_manager` 工具，以本目录为 target 执行 `install_bundle`。

装好之后**新建会话**，在预设选择器里选 **写作**。已有会话保持创建时的预设版本。

## 文件

- `cordis.patch.yml` — `writing` 预设声明：persona、工具白名单、文件策略、压缩、飞书遮蔽。
- `mute-feishu-cli-context.js` — 作用域内的 `feishu:cli` 空上下文。
- `package.json` — bundle manifest；`engines.dsh` 只声明 `0.3.0-rc.4`。

## 已验证（Windows）

在 DSH 0.3.0-rc.4 上复测：系统提示词只有人设（34 token）；恰好 8 个工具；没有 skill 工具、没有 AGENTS.md；运行时上下文只剩 `working-directory:current`。

在 DSH 0.3.0-rc.3 上完整验证过：

- 没读文件就 `edit`：返回 `FS_NOT_OBSERVED` / `file has not been read — read the file, then retry`，文件不变。
- 先 `read` 再 `edit`：成功并产生 diff。
- 写作会话的运行时上下文只剩 `working-directory:current`；飞书那条不出现，其它预设照旧。

## License

[MIT](LICENSE)
