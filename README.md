# dsh-writing-preset

DeepSeek Harness（DSH）的「写作」预设：干净上下文的通用写作，直接写文件，可按需委派子智能体协作。

- 当前版本：[**0.3.0-rc.5.0**](https://github.com/jianghaowenjhw/dsh-writing-preset/releases/tag/v0.3.0-rc.5.0)
- 兼容范围：**DSH 0.3.0-rc.3 至 0.3.0 正式版**（含两端），不含 0.3.1 的预发布版或更高版本。
- 版本约定：插件版本以本次对照的 DSH 版本为基准，尾部 `.N` 是插件修订号。安装时以 [package.json](package.json) 的 `engines.dsh` 为准，不要求版本号一一对应。
- 许可：[MIT](LICENSE)

最低版本是 rc.3，因为 DSH 从这一版才[支持原生工具白名单 `allow`](https://github.com/deepseek-ai/deepseek-harness/commit/779d074908a77b42f2c0a43a4be965ced360771b)。更早的版本不会按这份名单限制工具，写作会话可能获得额外的宿主工具。

## 它提供什么

- **共用写作说明**：一段很短的 prompt（[cordis.patch.yml](cordis.patch.yml) 的 `persona.prefix`），主会话和子智能体共用，不指定角色。交付独立文档时默认写成 Markdown 文件，完成后在对话里简短说明；没让改的地方不动，不确定就问，联网默认不主动。委派时要求讲清任务、交付要求、是否写文件及写入位置，避免并发修改同一文件；子智能体只有在委派者明确授权并指定写入位置时才写文件，否则直接返回结果。
- **工具**：默认 14 个。保留原 8 个：`read`、`write`、`edit`、`read_image`、`glob`、`grep`、`web_search`、`web_fetch`；加上 6 个协作工具：`subagent`、`subagent_fork`、`list_subagent_models`、`list_agents`、`send_message`、`wait_agent`。根会话打开 Team mode 后，根和子代还会出现 4 个任务板工具：`team_task_create`、`team_task_list`、`team_task_get`、`team_task_update`，共 18 个；新会话默认关闭 Team mode，所以默认是 14 个。
- **没有的工具**：`workflow`、`interrupt_agent`、`skill`、shell、todo、present 等。白名单之外的工具（包括所有 MCP 工具，如 Anysearch）在写作会话里不可见、不可调用；宿主插件和 MCP 连接本身不会被关闭，其它预设照旧。
- **协作**：`subagent` 启动干净上下文的新子代，可选 `provider`、`model`、`reasoning_effort` 路由（`provider` 与 `model` 必须成对；可用路由由宿主的模型选择设置授权，用 `list_subagent_models` 查询；不填则沿用父级或默认路由）。`subagent_fork` 继承父级已完成的对话轮次，不含当前尚未结束的轮次，之后不再同步。子代沿用父级当前的写作预设（同一说明、工具白名单和护栏），不能换用其它预设；委派深度和并发受宿主上限约束。
- **文件护栏**：`fs-observation-policy` 要求覆盖或编辑已有文件前先读；读取后文件又变了会被拒绝，要求重读。
- **压缩**：`compaction-basic`、`command-compact`、`tool-result-pruner`。
- **不包含**：固定写作流程、worldbook、写作技能、长期记忆、双模式等。

### 上下文策略（[context-policy.js](context-policy.js)）

只作用于 `writing` 预设，不关闭宿主里的任何插件：

- **静默提示**：在写作作用域内用同名空上下文覆盖四类官方连接器的 CLI 路径提示（`feishu:cli`、`wecom:cli`、`dingtalk:cli`、`tencent-meeting:cli`）和 Timeline 的两条必需上下文 `timeline:state`、`timeline:maintenance`；进入模型前过滤来源为 `timeline-priority` 的消息。对之后才出现的其它 `*:cli` 尽力遮蔽；同作用域已有同名注册时不覆盖、不屏蔽。必需的 `working-directory:current`、`subagent:identity` 等上下文保留。
- **按需协作提醒**：只在相关情况出现。Team mode 开启时提示任务板变更不会唤醒智能体、也不会结束 `wait_agent`，需要他人行动时用 `send_message`；子代只会提示权限范围在启动时已固定、受限操作被拒后不要重复尝试；委派深度用尽时提示不要再委派。
- **不自动加载**全局或项目的 `AGENTS.md`、`CLAUDE.md`。
- **自动读 `WRITING.md`**：在每一步开始前读取当前本地工作目录下的 `WRITING.md`。修改或删除只更新当前有效的注入快照（下一步生效，单纯刷新上下文不会重读），不会撤回已经发出或留在会话历史里的旧内容。只接受该目录内的普通文件，严格 UTF-8，非空且不超过 **65536 字节**；不向父目录查找、不进入子目录、不跟随符号链接；不满足条件、读取失败或当前选择了远程主机时，当作没有内容。内容前加一行来源说明后作为项目写作指引注入，文件本身不会被改动，用户本次的要求优先。路径和大小上限不可配置。

> [!WARNING]
> `WRITING.md` 的内容会被模型当作当前目录的项目写作指示。只在信任的项目里使用，不要放不可信来源的指令。切换到另一个项目时建议新建会话，避免旧项目的 `WRITING.md` 仍留在对话历史里。

示例（放在项目根目录）：

```md
# 写作约定
- 读者：工程团队
- 语气：直接、具体
- 默认交付：Markdown 文件，完成后在对话里只做简短说明
- 不要补写或编造我没有提供的数字与引文
```

## 边界

- 这里的上下文策略和工具白名单**不是对任意插件的隔离或安全沙箱**。它只覆盖上面列出的上下文和 `timeline-priority` 消息，也只限制写作会话里模型可见的工具名；其它插件新增的提示、工具、钩子或消息不在此保证范围内。
- 子智能体的写入约定**不是写权限隔离**。主会话和子代共用同一预设与写工具；"明确授权并指定位置才写"是提示约定，不是访问控制，实际可写范围由 DSH 的权限、沙箱与审批机制决定。

## 安装与使用

Web 界面：**插件 → 添加插件 → 本地目录**，选择本仓库目录。

或使用 DSH 的 `plugin_manager` 工具，以本目录为 target 执行 `install_bundle`。

安装或更新后**重启或重新加载 DSH**，再**新建会话**，在预设选择器里选 **写作**。已有会话保持创建时的预设版本，不会自动切换。

可选：按上面的示例在当前工作目录放一个 `WRITING.md`。

## 验证方法

在 `writing-preset` 目录运行：

```sh
node --test
```

已对照 DSH 0.3.0-rc.3、rc.4 和 rc.5 的源码，预设依赖的工具白名单、上下文、文件和委派接口在这三版间没有变化。后续 RC 和正式版在声明范围内，尚未逐版验证。

`node --test` 覆盖 `context-policy.js` 的单元行为，不能替代真实会话检查。在目标 DSH 版本上重启或重新加载后新建「写作」会话，核对以下行为：

- 默认工具为 14 个，没有 `workflow`、`interrupt_agent`、`skill` 或 MCP 工具（含 Anysearch）；根会话打开 Team mode 后出现 `team_task_*`，共 18 个，关闭后回落。
- 提示中不出现官方连接器的 `*:cli` 提示和 Timeline 的 `timeline:state`、`timeline:maintenance`、`timeline-priority`；工作目录等必需上下文仍在；团队、子代或深度提醒只在对应条件出现。
- 在当前本地工作目录放置符合条件（非空、UTF-8、不超过 65536 字节的普通文件）的 `WRITING.md` 后，下一步的提示出现其内容；删除或换成超限、非 UTF-8、符号链接后，后续注入不再包含，但已进入会话历史的旧内容不会撤回；放到父目录或子目录、或只写 `AGENTS.md`、`CLAUDE.md`，不会被自动读入。
- 覆盖或编辑未先读过的已有文件被拒绝，先 `read` 再 `edit` 成功；子代可以使用协作工具，`subagent_fork` 只包含父级已结束的轮次。

## 文件

- `cordis.patch.yml` — `writing` 预设声明：persona、工具白名单、文件策略、压缩、委派工具组、上下文策略。
- `context-policy.js` — 作用域内的上下文遮蔽、`timeline-priority` 过滤、`WRITING.md` 读取与按需协作提醒。
- `test/context-policy.test.js` — `context-policy.js` 的 Node 内置测试。
- `package.json` — bundle 清单，包含插件版本和 `engines.dsh` 兼容范围。
- `LICENSE` — MIT。

## License

[MIT](LICENSE)
