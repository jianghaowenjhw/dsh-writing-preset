# 仓库协作约定

- Git 拉取、同步和推送优先使用 SSH。上游地址为 `git@github.com:jianghaowenjhw/dsh-writing-preset.git`。操作前用 `git remote -v` 核对目标，保留已有的 fork 指向。
- GitHub 操作也可以使用已登录的 GitHub CLI（`gh`）。只使用非交互认证：SSH 开启 `BatchMode=yes`，使用 `gh` 时设置 `GH_PROMPT_DISABLED=1`。
- 不使用会触发凭据弹窗的 HTTPS Git 操作，不启动浏览器登录。若 SSH 和已登录的 `gh` 都无法完成操作，停止并告知用户，不修改全局 Git 配置。
