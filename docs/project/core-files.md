# Core Files

This document holds the per-file responsibility table that was previously embedded in the root `AGENTS.md` under `## Core Files`.

## Responsibility Table

| File | Responsibility |
|------|------|
| `src/main.js` | Electron composition root：生命周期、上下文组装与各 runtime / IPC 注册器接线 |
| `src/server.js` + `src/server-route-state.js` + `src/server-route-permission.js` | HTTP 服务、端口发现、`/state` / `/permission` 路由 |
| `src/agent-runtime-main.js` + `src/integration-sync.js` | local monitor / official hook 仲裁、Codex turn fence、按 gate 的集成同步 |
| `src/state.js` | 状态机、多会话合并、优先级、自动回退、睡眠/DND |
| `src/renderer.js` | 动画切换、SVG 预加载、眼球追踪渲染 |
| `src/permission.js` + `src/permission-automation-policy.js` + `src/session-automation-coordinator.js` | 权限气泡、自动化策略、per-session 授权与决策回包；远程 client 由 `main.js` 注入 |
| `src/pet-window-runtime.js` + `src/floating-window-runtime.js` + `src/topmost-runtime.js` | 双窗口 owner、浮层重排、z-order / fullscreen / focusability |
| `src/update-bubble.js` | 更新气泡创建、测高、跟随桌宠定位，避让 HUD / permission stack |
| `src/dashboard.js` + `src/dashboard-renderer.js` | Sessions Dashboard 唯一 owner：会话列表、别名编辑、终端跳转、几何持久化，以及同一页面的临时键盘模式 |
| `src/dashboard-host.js` | Dashboard 普通宿主的平台封装：darwin/win32 用 `BaseWindow + WebContentsView`（无 `ready-to-show`），Linux 保留 `BrowserWindow` |
| `src/dashboard-quick-mode.js` | 完整 Dashboard 的 1–9 键盘模式（**macOS/Windows only**）：quick 宿主、opacity/input parking、轮次栅栏与冻结数字映射；Windows 显式取消与页面失效的来源恢复在 `src/quick-select-origin-focus.js`，quick 宿主的退出清理挂在 `before-quit` |
| `src/session-hud.js` + `src/session-hud-renderer.js` | 桌宠旁轻量会话 HUD、折叠行、点击跳转 |
| `src/session-alias.js` | session alias key 规范化、TTL pruning、Kiro cwd scope |
| `src/theme-loader.js` + `src/theme-runtime.js` | stateless 主题加载/消毒与唯一 active-theme owner；`waitForThemeReloadSettled` 完成信号 |
| `src/official-theme-catalog.js` / `-download.js` / `-installer.js` / `-main.js` | 官方可下载主题：严格 catalog/cache、Electron `net.request` 流式下载、受限流式 ZIP 解压与 marker-before-rename、main owner/IPC/共享 `theme` lock |
| `src/quota-balance.js` | geometry / Orbit / Dashboard 共用的余额 bucket 可展示判定 |
| `src/quota-credential-store.js` | Kimi / DeepSeek 主进程共享的 safeStorage 加解密、凭据身份与私有原子 JSON 写入 |
| `src/deepseek-balance-credential-store.js` | DeepSeek key 的独立路径、kind 和错误码；不读取其他应用凭据 |
| `src/deepseek-balance-client.js` + `src/deepseek-balance-normalizer.js` | 官方余额接口、限时限量响应与预付余额油表规则 |
| `src/deepseek-balance-runtime.js` | 默认关闭的本机五分钟轮询 owner、睡眠/退出取消、凭据绑定与油表持久化 |
| `src/prefs.js` | 偏好 schema、load/save/migrate/validate，设置持久化入口 |
| `src/settings-actions*.js` + `src/settings-effect-router.js` | 设置 validators / commands / pre-commit gates 与 post-commit runtime effects |
| `src/settings-controller.js` | 设置系统唯一写入者 |
| `src/settings-store.js` | 不可变 snapshot store |
| `src/settings-ui-core.js` + `src/settings-renderer.js` + `src/settings-tab-*.js` | Settings shared UI state、侧栏/tab shell 与各页逻辑 |
| `src/menu.js` | 托盘 / 右键菜单，串起设置、Dashboard、mini mode、更新入口 |
| `src/gravity.js` | 重力：松手后的下落、抛掷、撞墙反弹与旋转；可选的 `onThrow` / `onWallExit` / `onThrowEnd` 让好友那边接住扔出屏幕的 Clawd，不传时行为不变 |
| `src/holiday-accessory.js` | 节日帽子与 clawd 主题的有效头饰；`setHeadOverride` 是好友之间借来 / 借出的帽子，只在内存里，盖在衣橱和节日帽子之上 |
| `src/mini.js` | 极简模式入场、滑动、peek、状态映射 |
| `src/tick.js` | 主循环、鼠标轮询、眼球和 idle/sleep 逻辑 |
| `src/drag-position.js` | 拖拽落点规范化与跨显示器钳制 |
| `src/visible-margins.js` | 可视角色边距与 edge pinning 规则 |
| `src/updater.js` | Git 模式 / `electron-updater` 双路径更新逻辑 |
| `src/focus.js` | 终端聚焦 |
| `src/hit-renderer.js` + `src/hit-geometry.js` | 输入窗口命中、拖拽、连击反应 |
| `src/remote-ssh-runtime.js` | Remote SSH tunnel/ingress 状态机、ordinary health probe、serialized readiness 与重连 |
| `src/remote-ssh-stdio-transport.js` + `hooks/remote-ssh-stdio-bridge.js` | `ssh -R` 被拒绝时的 profile TCP bridge、multiplex stream、心跳与协作式关闭；远端 bundle 由 `scripts/build-remote-ssh-stdio-bridge.js` 生成 |
| `src/remote-ssh-transport.js` + `src/remote-ssh-transport-coordinator.js` | effective transport inspection、pre-spawn admission、target ownership、drain barrier 与 quarantine |
| `src/remote-ssh-deploy.js` | Deploy / Repair、身份事务、lease/fencing、wrapper、cleanup 与远端 Codex monitor mutation |
| `src/remote-ssh-identity.js` + `src/remote-ssh-layout.js` + `src/remote-ssh-ingress.js` | 身份/布局真相与 profile 专属、nonce 校验的本地 ingress |
| `src/remote-ssh-node.js` + `src/remote-ssh-shell-detect.js` + `src/remote-ssh-local-config.js` | 远端 Node/ shell 探测与本机 SSH config 入口 |
| `src/remote-ssh-profile.js` | Remote SSH profile schema、校验、默认值和持久化规范化 |
| `src/remote-ssh-ipc.js` | Remote SSH runtime / deploy / monitor orchestration、intent policy、IPC 状态与进度广播 |
| `src/remote-ssh-quote.js` | Remote SSH 终端命令与跨平台 shell quoting helper |
| `src/pet-wearables.js` | 衣橱的衣物目录与几何：眼镜、颈部、背部和新帽子都画在「身体坐标」里，附着点由 head 槽的 `followTarget` 推导，以及每件衣物适配的主题文件 |
| `src/pet-wardrobe.js` | 衣橱纯逻辑：look（每槽一件加身体颜色）、保存的搭配、需要先解锁的衣物 |
| `src/pet-accessory-gaze.js` | 眼镜跟随视线：在每个 SVG 里找到那对眼睛，按两眼中点相对身体的位移平移 `eyes` 槽 |
| `src/settings-tab-wardrobe.js` | Settings → Wardrobe：换装、预览、保存搭配、尚未解锁的衣物；所有选择经 `setPetLook`，一次换装一次 commit |
| `src/settings-doll.js` | 设置页里穿着某套 look 的静止小人，衣橱页和好友页共用 |
| `src/friends-name.js` | Clawd 在网络上的名字清洗（控制字符、不可见标记、最多 24 码点）；纯函数，prefs 用它而不必加载 `src/friends/` |
| `src/friends/friends-service.js` | Clawd Amigos 服务：main 懒加载并开关它（串行化 `sync()`、退出时 `dispose()`），决定谁拨号，发送 profile / 挥手 / 派对，每次线路会话运行一份拜访（`friends-visit`）和一份球赛（`friends-ball`），记录好友间的共同时刻（挥手、派对、拜访、偷帽子、球赛）与升级气泡、每 10 分钟一次的自发拜访抽签，把扔出去的 Clawd 交给那一侧（或「都行」）点数最多的好友，向设置页和菜单提供 `snapshot()` / `action()`（含 `set-side`：好友的屏幕在本机哪一侧，只存本机） |
| `src/friends/friends-discovery.js` | UDP 组播 `239.255.71.77:23395` 寻找附近的 Clawd：公告、回应、95 s 过期，逐个外部接口发送；只接受来自本机非虚拟接口子网、端口在 23390–23394 的公告 |
| `src/friends/friends-interfaces.js` | 哪些 IPv4 接口算本机的网络（排除内部、Docker / 虚拟网桥）：服务列出可输入的地址，搜索据此判断公告来源子网；纯函数 |
| `src/friends/friends-link.js` | 23390–23394 上的 WebSocket 服务与客户端：邀请握手与验证码、每个好友一条加密会话、心跳、重拨与各种上限 |
| `src/friends/friends-channel.js` | 纯加密，无 I/O：X25519 身份、配对码、HKDF 密钥、AES-256-GCM 封帧 |
| `src/friends/friends-protocol.js` | 端口与组播地址常量、线上公告和消息的解析器（只返回已知字段，含 `visit-start.fly`、`visit-home.hat`、`hat-back`、`ball` / `ball-end` 的范围检查）、`sanitizeProfile` |
| `src/friends/friends-store.js` | userData 下的 `lan-friends.json`：本机身份、好友（含友谊点数、计数、当日点数、球赛纪录、所在一侧 `side`）与屏蔽列表；0600 原子写入，读不了或由更新版本写入时只读；写入前保证不超过 32 KB（先丢最旧的屏蔽名字，仍超则不写） |
| `src/friends/friends-bubble.js` | 更新气泡里的好友邀请（接受 / 以后再说）、挥手气泡、友谊升级气泡、球赛比分气泡，以及挥手没送到、拜访被拒、帽子借出 / 借回、发球没人接的一行提示，从不挤掉更新提示 |
| `src/friends/friends-visit.js` | 一次拜访的两端状态机（旅行者 / 主人）：六种 `visit-*` 消息、时限与看门狗、提前结束、工作打断、两边同时请求；主人逐拍上演场景，每个出口关客人窗口并 `setSocial(false)`。被扔过去的拜访（`throwTo` / `wallHit` / `withdrawThrow`、`pickThrowTarget`），偷帽子的借还（`createHatLoans`：借出最多 15 分钟、戴回家 10 分钟）。无 Electron，计时 / 时钟 / 随机注入 |
| `src/friends/friends-skits.js` | 双人场景的数据（每拍主人一段、客人一段，`level` 为所需友谊等级，如 `hatHeist` 为 1 且主人要戴帽子、`hug` 为 2；拍子的 `effect` 是 `take-hat` / `give-back`）、按两边性格、友谊等级和主人的帽子抽签的 `planVisit`、决定互换角色和接球结果的 `resolveSkit`；纯函数 |
| `src/friends/friends-friendship.js` | 友谊规则：每种时刻的点数、每个本地日最多 20 点、四个等级（0 / 10 / 30 / 80），以及自发拜访的概率、时段（7–23 点）与同一好友 45 分钟间隔；纯函数 |
| `src/friends/guest-window.js` | 主人屏幕上的客人窗口：站位（close / beside / near / far / behind；打开时站在好友所在的一侧，没设置或放不下时选空间大的一侧）、走路（身体和主人重叠时藏到主人身后）、播放、换装、戴上偷来的帽子（`wearHat`）、被扔过来时从边缘旋转着飞进来（`fly`，用 `gravity.js` 的 `advanceThrow` 和旋转）、点击反应和「送回家」菜单、离开（`boxIn` + `boxLift`，快速离开 4 s 内）、跟随主人和显示器变化；Linux 上身体上方的小命中窗口 |
| `src/friends/friends-ball.js` | 跨屏玩球：抛物线 `pathTo`、失误率 `missChance`、按高度接球 `catchFor`、外侧边缘 `outerSideFor`（那一侧是外侧时优先好友所在的一侧）、`bodyOnScreen`，以及一场球赛的两端 `createRally`（`ball` / `ball-end`、6 s 无回应、工作等打断无比分、好友发球的防刷：每场后 20 s、10 分钟最多 6 次）；无 Electron |
| `src/friends/ball-window.js` + `src/ball.html` | 球的窗口：pet 宽度的 0.3，透明、不可聚焦、鼠标穿透、不进任务栏，一次一个，球赛结束即销毁；页面只有一张 `<img>`（`assets/svg/clawd-friends-ball.svg`），无脚本、无 preload |
| `src/guest.html` + `src/guest.css` + `src/guest-renderer.js` + `src/preload-guest.js` | 客人页面：`<object>` 播放 SVG，衣物按宠物的顺序分五层，在主人身后时淡出；preload 只收四种消息、发五种，每种都先校验 |
| `src/guest-hit.html` + `src/preload-guest-hit.js` | Linux 上客人身体上方命中窗口的空白页面：只报告点了身体哪一半和右键，不向页面暴露任何东西 |
| `src/dressed-sprite.js` | 穿衣的 Clawd 精灵（客人页面用）：与宠物窗口同样的布局、描述和视线模块，一个 rAF 摆放所有衣物，新动画加载好才替换旧的，镜像与旋转 |
| `src/settings-tab-friends.js` | Settings → Friends：开关、名字、接受拜访、自己去拜访、附近、邀请与验证码、好友列表（含友谊等级和好友的屏幕在哪一侧：左边 / 都行 / 右边）、挥手 / 拜访 / 玩球 / 移除 / 屏蔽 / 解除屏蔽、拜访卡片（叫回来 / 送回家）、按地址连接 |
| `agents/registry.js` | agent 注册表 |
| `agents/codex-log-monitor.js` | Codex JSONL fallback 轮询 |
| `agents/gemini-log-monitor.js` | legacy Gemini session JSON 轮询器；当前 Gemini hook-only 路径不启动 |
| `hooks/dsh-install.js` | DeepSeek Harness immutable managed bridge generation、ownership verify、web 与 desktop 两个 profile 的安装 / 修复 / 卸载编排 |
| `hooks/kiro-desktop-install.js` | Kiro IDE 全局 hooks 注册、两 token basename 所有权与保守卸载 |
| `hooks/kiro-desktop-hook.js` | Kiro IDE 静默状态桥接，stdout 始终零字节 |
| `agents/kiro-desktop-log-monitor.js` | 本机 messages.jsonl 增量读取、基线与重写检测 |
| `src/approval-reminder-session.js` | 仅依赖 registry 的本机确认提醒会话分类 |
| `src/kiro-desktop-interactions.js` | 独立未决确认账本，完整 execution/tool/round 键 |
| `src/kiro-desktop-reminder.js` + `src/kiro-desktop-runtime.js` | 只读卡片生命周期、监视器与账本接线、canonical 会话键 |
| `hooks/kirocrew-install.js` + `hooks/kirocrew-store.js` | KiroCrew state-only gateway hooks、upstream-compatible mutation locks and atomic private store writes |
| `hooks/kirocrew-hook.js` + `hooks/kirocrew-command.js` | KiroCrew state bridge and exact command-shape ownership classifier |
| `hooks/dsh-notices.js` | DeepSeek Harness 常驻提示的存储与规则（按 profile 的 `notices-<profile>.json`） |
| `hooks/clawd-hook.js` + `hooks/copilot-hook.js` | Claude Code / Copilot CLI 状态上报脚本 |
| `hooks/install.js` | Claude hook 注册 / 卸载 |
| `hooks/auto-start.js` | Claude `SessionStart` 自动拉起 Clawd 的 hook |
| `hooks/codex-hook.js` / `hooks/codex-install.js` | Codex official hooks 状态与权限审批、安装 / 卸载 |
| `hooks/cursor-install.js` / `gemini-install.js` / `antigravity-install.js` / `kiro-install.js` / `kimi-install.js` / `qwen-code-install.js` / `codewhale-install.js` / `codebuddy-install.js` / `workbuddy-install.js` / `opencode-install.js` / `pi-install.js` / `openclaw-install.js` / `hermes-install.js` / `qoder-install.js` / `qoderwork-install.js` / `reasonix-install.js` | 各 agent 集成安装逻辑 |
| `hooks/opencode-family-managed-generation.js` | OpenCode 用户可写托管 generation（canonicalizer、bundle/manifest、stage/promote、target owner record、target-scoped lock）；纯 Node 内置依赖，不进入 Remote SSH `HOOK_FILES` |
| `hooks/opencode-family-entry-ownership.js` | OpenCode-family plugin entry 的 string/tuple 解析、跨平台路径等价、所有权分类与重复/options 冲突规划（纯逻辑、可注入 fs） |
| `hooks/opencode-family-install.js` / `hooks/opencode-family-jsonc.js` | 家族注册器：`managedMaterialization:true` 走托管 generation 事务 + 共享 entry planner；`false` 保持 legacy broad-basename register/unregister |
| `src/doctor-detectors/opencode-managed-inspector.js` | managed OpenCode Doctor inspector（ownership/manifest/生成结构、Fix policy、masked supplementary warning）；接受注入 fs |
| `hooks/workbuddy-hook.js` | WorkBuddy state + Notification command hook；无 session_id 时返回合法 stdout 后丢弃事件 |
| `hooks/grok-hook.js` / `hooks/grok-install.js` | Grok Build state + Notification command hook；写入 `<GROK_HOME 或 ~/.grok>/hooks/clawd-on-desk.json`；`env` marker `CLAWD_GROK_HOOK=v1` 所有权；无 session id 时丢弃；不注册 `/permission` |
| `hooks/zcode-hook.js` / `hooks/zcode-install.js` | ZCode 状态 + 阻塞式 PermissionRequest hooks（`hookSpecificOutput` 决定 / `{}` 无决定）、`hooks.events.*` 按事件超时增量注册与 Claude-imported Clawd hook 清理 |
| `hooks/qoder-hook.js` | Qoder state-only 状态上报脚本（Phase 1，stdout 恒为 `{}`） |
| `hooks/minimax-hook.js` / `hooks/minimax-install.js` | MiniMax Code state-only 本地插件：整目录 install/uninstall（`<MINIMAX_DATA_DIR 或 MAVIS_DATA_DIR 或 ~/.minimax>/plugins/clawd-state/`），CLAUDE 格式 hooks + exec-form args，10 事件无 PermissionRequest/Notification，`.clawd-managed.json` 结构化所有权凭据、fail closed |
| `hooks/codex-remote-monitor.js` | 远程 Codex JSONL 轮询并通过 SSH 隧道回传（含 token_count 订阅配额的 metadata_only 上报） |
| `hooks/claude-statusline.js` / `hooks/antigravity-statusline.js` | 各 CLI statusline 适配器：渲染状态行 + 把订阅配额（rate_limits）以 metadata_only POST 上报；Claude 版支持远程部署（`CLAWD_REMOTE=1` 前缀）与 `--chain` 串联模式（原 statusLine 对象保存在 `~/.claude/hooks/clawd-statusline-chain.json`，卸载时恢复） |
| `extensions/vscode/extension.js` | VS Code / Cursor 终端 tab 聚焦辅助扩展 |
