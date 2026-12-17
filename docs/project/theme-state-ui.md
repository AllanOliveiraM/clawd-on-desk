# Theme, State, And UI Notes

This document holds the state machine, theme system, UI runtime, and platform caveats that were previously embedded in the root `AGENTS.md`.

## Linux AppImage Runtime Lifetime

AppImage 的 FUSE wrapper 被提前终止时，Electron 仍可能在退出清理中读取挂载内的代码页，触发 SIGBUS（#1048）。Linux `afterPack` 用 `scripts/prepare-appimage-launcher.js` 在生成的 AppRun 路径导出之前接入 `build/appimage-launcher.sh`：仅 FUSE 启动先复制到本次独占、权限 0700 的 `$TMPDIR/clawd-appimage.XXXXXXXX/app`（未设置 TMPDIR 时用 `/tmp`），再启动 Electron。每次启动都需要一份解包大小的可执行临时空间，tmpfs 上会占用内存；复制失败不会启动半成品。空间不足或临时目录挂载为 `noexec` 时，可把 TMPDIR 指向其他可写、可执行的非 FUSE 目录，或手动解包运行。FUSE 的识别比较 `stat -f -c %t` 的 statfs 编号 `65735546`，不比较类型名（coreutils 9.6 起把 `fuseblk` 改报为 `fuse`）；守卫与 TMPDIR 检查必须用同一种判断。

监督进程使用系统 Bash 和内存中的脚本，保留原始 `APPIMAGE`、参数、HOME、cwd 和 TMPDIR，只把 APPDIR 切到普通文件目录。主进程和同组子进程退出后删除本次目录；尚有子进程时最多等待 5 秒，再保留文件供系统临时目录策略处理。强杀监督进程可能留下该目录。自动 XWayland 重启与并发启动各用自己的目录；手动解包运行不再复制，deb、源码、macOS 和 Windows 的启动路径不变。监督进程关闭继承来的 errexit 和 job control（job control 会让 setsid fork，`$!` 不再指向应用），也不开启 nounset：SHELLOPTS 一旦处于导出状态，nounset 会传给 AppRun 模板，使其在没有默认值的变量处中止。shell 在 job control 关闭时后台启动 AppImage，且启动前没有重置 SIGINT 时，监督进程会继承「忽略 SIGINT」；这时发给启动/监督进程 PID 的 SIGINT 无法转发，请向该 PID 发 SIGTERM。

打包产物检查同时验证 AppRun 的四个安全路径导出、守卫的精确内容及其位置早于路径导出，以及监督脚本的精确内容；Wayland smoke 的 `appimage-wrapper-termination` 场景先终止本次 FUSE wrapper、确认挂载消失且状态服务仍正常，再验证主进程正常退出与临时文件回收。WSL/X11 的通过不能替代 Bazzite/Wayland 原问题的用户复测。

## Dual-Window Model

桌宠使用两个独立的顶层窗口：

- 渲染窗口（`win`）：透明大窗口，永久 `setIgnoreMouseEvents(true)`，只负责显示 SVG 动画和眼球追踪
- 输入窗口（`hitWin`）：小矩形窗口，`transparent: true` + `setShape` 覆盖 hitbox 区域，Linux 与原生 activation controller 可用的 Windows 以 Electron `focusable: false` 创建；Windows controller 不可用时回退为 `focusable: true`。窗口永久 `setIgnoreMouseEvents(false)`，接收所有 pointer 事件

输入事件流：`hitWin renderer → IPC → main → renderWin renderer`

Windows 的 hit window 在原生 activation controller 可用时按前台全屏状态切换 `WS_EX_NOACTIVATE`：非全屏时清除该扩展样式，全屏时重新设置以避免点击和拖拽把前台切到 Clawd。Electron 内部保持 non-focusable；首次显示前安装的 `WM_MOUSEACTIVATE` hook 通过一次性 `Chrome.IgnoreMouseActivate` 属性让 Chromium 对该消息返回 `MA_NOACTIVATE`（不因这条消息激活窗口，也不丢弃鼠标输入），避免 `MA_NOACTIVATEANDEAT` 吞掉点击。该消息的返回值不保证普通桌面点击始终保持 OS 前台归属，相关限制见 Known Limits。输入窗口仍和渲染窗口分离，并永久接收 mouse events。

桌宠本体的置顶由主开关 `petAlwaysOnTop`（默认开；Settings → 桌宠 →「窗口置顶」，#1275）统一治理。Windows / Linux 切换立即生效；macOS 取启动值，运行中修改后设置行显示「尚未生效」与重启按钮，切回启动值则消失。Mac 窗口进入 SkyLight 私有 Space 后无法在运行中退回全部普通 Space，因此关闭状态必须从启动时就不委托到私有 Space：render + hit 保持普通层级和全部 Space 可见性，cross-space 写入使用 `skipTransformProcessType` 避免调出 Dock 图标；#640 IME 重叠避让停用，防止 restore 重新委托。Mac 关闭状态遇到前台原生全屏时，1 秒轮询隐藏桌宠、HUD、额度环和更新气泡，审批气泡照常显示。关闭状态的桌宠隐藏使用渲染窗口透明度 0、输入窗口鼠标穿透，恢复时只还原透明度；实测调用 `hide()` 会让退出全屏后的窗口只留在一个 Space，无法继续跟随全部桌面。Windows 的 `reassertWinTopmost` / topmost guard / 拖拽 nudge / HWND 恢复 / watchdog 在关闭状态幂等降级（先 render 后 hit，`isAlwaysOnTop()` 去重），菜单关闭也不重新置顶。Windows 关闭状态下按下桌宠和菜单关闭时，按渲染、输入顺序将两个窗口一起提到普通层最前，避免输入窗口单独盖在别的窗口上。Linux 无维护循环，pref 变更时直接对两个窗口写 `setAlwaysOnTop`。浮层保留各自的 topmost 行为；显式全屏自动隐藏独立控制浮层可见性。

## State Machine

- 多会话追踪：`sessions` Map 按 `session_id` 独立记录状态，`resolveDisplayState()` 取最高优先级
- 状态优先级：`error(8) > notification(7) > sweeping(6) > attention(5) > carrying/juggling(4) > executing(3.5) > working(3) > thinking(2) > idle(1) > sleeping(0)`
- `executing` 是本机交互式 Claude 主会话的新鲜工具调用提示，使用已有 prompt/tool 关联账本；不是未完成工具计数，也不证明进程已开始运行。普通结果保守回到 `working`，已接受的批次才回到 `thinking`；子代理返回和审批清理不恢复旧的 executing。主题可选提供 `states.executing`，缺少时完整复用 working 的档位、覆盖、稳定抽样与适用的 display hint/眼球跟踪；不注入合成主题绑定。显示时长默认继承主题的 working，Mini 复用 mini-working。Settings 仅在主题自带 executing 素材时显示独立配置卡。
- 最小显示时长：防止快速闪切（`error=5s`、`attention/notification=4s`、`carrying=3s`、`sweeping=2s`、`working/thinking=1s`）
- 一次性状态：`attention/error/sweeping/notification/carrying` 显示后自动回退（`AUTO_RETURN_MS`）
- Codex `PreCompact` 为清扫额外建立按对话的显示持有，普通其他对话活动不会提前切回工作；完成或同对话恢复活动后释放，再按完成提示的最小显示时长回退。丢失完成最多持有 10 分钟，headless 不持有，DND/禁用动画/审批锁保持原有语义。
- 睡眠序列：20s 鼠标静止 → idle-look → 60s → yawning(3s) → dozing → 10min → collapsing(0.8s) → sleeping；鼠标移动触发 waking(1.5s) → 恢复
- 动画暂停（策略在 `src/renderer.js` 的 `shouldPauseAnimationsForState()`）：深睡（`collapsing` / `sleeping`）默认总是暂停（5 秒宽限后等动画边界），脚本 SVG 靠主题的 `rendering.lowPowerStaticImageOverrides` 换成静态图（Cloudling）。「低功耗 idle」只管 `idle` / `mini-idle` / `dozing`。#1449 的「插电时，深睡也播放动画」（`deepSleepAnimationOnAc`，默认关）在开关打开、渲染进程 `navigator.getBattery()` 报 `charging=true` 且桌宠可见时放行深睡；还没读到、读取失败或超时都按暂停处理。读取明确失败后，关掉再打开开关会重读；超时不算失败，迟到的结果照常生效。Chromium 对没有电池、底层查询失败也报 `charging=true`，所以这些都算插电。电源状态只在渲染进程里，不进 prefs；唤醒和重新显示时补读一次缓存值，不阻塞，真正纠正靠后续 `chargingchange`。策略翻转导致素材要变（静态图 ↔ 动态 SVG）时，渲染进程发 `low-power-visual-refresh`，main 核对仍是同一状态、同一文件且没有反应在播放后，才重发当前状态；反应结束时重发的状态会自己选对素材。`mini-sleep` 不在深睡集合里；Calico 的睡眠是 APNG，本来就停不下来
- 逻辑 `idle` 与静置视觉分离：Settings 可为当前主题选择一个常驻 idle 变体，但不改变状态优先级；thinking / working / permission / completion / sleep / reaction / roam 仍会覆盖它，结束后再回到所选视觉
- 空闲小动作和自由漫步二选一：设置页用 `setIdleBehavior` 一次提交两个键，两个字段的校验器拒绝同时为 true，prefs 读写文件时再归一化。默认关闭的空闲小动作只借用主题的其他状态画面，逻辑状态始终为 `idle`；显示结算后才开始计算时长，结束时只有仍拥有该视觉 generation 才归还静置画面。每次真正进入 idle 重新等待首次延迟，自动漫步返回 idle 不重置。
- 逻辑状态与真正显示的视觉也彼此分离：所有 state、reaction、随机 idle、低功耗替换和回退都先生成带 `visualGeneration` 的显示请求；renderer 结算后，main 才提交 `{ displayState, file, hitBox, source, visualGeneration }`。原生 hit window、配饰投影与 Presence 只读这份 committed visual，输入窗口仍即时读取逻辑状态做反应门控
- DND 模式：跳过 dozing，直接 yawning → collapsing → sleeping；同时屏蔽 hook 事件
- 隐藏桌宠（petHidden，入口：托盘 / 右键菜单 / 快捷键）：语义是「看不见宠物」而非免打扰——隐藏时收起宠物、Session HUD、update bubble 和当时 pending 的权限气泡（恢复显示时回来），但隐藏期间新到的权限请求仍照常弹气泡，这是有意设计、不要当 bug 修；要连权限气泡都静默是 DND 的职责（它有回终端确认的 fallback）。Allow/Deny 全局快捷键跟随「可见气泡」：隐藏期间只要有可见气泡就保持注册，但只作用于可见的请求，收起的旧气泡不会被盲操作（#601）。petHidden 不持久化，重启恢复显示
- 会议模式（#1382，入口：托盘 / 右键菜单 → 30/60/120 分钟）= 手动 petHidden + DND 的定时组合，由 `src/meeting-mode.js` 驱动，不新增可见性层。进入时快照两者，只打开当时没开的；结束（到时 / 「结束会议模式」/ 用户显示桌宠 / 唤醒）只撤销自己打开的部分，所以进入前就隐藏或已在 DND 的状态会保留。用户显示桌宠（含 Dock 点击、再次启动、移到主显示器）或唤醒先结束会议模式，再执行原动作（toggle 快捷键在会议中只表示「显示」）；会议中退出迷你模式保留 DND，到点恢复不清全屏自动隐藏。`powerMonitor` resume / unlock-screen 重查到期时间；不持久化，和 petHidden / DND 一样重启即恢复。托盘提示和菜单项显示结束时间，不在菜单栏挂文字（共享屏幕时同样可见）。不用 content protection：macOS 15 起 ScreenCaptureKit 忽略 `NSWindow.sharingType`
- Windows / macOS 显式开启的全屏自动隐藏（#935/#1275）会同时收起桌宠与浮层，并压住全屏期间新到的本地权限请求；退出全屏只恢复仍 pending 且未被其他隐藏条件排除的请求。它不同于手动 petHidden 的新请求例外。隐藏本身不产生决定，远程审批通道与用户配置的 auto-close 仍按原合同运行。
- 桌宠隐藏期间（手动隐藏、macOS 应用隐藏、全屏自动隐藏，包括 macOS 用透明度隐藏的分支）自由漫步暂停：走到一半在下一帧取消，桌宠停在最后写入的位置，恢复显示后重新等待完整 8 秒。闲置和睡眠计时不受影响。
- 保留「空闲小动作播放期间自由漫步暂停」的兜底门禁；正常设置下两者互斥。
- 桌宠隐藏期间页面整页 `visibility: hidden`（`html.pet-hidden`，规则在 `src/styles.css`），不再绘制。页面仍算可见，定时器、素材加载、视觉结算、提示音照常；配饰跟随循环停止、配饰 SVG 文档暂停，恢复显示时按当前姿势重算布局，再按低功耗状态恢复循环和文档。脚本 SVG 的 JS 循环不停，这部分开销还在。主进程在有效隐藏跨边沿时发 `pet-hidden-change`，页面加载后补发当前值（`syncRendererStateAfterLoad`）。
- `rendering.discreteSampling` 里的 OBJECT 文件提交时，显示缩放不是 100% 就在 SVG 文档根写 `zoom = 1 / devicePixelRatio` 并重建布局树（根需有 `viewBox`；Chromium 只让有效缩放为 1 的 SVG 变换动画上合成线程）；配饰跟随把 `getCTM()` 乘回文档 zoom，换算成页面像素。显示缩放变化后抖动 400 ms 重载当前文档，动画重来一次；其他 OBJECT 文档（Codex 精灵图、Cloudling）和 `<img>` 通道不处理。
- 配饰跟随在 `rendering.discreteSampling` 的格点上读取位置；文档里有不可采样的动画、光标过渡中或使用分层跟随时退回每帧读取。SMIL 配饰文档的时间线保持暂停，由定时器一秒推进 12 次。
- macOS 全屏检测只认活动原生 Space（type 4，分屏也算），不识别播放器自行铺满窗口；多屏按活动 Space 判断。默认置顶且自动隐藏关闭时不加载或调用探针。手动「显示桌宠」覆盖当前全屏隐藏，下一次全屏 Space 恢复隐藏。
- working 子动画：Clawd 主题为 1 个会话 → typing，2 个 → headphones groove，3+ → building；Calico / Cloudling 仍为 typing / juggling / building；官方可下载主题 Hash Sage（可选安装）为执笔制符 / 御剑哈希符文 / 纸灵忙碌协作，Whale-chan（鲸鱼娘，可选安装）为今天也在努力呀 / 魔法添饭 / 雨天踩水
- juggling 子动画：1 个 subagent → juggling，2+ → conducting（Hash Sage：1 → 御剑哈希符文，2+ → 纸灵忙碌协作；Whale-chan：1+ → 魔法添饭）

## Theme System

Clawd 是主题化桌宠：动画资源、计时、hitbox、眼球追踪参数都来自主题配置。

- 内置主题目录：`themes/clawd/`、`themes/calico/`、`themes/cloudling/`；`themes/template/` 是脚手架模板
- 官方可下载主题：Clawd 主仓库**不**打包 Hash Sage、Whale-chan 等官方主题的素材；设置页从固定远端 catalog（`https://raw.githubusercontent.com/rullerzhou-afk/clawd-themes/main/catalog-v1.json`）读取主题信息、受限到 `<theme-id>-art.pages.dev/progress/` 的动画展示页，以及一个不超过 1 MiB 的版本化预览图。卡片显示“查看动画”与安装操作，不显示许可摘要或许可链接；完整许可仍保留在 catalog、仓库与主题包中。预览图与主题包都由 Electron main 下载到本地并校验固定 bytes/SHA-256 后才以 `file:` URL 交给 renderer；renderer 不直接加载远程图片。完整主题安装到 `<userData>/themes/<id>/`，并以 **external theme**（`isBuiltin=false`）加载，`trustedRuntime` 不生效。主题包下载/解压只在用户显式点击后发生，首版不做一键更新、backup/rollback 或断点续传。下载用 Electron main `net.request`（继承系统代理/证书，但**不能**像 Codex Pet 那样 pin DNS 结果），因此以「初始 URL 精确 repo/path + 每跳精确 CDN host allowlist + HTTPS/TLS + 无凭据 + 固定 bytes/SHA-256 + manual redirect/no-store/no-referrer」收窄请求面；catalog 无权扩展 host allowlist，未支持 host 返回稳定 `DOWNLOAD_HOST_UNSUPPORTED`。主仓库另附带一份目录快照 `src/official-theme-catalog-snapshot.json`（打包进安装包）。回落规则：网络拉取失败时，列表先用上一次成功加载的目录（内存 LKG 或磁盘缓存），都没有才用快照；第一次拉取有结果之前（`uninitialized`）不用快照；快照**不作安装依据**，安装只认经校验的网络/磁盘目录，保证卡片显示的版本和实际安装的版本同源。快照**不含任何主题素材或预览图**，要过 `parseCatalogText` 校验，参与版本不能回退的比较，只读不写盘，界面仍按 `offline` 显示并提供重试
- 下载主题的来源标识：catalog 可选 `category: "official" | "community"`，省略按 official 兼容；社区条目必须有 `author`。设置页按分类分组、作者使用纯文本渲染。`officialTheme` / `managedOfficialTheme` 仍表示同一受管分发通道，不表示作品是官方创作；社区主题复用全部下载、外部主题权限和卸载 gate。安装 marker 保留 category / author，网络目录缺失或条目下架时使用该记录；历史无分类 marker 保持 official 默认。
- 官方主题的 manager 专属目录：下载 `.part` 位于 `<userData>/theme-downloads/official/`，解压 staging 位于 `<userData>/theme-staging/official/`，均不在 `themes/` 下；manager 写入的 `.clawd-official-theme.json` marker 在 staging 内、最终同卷 `rename` 之前写入并复验。启动清理只遍历这两个专属目录的直接子级、只处理严格合法且超过 24 小时的孤儿
- 主题目录的点号直接子目录（staging/backup/lock 等）永远不是主题：`theme-loader._scanThemesDir`、`theme-metadata.scanMetadata` 与 `_readThemeJson` 的按 id 直接读取用同一个「非点号直接子目录」判定，因此点目录既不会被扫描、也不会被选择或直接读取
- 主题 mutation 的统一 domain lock：`setThemeSelection`、通用 `removeTheme`、内部 `officialTheme.commitInstall` / `officialTheme.uninstall` 共用 `lockKey = "theme"`；destructive fs 操作前在锁内复检 active/target/lstat/marker。`activateTheme` 在 fade sequencer 完成前就返回，因此卸载 active 主题必须等待 `waitForThemeReloadSettled()`；sequencer 在 runtime 切换后同步抛错时走无淡入淡出 fallback 并返回成功
- 用户主题目录：`<userData>/themes/<id>/theme.json`
- `mirroredFiles`（顶层，`{ 原文件: 镜像显示用变体 }`）：只要运行时要把某个文件镜像画出（判定复用 `pet-accessory-mirror.js`：Mini 左边缘、向左漫游、走向左边缘的 crabwalk，也覆盖 `roamFlipAssets` / `miniMode.flipAssets` 反向绘制的主题），main 在 `requestDisplayedVisual` 生成显示请求时就换成变体，renderer、结算 ACK 与 committed visual 看到同一个文件；hitbox 仍按原文件解析（变体只改字纹）。漫游中途掉头不产生新 state，所以 `setRoamHeading` 在朝向真的变化、且当前 roam 文件有变体时，会重发一次 roam 显示请求
- `theme.json` 必需状态：`idle`、`working`、`thinking`
- `states.idle[0]` 是主题默认的 follow-idle；Settings 的“默认待机动画”选项依次来自 `states.idle`、`idleAnimations` 和可选的 `idleVisualOptions`（去重），并按主题分别持久化到 `prefs.idleVisual`。`idleVisualOptions` 只供用户选择，不进入随机待机池
- 若启用 `eyeTracking.enabled`，`eyeTracking.states` 所列状态中的全部文件都必须是 SVG（`idleAnimations` 池不受此 schema 约束）；实际挂载眼追的文件还必须提供配置对应的追踪目标。逻辑 `idle` 只有 `states.idle[0]` 这个 follow-idle 会挂载眼追（模板的 legacy 目标是 `#eyes-js`），用户选择的非默认静置视觉不启用眼球跟随或 spin-to-dizzy
- 若 `sleepSequence.mode` 为 `full`（默认），需提供 `yawning / dozing / collapsing / waking`；`direct` 可直接进入 `sleeping`
- 若 `miniMode.supported` 为 true，需提供 8 个基础 mini 状态；`mini-working`、`mini-peek-hold`、`mini-sleep-peek` 是可选增强，缺失时优雅降级
- 能力缺失时走 `VISUAL_FALLBACK_STATES` 回退链
- `thinking` / `working` / `juggling` 的视觉在每个 hook 事件都会经 `getSvgOverride` 重新解析。`states.thinking`、无 `workingTiers` 时的 `states.working`、无 `jugglingTiers` 时的 `states.juggling`，以及 tier 的 `files` 列出多个文件时随机抽一个；抽中结果由 `state-visual-resolver.js` 的 `createStableVisualPicker` 按状态保持：同一状态、同一候选列表下重复解析返回同一文件（否则每次工具调用都会换动画）。`applyState` 提交新状态时丢弃其他状态的抽签，候选列表变化（tier 随会话数 / 子代理数切换）或 `refreshTheme` 时重抽。tier 的 `files` 优先于 `file`；两者并存时 `file` 只供旧版本读取，并继续作为 Animation Override 的 tier 键。`displayHintMap` 命中时仍然优先
- 默认配置集中在 `theme-loader.js` 顶部的 `DEFAULT_*` 常量；loader 保持 stateless，`src/theme-runtime.js` 是唯一 active-theme owner，主题 reload/sync/cache 不得另设模块级真相
- 明暗外观（外部主题）：`theme.json` 的 `appearance.dark.assetsDir` 指向主题目录内一个真实、非符号链接的同级目录；该目录必须按相对路径完整镜像 `assets/` 的普通文件，深色 SVG 引用的位图也必须位于深色目录。检查函数 `src/theme-appearance.js` 只做这些包体检查，不读位图依赖，也不打日志；loader 命中后才把 `_capabilities.darkAppearance` 置 true，检查失败且主题声明了 `appearance` 时每次加载打一条 `dark appearance unavailable` 警告并继续按浅色加载（strict 也不抛）；缺位图时缓存层另有一条原有的缺位图警告。深色缓存构建发现 `missing raster dependencies` 时（无论 strict 与否）按浅色重新完整加载一遍并把 `_capabilities.darkAppearance` 置 false，因此 idle visual 过滤等派生字段与直接按浅色加载一致
- 外观选择偏好是 `prefs.themeAppearance = { [themeId]: "light" | "dark" }`，缺少某个主题的键表示跟随系统（`nativeTheme.shouldUseDarkColors`）。runtime 解析成归一化请求值 `_appearanceRequest`：主题没有深色能力时一律为 `"light"`，所以系统翻转不会让无深色主题重载。`loadInitialTheme` / `activateTheme` / `refreshActiveThemeHitboxOverrides` 都带外观加载；`syncActiveThemeAppearance()` 在偏好提交（effect-router）和 `nativeTheme` updated 事件（窗口创建后注册、首次 did-finish-load 兜底一次）时调用，窗口未就绪、请求未变、reload 进行中都不重载，进行中的翻转只记一个 pending 标记，在 `finishThemeReload` 末尾补一次；整个方法是 try/catch，不向 nativeTheme 回调抛错
- loader 设置 `_assetsSourceDir`（实际源目录）与 `_appearance`（实际 `"light"` / `"dark"`）在 idle visual 过滤之前；`theme-context.js` 的非 SVG 路径和 `getRendererSourceAssetsPath`、动画覆盖预览目录都跟随它。浅色缓存路径保持 `theme-cache/<id>/assets` + `.cache-meta.json`，深色用 `theme-cache/<id>/<assetsDir>` + `.cache-meta-<assetsDir>.json`；官方安装/卸载和普通 `removeThemeDir` 都清整个 `theme-cache/<id>`。动画覆盖选择器仍以浅色 `assets/` 的文件名为准，海报缓存键包含实际资源绝对路径，主题 id 或实际外观变化都 bump 海报 generation
- 启动主题加载的读取重试（#1295）：更新后首次启动的真实触发原因未证实，文件尚未写完或被占用只是候选。默认读一次，只有 `main.js` 启动调用传 5 次（100/250/500/1000ms 退避）；每个主题最多多等约 1.85 秒，请求主题与回退的 `clawd` 都读不到时约 3.7 秒。读不到、校验失败两条回退都转发预算，不转发 variant/overrides。最后一次尝试中，真实读取/解析错误优先于另一目录的文件不存在；确实不存在时保持 `Theme "x" not found`，有真实错误则附诊断；只要捕获到读取或解析错误，致命的 `Default theme 'clawd' not found` 就带诊断，包括文件不存在。打包版 asar 路径上的 `existsSync` 只看 asar 头，已有 entry 对应的物理文件缺失或被锁时仍可能为 true，因此直接读并检查错误码（ENOENT/ENOTDIR 静默）
- 变体是白名单 deep-merge；数组和特定字段会整体替换
- Animation override 是用户 per-slot 覆盖，和作者定义的 variants 正交
- 配饰是两个独立的主题级槽：`petAccessory` 对应 head，`petMouthAccessory` 对应 mouth。renderer 中两者都是 pet media 的外部兄弟层，固定顺序为 `pet media → head → mouth`，因此 pet tint 不会染到配饰，mouth 也能稳定画在手或 head 配饰之上
- head / mouth 选择以一个 `{ themeId, payloads, accessoryGeneration }` 快照原子投递；main 仅在发送成功后提交为权威值（send-gated commit），没有独立的 renderer 接收 ACK。同内容重投递可复用 generation；内容变化才推进 generation，旧消息不得覆盖新选择。这与 displayed-visual 的终结 ACK 是不同合同
- 独立的 `holidayAccessoryEnabled` 开关只在万圣节、圣诞节和跨年的短日期窗口临时覆盖 head 槽；mouth 槽保持用户选择。日期窗口结束后恢复常驻 head 选择，不回写任一配饰偏好
- `idleEasterEggs` 是条件式 idle 彩蛋池：每项声明文件、时长、概率、冷却时间和 head / mouth 的精确配饰组合。只有普通 idle、窗口可见、非 mini / roam / drag / 菜单 / 低功耗且两个槽仍匹配时才参与抽签；只有 renderer 确认该逻辑视觉最终 committed 后才从实际显示时刻开始计时长和冷却
- 用户主题 SVG 会经过白名单消毒，阻断脚本、事件属性、外部资源、`javascript:` 和路径穿越；内置 SVG 不走运行时 sanitizer，必须由仓库测试做静态安全审计
- `rendering.objectChannelFiles` 对 Clawd 内置主题固定覆盖 23 个需要 `contentDocument` 控制、且经逐素材 Electron 验证的 SVG；这 23 个文件也必须全部出现在 `discreteSampling` 中并按 24 步采样。普通 CSS / SMIL 动画仍优先使用 `<img>`。这些文件同时进入 required-assets 集合并使主题采用较高功耗档。外部主题仍先走 SVG sanitizer（含动态 SMIL 属性值），该字段不授予脚本能力
- `trustedRuntime.scriptedSvgFiles` 只对 loader 判定为内置的主题生效；外部主题声明该字段会被忽略
- 支持 SVG / GIF / APNG / WebP / PNG / JPG；动画周期由 `src/animation-cycle.js` 探测
- 更新视觉遵循主题绑定：`checking` 可选走 `theme.updateVisuals.checking`，未声明时回退到当前主题的 `thinking`；发现新版本时会进入 `available -> notification`；`downloading / success / error` 继续分别走 `carrying / attention / error`

主题创建流程见 `docs/guides/guide-theme-creation.md`。

### Displayed visual settlement

main 中的 displayed-visual projection 是文件、hitbox 和视觉来源的唯一权威。renderer 对每个仍有效的 request 恰好返回一个终结结果：正常加载为 `swapped`，当前文件已经显示为 `already-displayed`，实际显示了可投影的替代文件为 `fallback`，无法验证则为 `failed`；被后续请求取代的 generation 由 main 标为 `superseded`，renderer 不伪造 ACK。

- renderer 的 object → img → accessory-settle 回退链必须先自行走完；main 的 9750ms settlement deadline 只是无 ACK 兜底
- 显式 `restartAnimation: true` 请求绕过 renderer 的同文件复用，重播动画并走正常结算；超时重投递保留该标记。Codex 压缩完成用它重播与 `PreCompact` 相同的清扫文件，同时从完成事件重新计入最小显示时间；普通请求继续复用同文件。
- 同一 logical visual 最多自动 re-request 一次；连续两个 request 都没有 ACK 时，同一 displayed-visual projection 实例最多尝试 reload 一次，失败也消耗预算。当前 main 只创建一个实例，因此该预算覆盖当前主进程寿命，不随 renderer reload 重置；独立 crash recovery 有自己的限制。visual timeout 本身不得循环 reload
- 只有 `verified: true` 且实际 basename 合法的结果可提交；不可投影的 fallback 以 failed 终结，保留上一份 committed visual
- reaction 也走 generation 合同，但不广播到 Presence；hit renderer 继续即时消费 logical state，不等待视觉 ACK
- committed visual 到达后触发原生 hit-window 同步。拖拽锁、窗口未 live 或 Linux sliver 导致的 deferred sync，由 drag release、窗口恢复和现有 transition-end sweep 补做

## Settings Panel

### Tabs and segmented choices

Settings navigation uses `helpers.buildTabs({ id, ariaLabel | labelledBy, orientation,
options, value, onChange })`. Options have `value`, `label`, and optional `disabled`;
`renderLabel(button, option)` adds trusted icons or badges. The result exposes
`element` (tablist), `panels` (a Map of stable panel shells), `getValue`, `setValue`,
`setDisabled`, `focus`, and idempotent `dispose`. `setValue` never invokes `onChange`.
Pages mount only their active panel's content and retain ownership of rendering,
exit cleanup, drafts, persistence and scrolling. An existing `panels` Map may be
passed when rebuilding only the sidebar, preserving the mounted page.

设置页按「它是什么东西」分 tab：通用（语言、文字大小、启动与系统）、桌宠（大小、走动、贴边、置顶、反应）、通知（声音、托盘闪烁、气泡）、会话（会话 HUD、额度环与提醒、超时清理、会话面板）、权限与审批（本机处理 / IM 渠道 / 局域网审批三个子页，远程渠道的身体由 `settings-tab-telegram-approval.js` 提供；每张渠道卡分三层：卡头一句状态 + 启用开关，没配好只有「开始配置」块，配好后是「连接 / 通知 / 高级」分组加卡底「发送测试」）。每个 tab 的 `patchInPlace` 只认自己渲染的键，别的 tab 的键一律返回 false 交给核心整页重画。新增开关放到它所属对象的 tab 里（例如新的气泡选项进「通知」，新的 HUD 子开关进「会话」），不要塞回「通用」。侧栏分组用 `SIDEBAR_TABS` 项的 `groupStart: true` 标记，渲染时加 `sidebar-item-group-start` 类画分隔线。

Tabs use manual activation: arrows/Home/End move focus; Enter/Space/click activate.
Horizontal tabs leave Up/Down available for scrolling; the vertical sidebar uses
Up/Down. Disabled options are skipped. Focus and selection are separate; leaving
the tablist resets its Tab entry to the selected available option. Each tab has a
stable `aria-controls`/`aria-labelledby` panel relationship. Sidebar ownership is
separate from content disposal; Animation Overrides owns its persistent subtab
controller across local body refreshes and disposes it on full render/exit.

Animation/Sound, Permissions and Recap share `helpers.createSubpageHost({
disposeBody })`. Its `render(panel, renderBody, { scrollTop })` replaces only the
active body, cleans up outgoing body controls, restores lost keyed focus, and
preserves the current scroll position unless the page supplies another one.
Pages dispose the host and their navigation controller on full render/exit;
global content teardown still owns final mounted-control disposal. Navigation
must remain outside body disposal. `dispose()` invalidates queued scroll work.
Tabs offer `onBeforeChange(next, previous)` for capturing outgoing scroll before
the previous panel is hidden; Animation/Sound uses it for per-subpage positions.
Permissions keeps the Feishu credential/lookup cleanup when leaving the IM channels sub-page or the tab.

Recap periods remain radios. A period change captures the requested period and
fences stale responses, retains the previous chart as inert/busy until new data
arrives, then commits only the data body. A loading badge appears after 150 ms
for slow queries; fast queries do not flash a placeholder. Query errors replace
only the data body with retry UI. Background refreshes likewise leave page chrome
and recording controls mounted; leaving the page invalidates outstanding queries
and cancels loading/peek timers. No period preference or response cache is added.
Recap grids initialize keyboard navigation at the current date/hour (falling back
to the latest activity), and show a single cell focus ring only for keyboard
focus. All non-placeholder cells share the same popover for pointer and keyboard
inspection, including empty/unknown/future coverage states; native title tooltips
are omitted. Blur, Escape and body disposal dismiss the popover.

Enumerated values use the existing `buildSegmentedRadio`: Codex "Who handles approvals" (permission mode),
Feishu platform and ID type, Recap period, and the Permissions/approval choices. Add a
stable `id` for focus restoration and an accessible name (`ariaLabel` or
`labelledBy`). Arrows select immediately. `onChange` may return synchronously or
asynchronously; false/rejection rolls back unless a newer `setValue` snapshot has
arrived. `setPending` and `setDisabled` are independent. Pending radios retain
focus with `aria-disabled` and suppress activation; business-disabled options use
native disabled. Disposal invalidates asynchronous completions. Pages retain
cross-render command gates (including Codex "Who handles approvals"); the primitive does
not persist settings. `onValueSync(value, element)` can update the Codex pill's CSS
position alongside checked state, including rollback and snapshot updates.

`requestRender` captures stable focus keys before replacing sidebar or content and
restores only lost focus after modal rendering. Removed/disabled choices fall back
to the group's selected available option, then its first enabled option. It must
not steal focus from an input or dialog opened by the interaction.

The choice inventory test rejects handwritten tabs and segmented controls in
Settings business modules. Theme Card's existing radio role, Asset Picker's
listbox selection, and Recap row highlighting are deliberate specialized
exceptions; they are not part of the segmented contract. Native QA should cover
keyboard/Accessibility Tree, light/dark, zoom, language, reduced motion, failed
saves and rerendered focus separately from browser-environment unit tests.

Settings 是独立 `BrowserWindow`，采用 5 层结构：

| 层 | 文件 | 职责 |
|---|---|---|
| Schema / 持久化 | `src/prefs.js` | `SCHEMA` 定义；`load/save/migrate/validate`；JSON 损坏自动 `.bak` + fallback；文件本身不可读时进入不覆盖原文件的 read-failure safe mode |
| 内存 store | `src/settings-store.js` | `createStore()` 返回 `{ getSnapshot, subscribe, _commit }`；`_commit` closure-private |
| 控制器 / actions | `src/settings-controller.js` + `src/settings-actions*.js` | controller 是唯一写入者；actions 提供校验、command 与失败可阻止提交的 pre-commit gates |
| 提交后 effects | `src/settings-effect-router.js` | 订阅 committed changes，更新 tray/dock/window/HUD/renderer 等 runtime 状态与广播；失败不得回滚已提交 prefs |
| UI | `src/settings-ui-core.js` + `src/settings-renderer.js` + `src/settings-tab-*.js` + `src/settings.html` + `src/preload-settings.js` | core 持 shared state，renderer 是侧栏/tab shell，各 tab 只通过 preload/IPC 调 controller；新增 tab 还要登记 script 与 icon |

关键取舍：

- `applyUpdate` 和 `applyBulk` 对同步/异步 pre-commit gate 同构
- `hydrate()` 是唯一跳过 pre-commit gate 的入口；post-commit effects 由 router 订阅 store changes
- 设置写入路径只有 `controller → store → subscribers`
- `shortcuts` 使用 Electron accelerator token；prefs v15 → v16 会先把旧配置中的字面 `Control` 迁移为 `CommandOrControl`，再允许新录制的 macOS 原生 `⌃ Control` 保持为独立 token。Windows/Linux 会在危险组合检查、加载去重、设置冲突和显示时把两者视为同一个实体 Control 键，macOS 则始终保持 ⌘ / ⌃ 独立
- `prefs.load()` 返回 `locked && recovered` 表示文件字节从未成功读取：controller 会在 validator / command / 外部 effect 之前拒绝用户 mutation，agent runtime 的启动同步、monitor、state/permission ingress 与 session recovery 全部 fail closed；修复文件访问并重启后才恢复。可读的 future-version `locked && !recovered` 继续保持既有的当前进程内存可改、磁盘不覆盖语义
- `idleVisual` 是 per-theme 文件映射；缺失键表示使用主题默认，主题升级删除已选文件或删除主题时会安静回退，不改变逻辑状态
- About tab 使用 inline SVG，而不是 `<object>`，因为 `settings.html` CSP 是 `default-src 'none'`

### Bubble display and placement

气泡“是否显示”和“显示在哪里”是两条独立设置轴：

- `hideBubbles`、`permissionBubblesEnabled` 与各类别 auto-close policy 只控制本地气泡显示；不得重置定位偏好或产生权限决定。
- `bubbleFollowPet` 只选择跟随桌宠或固定在主屏，不影响 permission、notification、update 的显示 gate。
- 跟随模式读取 `bubbleFollowPreference=auto|left|right`。`auto` 保持下方优先；左右值是安全偏好，空间不足时按候选顺序回退，绝不强制放到工作区外。
- 固定模式读取 `bubbleFixedCorner=top-left|top-right|bottom-left|bottom-right`，锚定 primary display 的 `workArea`。主屏查询不可用时回退桌宠所在显示器，再失败才使用 synthetic work area。
- permission stack 先定位并避让可见 Session HUD；update bubble 随后读取真实可见 permission/HUD 外窗矩形再定位；Orbit 最后读取更新后的几何。
- 跟随模式使用桌宠所在显示器的 text scale；固定模式使用主屏 text scale。窗口 bounds、CSS px → DIP 与 renderer zoom 必须基于同一个目标显示器。
- 权限气泡默认是约 340 CSS px 的三行摘要卡；普通工具在摘要态保留原有 Allow/Deny、Always/suggestion 和会话授权快捷操作，长正文经「查看详情」进入约 500 CSS px 的详情卡。Plan 摘要同时保留「查看计划」和快速批准，反馈/回终端等次级操作在展开后出现；Ask 摘要只可「回答」。详情正文滚动，标题和全部决定区固定，不提供自由拖拽改尺寸。
- 桌面同时最多一个权限详情卡，切换时其他气泡恢复摘要，但各自 BrowserWindow/DOM 不销毁，因此 Ask 选择、Other 文本、Plan 修改草稿、步骤和滚动位置保留；IME composition 未结束时拒绝切换详情。petHidden 只隐藏窗口，不清空详情 owner 或草稿。
- 多气泡在当前工作区安全容纳时始终保持原来的逐窗栈与最老请求在上；一旦真实窗口几何无法完整落在工作区并避开 HUD，就按 agent + session 保留每个会话的代表卡，把其余请求收入一个固定高度的「还有 N 个待处理」入口。代表卡仍不够放时只继续减少非保护代表，已展开、正在输入/IME composition 或用户刚选中的请求不得被折叠。
- 队列入口展开为单独的导航抽屉：抽屉打开时它是唯一可见的 permission surface，只列工具、摘要和「查看/回答/查看计划」，不承载 Allow/Deny。选择一项会恢复该请求原来的 BrowserWindow/DOM；IME composition 未结束时禁止打开抽屉或切换。主进程必须等待抽屉 renderer 对当前 revision 的 ACK 后才隐藏请求窗口；加载、崩溃或 ACK 超时均回退到原逐窗栈，不能产生权限决定。
- petHidden 以隐藏动作当时的请求序号为切点：旧请求（包括队列）保持收起，隐藏期间的新请求仍可用同一套 overflow/queue 规则出现；恢复桌宠后再合并全部 pending。任意 permission surface 可见时自由漫游暂停，surface 消失后重新等待完整 8 秒，不能沿用拖拽已消耗的 4 秒阶段。macOS IME 编辑中的可见气泡冻结位置，blur 后只执行一次现有 floating-bubble 重排序列。

## Mini Mode

角色藏在屏幕右边缘，窗口一半推到屏幕外，由屏幕边缘自然遮挡。

进入方式：

- 拖拽到右边缘（`SNAP_TOLERANCE=30px`）→ 快速滑入 + `mini-enter`
- 右键菜单 “Mini Mode” → 螃蟹步走到边缘 → 抛物线跳入 → 探头入场

核心机制：

- `miniMode` 拦截常规状态，把 notification / attention 映射为 mini 对应状态
- `miniTransitioning` 在入场期间屏蔽 hook 事件和 peek
- `checkMiniModeSnap()` 检查所有显示器右边缘
- `miniIdleNow` 独立于 `idleNow`，只走眼球追踪，不走睡眠序列
- `animateWindowX()` + `animateWindowParabola()` 负责滑动与抛物线动画
- 醒着悬停立即切 `mini-peek`；其 autoReturn 到时若鼠标仍在，有 `mini-peek-hold` 则循环保持，否则回 `mini-idle`，两者均以 `miniPeeked` 防止重复探身。睡着悬停有 `mini-sleep-peek` 才切图；没有时只滑窗口。离开分别回 `mini-idle` / `mini-sleep`，关闭 DND 会让睡眠探身滑回并回 `mini-idle`
- `miniMode.peek` 可选设置 `offsetRatio`（按当前窗口宽取整，默认固定 25px）、`delayMs`（默认 0）和 `durationMs`（默认 200，滑出滑回共用）；`miniMode.sleepPeek` 逐字段继承 `peek`，再回默认。缓动仍为 `t·(2−t)`。延迟期间离开、退出 mini、主题刷新、拖拽、菜单、mini 过渡或显示器变化会取消待执行滑动；滑动仍通过 mini 的窗口保护与 `finalizeMiniProtectionExit` 收尾。点击横向加宽读取实际滑动距离
- `savePrefs()` 会持久化 `miniMode/preMiniX/preMiniY`

Mini 状态映射：

| 状态 | SVG | 用途 |
|------|-----|------|
| `mini-idle` | `clawd-mini-idle.svg` | 待机：呼吸、眨眼、手臂晃动、眼球追踪 |
| `mini-enter` | `clawd-mini-enter.svg` | 一次性滑入弹跳 |
| `mini-peek` | `clawd-mini-peek.svg` | Hover 探头 |
| `mini-peek-hold` | 主题可选 | `mini-peek` autoReturn 后仍悬停时循环保持；缺失则 `mini-idle` |
| `mini-alert` | `clawd-mini-alert.svg` | 通知 |
| `mini-happy` | `clawd-mini-happy.svg` | 完成 |
| `mini-crabwalk` | `clawd-mini-crabwalk.svg` | 右键进入时的螃蟹步 |
| `mini-enter-sleep` | `clawd-mini-enter-sleep.svg` | DND 下入场 |
| `mini-sleep` | `clawd-mini-sleep.svg` | DND 休眠 |
| `mini-sleep-peek` | 主题可选 | DND 休眠时悬停；缺失则保持 `mini-sleep` 画面 |
| `mini-working` | 主题可选 | 1 会话 mini typing；缺失则静默跳过 |

## State To Animation Mapping

权威表格见 `docs/guides/state-mapping.md`。这里只保留实现层面的补充：

- working 子动画：Clawd 主题为 1 会话 → typing，2 → headphones groove，3+ → building；Calico / Cloudling 仍为 typing / juggling / building；官方可下载主题 Hash Sage（可选安装）为执笔制符 / 御剑哈希符文 / 纸灵忙碌协作，Whale-chan（鲸鱼娘，可选安装）为今天也在努力呀 / 魔法添饭 / 雨天踩水
- juggling 子动画：1 subagent → juggling，2+ → conducting（Hash Sage：1 → 御剑哈希符文，2+ → 纸灵忙碌协作；Whale-chan：1+ → 魔法添饭）
- mini 状态有独立动画槽；`mini-working`、`mini-peek-hold`、`mini-sleep-peek` 是可选能力
- 睡眠序列和 DND 行为见上面的 State Machine
- `attention / error / sweeping / notification / carrying` 是一次性状态，显示后按 `autoReturn` 回退

## Assets

- 素材按主题组织：每个主题目录自带 `assets/`
- `assets/svg/` 与 `assets/gif/` 是默认 Clawd 主题使用的公共根路径
- 文档预览 GIF 放在 `assets/gif/`，运行时不直接读
- 需要编辑的源素材先复制到 `assets/source/`
- SVG 运行时用 `<object type="image/svg+xml">`，其他位图格式走 `<img>`
- 默认 SVG 内部 ID：`#eyes-js`、`#body-js`、`#shadow-js`、`#eyes-doze`

## Runtime UI Systems

### Session History（本机 Claude 手动继续）

- 普通 Dashboard 在 live cards 下方展示独立历史区，主列表最多 25 条已确认可恢复的行，未确认可恢复的行进默认收起的折叠组（「显示另外 {n} 条未确认可恢复的会话」）；历史不参与 quick-select 数字映射。显示标题（无标题时标题位显示完整 session ID）、目录 basename、最近时间与可选中断 / transcript 缺失提示，meta 行始终带 session ID 前 8 位，不展示完整路径或完整对话内容；没有显式标题时按 live prompt 标题同一规则从已确认 transcript 的第一条用户输入生成标题，只用于显示、不写入历史记录。有历史但无 live 会话时空状态改为紧凑布局，不能占满整屏把恢复按钮推到首屏之外。
- 恢复中禁点由 main 持有，页面缓存只负责显示；提交终端后继续等待真实 live snapshot，不立即移除卡片或声称成功。30 秒未观察到会话时提示先检查终端，并允许手动重试；已知启动失败立即显示错误且保留原卡。
- 历史在初始加载和 live 集合变化时重读，1 秒 UI tick 不读磁盘。加载期间的新失效通知必须排队重读；渲染时再次过滤当前本机 live ID，避免迟到历史回包让已恢复的卡片复活。存储、隐私与运行时边界见 `agent-runtime-architecture.md` 的 Local Claude Session History。

### Session Quick Select（Dashboard 临时键盘模式）

平台范围：**macOS / Windows only。Linux 本轮 NOT SUPPORTED**——不是“未验证”，而是明确不开放；Linux 保留原有桌宠、普通 Dashboard 和既有快捷键。

- Settings → Shortcuts 的“快速选择会话”默认未分配。快捷键打开的是**完整 Dashboard 本身**的一个临时键盘模式，不是第二套 UI：同一份 `dashboard.html` / preload / renderer / 页面状态，卡片、group、quota、alias、automation 全部保留。
- 平台 gate 的唯一真相是 `shortcut-actions.js` 的 `SHORTCUT_ACTIONS.quickSelectSession.supportedPlatforms`，由 `isShortcutActionSupported()` 统一判定。Linux：Settings 不渲染该行、`globalShortcut` 不注册、录制被拒、绕过 UI 的 `registerShortcut` / `resetShortcut` 明确报错。预览版遗留的 `shortcuts.quickSelectSession` 值**原样保留在 prefs**，只是不执行、不占用冲突位，也不会被 Reset All 改写。
- **不支持的平台上这套 IPC 根本不注册**：`session-ipc.js` 只在 `quickMode.isSupported()` 时注册 `dashboard:quick-*`，`preload-dashboard.js` 也只在 darwin/win32 暴露对应方法并订阅对应通道，renderer 按方法是否存在做特性检测。因此 Linux 上不存在“可以调用但回 unsupported”的能力面，也不会调用未注册通道。
- `src/dashboard.js` 是唯一 owner。darwin/win32 的普通宿主是 `BaseWindow + WebContentsView`（`src/dashboard-host.js`），Linux 仍是 `BrowserWindow`。BaseWindow **不会**触发 `ready-to-show`，首次显示由该 view 真实 `webContents` 的 load 事件驱动；页面的 `webContents` 只能从 owner 取，不能走 `window.webContents` 或 `BrowserWindow.fromWebContents()`。
- quick 宿主（`src/dashboard-quick-mode.js`）懒创建：macOS `type:"panel"`，Windows `type:"toolbar" + skipTaskbar`。尺寸取普通宿主的 `getNormalBounds()` 并按当前 workArea 钳制——**不得沿用全屏 / maximized / macOS Zoom 的 transient rect**，否则 panel 会铺满整屏挡住来源窗口。
- 借用规则按真机结论固定：**禁止 `hide()` + `showInactive()` 归还**（实测归还时会把普通 Dashboard 抬到来源窗口之上）。可见但非前台的普通宿主改为 `opacity=0` + `setIgnoreMouseEvents(true)`，原值捕获一次、任何退出路径幂等恢复（恢复的是捕获值，不是硬编码 1）。`setIgnoreMouseEvents(true)` **不挡键盘**，所以被停放的宿主绝不能持有焦点。冷启动 / 隐藏 / 最小化的普通宿主不 park、不 show、不 restore。普通 Dashboard 已聚焦时只就地进入数字模式，不借用、不改任何宿主旗标。
- **统一 busy gate**：renderer 存在 activeEdit / composing / 聚焦的 native select 或 editable 元素时，本次数字模式与转移**整体拒绝**——不保留数字映射、不 force render、不取消编辑、不 commit、不吞按键，只在固定的模式提示节点提示“先结束编辑”。判定发生在任何原生动作之前，因为 detach 本身就会让别名输入框 blur 并提交半截草稿；`dashboard-renderer.js` 的 forced 重绘还会在 rAF 里重新 `focus()` + `select()` 整段草稿。**busy 在 `enter` 与 `ready` 两个时刻都要判**：等待 `enter` 回包期间用户开始编辑时，renderer 以 `ready{busy:true}` 让 main 放弃本次数字轮，绝不转移。结束编辑后需要再次明确按快捷键才进入，不会暗中 armed。
- **重开先撤销数字权限，不能先结束物理借用**：Windows 在 `2ca873f9` 实测 quick 内编辑 / IME 期间再次快捷键会先 `dismiss(reenter)` → 转移 view → input blur 提交草稿，随后才返回 busy。现在 `show()` 同步废除旧 active/ready/mapping，使旧数字与迟到 IPC 立即失效，但保留 view、宿主、parking 和输入焦点，先进行新轮 enter / ready 协商。已有 quick 宿主在接受后直接复用，不为替换数字而重挂 / 重定位；需要回普通宿主时也只能在两次 busy 检查后移动。
- **busy 后可保留借出的编辑器，但不能保留数字权限**：`retainedBorrow` 只说明原来的物理借用仍在；main 的 active/ready/pending 均清零，不接受迟到 ready 自动恢复。renderer 用独立 cancel-only 标志允许编辑结束后的 Esc / Tab 退出，main 仅允许仍有物理借用且精确匹配最后签发 revision 的取消。固定容器 class 让旧数字徽标不可见，不重建输入框或改变卡片几何。后续 blur、普通打开、导航、页面消失、退出仍归还 view 并通知该 revision；迟到 busy 回包不得复活已结束的借用，也不能关闭新轮。此 F3 修复已有主进程＋真实 renderer 处理器的联动模型测试，新增真机证据仍待复验。
- 轮次身份：main 持有单调 revision，**只有 main 签发的新 intent 可以推进轮次**；renderer→main 的 ready / activate / dismiss 必须携带精确当前 revision，`dismissed` 携带**被结束轮**的 revision。旧轮既不能激活也不能取消新轮。renderer 侧另有一个 round 序号：dismiss / ordinary open / 失效都会推进它，因此**在途的 `enter` / `ready` 回包无法复活已经结束的轮**（只比 revision 不够——dismiss 不改 revision）。
- **accepted ≠ armed**：`enter()` 只冻结候选，必须等 `ready()` 把页面放到一个真实持有焦点的宿主上，`activate` 才可能成功（`round-not-ready`）；就地（已聚焦普通宿主）那一轮同样要走 `ready()`。
- 页面 main-frame 导航 / reload / 加载失败 / WebContents 销毁 / 崩溃一律作废当前轮并归还页面；就地轮由普通宿主 blur 结束，而**借用轮的普通宿主 blur 是预期的、不算退出**。owner 自己触发的 focus/blur（detach、attach、show、hide）不当作用户切换。
- Windows 连续按快捷键仍作废旧 revision，但**同一次未提交、且原生前台仍属于 quick 宿主的物理借用**保留最初来源，直到新轮完成 capture。连续 pending、已 enter 但未 ready 的替换也遵守这条；原生前台换成其他窗口时重新捕获新来源。busy 若保留原编辑器，也只保留同一次借用的取消来源；它不是一次已退出的借用，不能为了清来源而提前 blur 草稿。普通打开、外部 blur、已提交跳转、就地轮和其他实际退出不继承旧来源；来源的可见、未最小化、PID 不变校验仍由 restore 执行。`2ca873f9` 的 Windows 8 组主路径已有真机 PASS，enter-not-ready 仍未原生命中；本轮 F3 改动不能自动继承那些 PASS。
- **作废一轮不等于把键盘还回去**：Windows 实测 reload 后 quick 宿主已 `visible=false`，却仍是 GetForegroundWindow 与 GUI focus root，普通 Dashboard `document.hasFocus()=false`、来源窗口再也收不到键。因此页面失效（导航 / reload / 加载失败 / 页面消失）与显式取消走同一条归还路径：本轮没有 submitted 时才尝试归还来源（`restore` 自己校验「此刻前台仍是本窗口」）。来源已销毁 / 最小化 / PID 不匹配而归还失败时，退而把键盘交给**成功归还页面且可见**的普通宿主，但这一步必须在 `hide()` **之后**重新验证前台仍然是本 quick host——hide 可能把前台交给系统挑中的另一个窗口，那是用户的去处，不能拿 hide 之前的旧查询当授权。绝不 show/restore 用户没有打开的窗口、不激活无关窗口，页面已销毁时不 focus 普通宿主。blur、外部点击、真实跳转和用户重新激活普通宿主都不触发归还——那已经是用户自己选的去处。
- **两个回退目标都不可用时，只回收已空的 quick 宿主**：`145e2613` Windows 原生验收记录了「普通宿主隐藏＋来源最小化」时 Esc 仍留下隐藏前台 HWND。Windows 的显式取消／页面失效在归还失败后，先确认 view 归还成功、quick 已隐藏且 `contentView.children` 确实为空，再于普通 fallback 之后重查原生前台仍是该 quick HWND，才销毁这个临时 `BaseWindow`，由系统选择下一个窗口。不主动销毁／重载共享页面，不恢复最小化窗口，不枚举或强行激活第三方应用；页面仍存活时，下次快捷键只新建空壳并借入原页面，旧宿主的迟到事件不能影响新宿主。活页面归还失败、残留 child view、hide 失败、原生探针未知／前台已换、已提交跳转、真实 blur、普通打开、app quit 和 macOS 均不走此回收。原生销毁抛错时保留已追踪句柄，不假装销毁成功；系统最终选择及真实收键仍需 Windows 验证。
- **已销毁页面不等于归还失败的活页面**：`a7b11a15` Windows 实测 WC 真正销毁后，两个宿主都已空，但 quick 隐藏前台仍持续约 96 秒。本地反例覆盖了已毁 view 重新挂载失败的路径（原生 `attachViewTo` 返回值尚未记录）；为处理这条失败路径，回收允许 owner 明确确认当前原始 `WebContents.isDestroyed() === true` 时免除「归还成功」前提。`getWebContents() === null`、renderer crash、缺失／抛错／非 true 的探针均不能冒充这个证明。已隐藏、空 children、最终原生所有权等其余门不变，不聚焦死页，也不在此分支自动重建页面。模型必须覆盖死 view 挂载失败与活 view 挂载失败两个不同情形；修复后的原生键盘归还仍待 Windows 复验。
- **普通宿主被真正重新激活时，归还 view 之后必须显式 focus 那个 owned WebContents**：窗口拿到原生焦点不等于页面拿到键盘，真机上会出现「普通窗 focused=true、轮次已结束、`document.hasFocus()` 仍为 false」。`BrowserWindow` 本来会隐式做这件事，`BaseWindow + WebContentsView` 必须显式补上。
- **「是否刚结束借用」和「是否该把键盘交给页面」是两个独立判断，不能用前者门控后者。** Electron 41.10.4 已实测 quick 宿主先 blur（借用已在那时结束、view 已归还），普通 focus 随后到达时已无借用可结束；测试另覆盖普通 focus 先到、借用仍在的顺序，不把该模拟顺序宣称为已完成真机验证。若按「本次事件是否结束了借用」门控，已实测的前一种次序会被整个跳过。因此 handler 先无条件调 `handleNormalHostFocus()` 结束仍存活的借用，再独立判断该窗口此刻是否真的是持有页面的 key host。
- Windows 另有已实测的分歧：来源窗口自然最小化后，普通 HWND 已成为 `GetForegroundWindow` / GUI focus root，但 Electron `isFocused()` 仍为 false，页面收不到键。新补丁在 blur / normal-host-focus 结束借用时，以及搁浅 quick 空壳回收后，必须等 view **成功**归还、unpark、hide 与缩放完成后，重新用现有原生探针确认前台确属这个可见、未最小化的普通宿主，才补 focus 它的 owned WebContents；不依赖再来一个 Electron focus 事件，也不调用窗口 focus/raise。探针失败、页面销毁/崩溃、归还失败或退出中都不做；此补偿仅限 Windows。旧报告未记录精确原生 focus 回调顺序，因此新补丁的触发时机和真实按键接收仍须 Windows 复验，模型测试通过不等于真机修复通过。
- **普通 Dashboard 关闭才结束页面寿命**：ordinary owner 的 `closed` 先结束借用、关闭其 WebContents，再 dispose 这个 Dashboard 的 quick 宿主；不能复用夹着已关闭旧 view 的空壳。此为整个 Dashboard 的明确关闭清理，区别于 Esc / 页面失效时仅回收已空壳、保留共享页面。下次普通打开／快捷键按需创建新的 Dashboard 页面和宿主，已关闭页面不再加入新宿主。
- 交出键盘的前置条件只看「页面和原生焦点现在在哪」：owner 自己正在移动焦点（`isSelfFocusing()`）、页面还在 quick 宿主（`isShown()`）、普通宿主处于 parked（透明且不收输入）、或该窗口并未真正持有原生焦点时，一律不交。只 focus 页面、不再 focus 窗口（会重入自己的 focus handler），并有重入标志兜底；不抢其他 app 的前台，不用 timer / Dock 切换 / `showInactive`。
- 就地（in-place）轮在普通宿主上：原生 focus **可以**把键盘交给页面，但**不得**因此结束本轮；没有任何轮次时，普通宿主获焦同样应该让它自己的页面拿到键盘（这是正常行为，不是需要阻止的情况）。
- 转移失败要**整体回滚**：`attachViewTo` 失败先把 view 挂回普通宿主（避免页面无父），再恢复 opacity/input，再作废该轮；`show()`/`focus()` 抛错同样走这条回滚，不能只 unpark 就返回。
- 数字是本轮的 **ID 所有权**，不是 snapshot 下标：明确进入时冻结前九个 `canFocus` 候选。
- **进入模式不重排用户已经在看的 Dashboard**：renderer 在本轮开始时抓一份小型 *presentation skeleton*（哪个 group 装了哪些 id、什么顺序），整轮按它渲染。原有 local / remote 分组、分组内卡片位置与 scroll 全部保持，活着的会话仍用完整 `createCard`（管理按钮一个不少），live 字段照常每秒更新。snapshot 重排不会让任何数字换行；编号会话消失时**在它原来的分组、原来的位置**留下不可用 tombstone，下方不上移；轮次中新出现的会话按稳定规则追加在该组冻结卡片之后，全新分组追加在末尾，都不补编号、不重复。退出该轮丢弃 skeleton，列表立刻恢复按 snapshot 自身排序。**不设置顶 quick 分组，不复制页面、不引入通用 layout 框架。**
- **scroll 位置由页面自己跨宿主保住**。Windows 实测借出/归还后 `#content` 偏移变成 0，但 WebContents、document token、卡片顺序与 `scrollHeight` 不变。触发层**仍未定位**：`replaceChildren` 重建、view 重挂、尺寸或焦点变化均不能排除。当前是窄恢复：只在转移可能发生的窗口内、偏移恰为 0、内容仍可滚动时恢复用户位置，并按当前上限 clamp；不声称已经预防了底层丢失。
- 滚轮/页面滚动键的一次 gesture 可以产生多帧 scroll，到 `scrollend` 或方向反转才结束，用户滚到顶同样有效。**pointer hold 与 gesture 分开**：pointerdown 只标记 held，pointerup/cancel 在清除 held 前读取最终实际位置（最后一个 scroll 事件可能尚未投递）；普通点击不会留下等待 scrollend 的假手势，也不清掉独立的滚轮动画。document capture 能识别落在 body 上的滚动键，但编辑控件/activeEdit 的光标操作、composition 按键以及按钮的 Space 不算 `#content` 滚动意图。一个已实测的原生语义例外是 **Mac 输入框中的无修饰 Home**：它会滚动页面而不是移动光标，必须保留到顶行为；Windows input Home 与 Mac input 方向键不继承此例外。renderer 的平台识别仅决定这一键盘语义，不替代原有唯一 feature gate。
- 归还转移由 main 先挂回 view、再发 `dashboard:quick-dismissed`，所以 armed 窗口覆盖整轮并延续到结束后的第一个信号（scroll / ResizeObserver / 下一次 1 秒 render），**不是收到通知才开始记**。全程不用额外 timer 或盲目重试。无 scrollend 时的方向判定仍是退路，不保证识别所有转移/手势时序；Windows 真机仍须复验。
- 空候选**同样开完整 Dashboard**（原空态 + 简短提示），只是不捕获数字：`activate` 返回 `no-candidates`，Esc / blur / ordinary open 一样收束该轮。快捷键绝不允许表现为“毫无反应”。
- 输入：主键区与小键盘按 `event.code` 分别跟踪物理键；全部数字键释放后静默 120ms 才提交，按住 / 连按只提交一次，auto-repeat 不改目标。静默期内的 `focusin`（进入可编辑元素）、`input`、`compositionstart/update` 与真实页面 blur 都取消待发跳转，且**提交前会再判一次 safe state**，避免在输入法/输入框拿到焦点后仍然跳走。Esc / Tab / Shift+Tab、外部点击、再次快捷键与普通 `showDashboard()` 都取消未提交的跳转。带修饰键、composing 中、或落在输入控件上的按键一律不拦截。
- IPC：`dashboard:quick-pending / enter / ready / activate / dismiss` 全部检查**唯一 owned WC + 当前真实 mainFrame + 精确 `dashboard.html` URL**。`activate` 只接受严格 `{ sessionId, revision }`（精确键集 + 合法整数），主进程再校验当前轮、宿主确实持有原生焦点、映射成员身份和最新 `canFocus`，并有 round 级 submitted once-guard。Kimi 手动配额的可信判定同样改走 owner 的真实 WC，**不放宽**。
- `submitted` 仅表示已交给现有 focus 路径，不代表已确认前台，也不 ack completion（数字路径禁止模拟点击带 ack 的按钮）。提交后不提前 hide/destroy，等原生 blur 完成交接。Windows 只在显式取消或页面失效时才由 `quick-select-origin-focus.js` 尝试归还来源前台（它自己校验「本窗口仍是前台」「来源可见、未最小化、PID 未变」）；失焦、外部点击和真实跳转都不执行该恢复。
- automation 警告等管理类 modal 必须先结束借用、把 Dashboard 提升为真正的普通窗口再创建，parent 由 owner 识别，不回落到置顶桌宠（在 Windows 上会变成可见但不可交互）。
- 借用期间的移动 / resize / scale 不写 `dashboardWindowBounds`，不污染 pendingUserBounds / retry debt（普通宿主此时是停放的空壳，它的几何事件不代表用户意图，连 debounce 都不排）。**普通宿主的 resize 也不得重排已借走的页面**：`dashboard-host.js` 记录当前持有 view 的窗口，布局只跟随它。主题背景色变化同时同步到 quick 宿主，避免下次借用闪出另一套配色。
- **页面缩放跟随 active host 的显示器**：quick 宿主的 `move` / `resize` 都会按它当前的 bounds 重算页面 scale；借用期间 Settings 触发的 `applyTextScaleToWindow()` 同样用 active host 解析页面 scale，不会把借出的页面按停放中的普通窗（或 default bounds）重新缩放。窗口的 minimum size、programmatic baseline 与 pendingUserBounds/retry debt 仍然只针对普通宿主，不写 quick bounds；退出借用按普通宿主的显示器恢复 scale。renderer 崩溃、页面关闭、ordinary open、dispose、应用退出都必须归还 view 并恢复 opacity/input，唯一的 webContents 恰好关闭一次。
- **quick 宿主的 close handler 不得拦下应用退出**：它平时无条件 `preventDefault()`（关掉的只是借用外壳，不该销毁 Dashboard），但 Electron 在 `will-quit` **之前**关闭所有窗口，所以只在 `will-quit` dispose 会把正常 Quit 卡死——Windows 实测菜单 Quit 后进程仍在，只剩一个隐藏的 quick BaseWindow。`main.js` 因此在 `before-quit` 就 dispose（`will-quit` 保留为幂等兜底），并把「应用正在退出」传给 owner，让 close handler 在退出中直接归还页面、放行关闭。用户自己关 quick 宿主仍然只是取消该轮并归还页面，不销毁普通 Dashboard。该 handler 与平台无关，macOS 的菜单 Quit 同样要真机复验。
- 两种 Dock 设置下的数字输入、取消、Terminal / Codex task 返回，以及 Windows Alt+Tab 与 cancel 归还，都必须真机验收，**不能从 unit tests 推断**。「普通 Dashboard 当前聚焦 + 数字 → 真实目标 → 返回」是独立一条 gate。

### Sound

- `app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required")` 要在窗口创建前设置
- `main.js` 里的 `playSound(name)` 会检查 `soundMuted`、`doNotDisturb` 和 cooldown
- `renderer.js` 用 `_audioCache` 缓存 `Audio` 对象
- `attention/mini-happy` 播放 complete，`notification/mini-alert` 播放 confirm

### Eye Tracking

- `tick.js` 每 50ms 轮询鼠标
- 眼球位移量量化到 0.5px 像素网格
- 鼠标没动时会 dedup 跳过发送
- 普通 idle 只有当前文件等于主题的 `idleFollowSvg` 才挂载眼球追踪；非默认静置视觉跳过 attach/re-attach，mini-idle 仍按自己的能力独立追踪
- 从 `idle-look` 返回 `idle-follow` 时需要 `forceEyeResend`
- 当前实现**故意不用**跨进程“renderer ready”握手；主进程持续发 `eye-move`，恢复靠延迟 `forceEyeResend` 和 renderer 侧的自检重挂载
- 任何 `!moved` / dedup 优化都必须保留 `forceEyeResend` 旁路，否则 idle-look 结束后的眼球重定位会被吞掉

### Animated SVG Through `<img>`

- `renderer.js` 里给 `<img>` SVG 追加的 `?_t=` cache-bust query 是必需的
- 原因不是 HTTP 缓存，而是 Chromium 会复用同 URL SVG 的文档与 CSS 动画时间线；`forwards` 的一次性动画第二次加载时会直接停在末帧
- 相关 dedup 逻辑必须比较规范化后的文件名，而不是带 query 的最终 URL

### 衣橱（Wardrobe，仅内置 Clawd）

- 槽位共五个：`head` / `mouth`（原有）加 `eyes` / `neck` / `back`，同一个 `pet-accessory-slots-change` 快照原子下发（`src/pet-accessory-state.js` 的 `SLOT_NAMES`）。绘制顺序：back（永远在身后）→ 宠物 → neck → eyes → head → mouth
- `src/pet-wearables.js` 是目录与几何的唯一来源：所有 Clawd 动画共用「身体坐标」，一件衣物画一次即可，附着点由 head 槽的 `followTarget` 推导（`deriveWearableAttachments`）；主题侧只需 `customization.wearables` 的 `follow` / `hide`
- 眼镜除了跟随身体，还跟随视线：`src/pet-accessory-gaze.js` 在每个 SVG 里找到那对眼睛，取两眼中点相对身体的位移（眨眼不影响），留一点余量后平移 `eyes` 槽；找不到眼睛的画面保持在身体默认位置
- `src/pet-wardrobe.js` 是纯逻辑（换装、保存的搭配、解锁）。`petWearables` / `petOutfits` / `petWardrobeEarned` 都是 `commandOnly`，只能经 `setPetLook` / `savePetOutfit` / `deletePetOutfit` / `earnPetPieces` 写入；一次换装一次 commit，只写真正变化的键
- 解锁来自 Clawd Alive 记忆（`src/companion-memories.js` 的里程碑），main 在启动时、每次 mood nudge（最多 5 s 一次）和里程碑气泡之前检查；得到的衣物不会因重置记忆而收回

### Clawd Alive（陪伴系统，默认关闭）

- 主进程里的 `companion-runtime`（arbiter）是唯一决定「陪伴意图」的地方：由现有 tick 在 idle 块里调用，没有新的 timer / 轮询；`companionEnabled=false` 时所有钩子直接回到原路径，不计算、不读写文件
- 它复用 idle-activity / roam 的同一个 gate，意图集合与 `src/companion-intent.js` 的 `INTENTS` 一致：`observe` / `content` / `tired` / `grumpy` / `curious` / `shy` / `greet` / `themeActivity`（`observe` 只是等待下一拍，`themeActivity` 把选择交还给主题自己的 idle activity）。`explore`（走向访问最少的格子）和 `returnToRest`（精力低时回到拖放留下的休息点，连续三次后让出一次普通行走）不是意图，而是 Free Roam 选择行走目标时的两种方式；逻辑状态始终保持 `idle`，从不调用 `setState` / `applyState` 播放操作类状态，agent 状态、权限、DND、mini、拖拽都优先
- 主题可选 `companionAnimations` 块（`petting`、`content`、`tired`、`shy`、`grumpy`、`curious`、`greet`）；缺失的键直接跳过，无该块的主题行为不变。`clawd-happy.svg`（attention）永远不会被心情选中
- 状态存放在 userData 的 `companion-state.json`（tmp + rename 原子写入，30 s debounce，`before-quit` 时 flush）；只保存心情、熟悉度和休息点，不保存鼠标历史、代码、提示词、窗口标题或项目名
- 淘气（`companionMischief`，默认开，仅在 Clawd Alive 开启时生效）：`src/companion-mischief.js` 是纯函数「大脑」（光标潜伏/停放/boo 检测、冷却、早晚时段、性格权重；时钟/随机数/小时均注入，无 timer），`src/companion-scenes.js` 是多段场景播放器（如 catch→catchMiss、fakeNap 循环→boo），`companion-runtime` 负责接线。11 种行为：catch / pounce / fakeNap(+boo) / poke / reachClose / wall / sitEdge / dayRhythm / welcome / stretchBack / toy。`companionAnimations` 新增 22 个可选键（pounce、poke、wallPush、wallPeek 各有 Left/Right），缺键则该场景直接跳过。走路型（poke / reachClose / wall / sitEdge）仅在 roam 模式下搭乘下一次 roam，`Stay put` 下不会走动；activities 模式只选单段变体（dayRhythm / toy）。边缘目标（reachClose / wall / sitEdge）是 roam 15% 边距带的例外：可到达屏幕边缘，但仍遵守 Roam Fence 与整窗落在工作区内；普通行走不变。光标样本由现有 tick 提供，原生 Wayland 无全局光标，故光标类淘气不触发

### Clawd Amigos（局域网好友，默认关闭）

- 偏好：`lanFriendsEnabled`（默认 false）、`lanFriendsName`（只接受清洗过的名字，设置页经 `setLanFriendsName` 写入；空串即默认名 "Clawd"，清洗规则在 `src/friends-name.js`，最多 24 个码点）、`lanFriendsVisits`（默认 true，设置页的「接受拜访」；profile 发 `visits: 开关 && 当前主题是 clawd`）、`lanFriendsSpontaneous`（默认 true，设置页的「自己去拜访好友」，「接受拜访」关闭时变灰）。只有 `lanFriendsEnabled` 和 `companionEnabled` 同时为 true 时网络才开
- 懒启动：`src/main.js` 的 `syncFriends()` 在网络第一次要开时才 `require("./friends/friends-service")`；从未开过时 `src/friends/` 下一个模块都不加载。服务自己串行化开 / 关请求（`sync()`），退出时 `dispose()` 向每个好友说 bye，500 ms 内结束
- 端口：TCP 23390–23394 中第一个空闲端口（`0.0.0.0`，WebSocket 路径 `/clawd-friends`），UDP 组播 `239.255.71.77:23395`（TTL 1，`reuseAddr`）。都在 23333–23338 之外；五个 TCP 端口全被占用时网络保持关闭，设置页提示 `no-port`
- `src/friends/` 各模块：
  - `friends-protocol.js`：线上的词汇。端口、组播地址、公告与消息的解析器（只返回已知字段的新副本，或 null）、`sanitizeProfile`
  - `friends-discovery.js`：组播公告，启动时 0 / 1 / 3 s 各一次，之后每 30 s ± 5 s；95 s 没听到即移除；在每个外部 IPv4 接口上发送，按 id 认人而不是按地址。`CLAWD_FRIENDS_NO_MULTICAST=1` 时不开 socket（双实例测试用）
  - `friends-channel.js`：纯加密，无 I/O。X25519 身份、6 位验证码、HKDF 派生的配对密钥与会话密钥、AES-256-GCM 封帧（计数器 IV，打不开、乱序或重放即断开）
  - `friends-link.js`：WebSocket 服务与客户端。拒绝带 `Origin` 头的连接（网页碰不到 Clawd）；邀请握手 commit → keys → reveal → 验证码 → accept，邀请 90 s 过期；每个好友一条加密会话，id 小的一方拨号，ping 20 s、静默 60 s 断开，重拨退避 5 / 15 / 60 / 300 s；连接数（总共 40 个 TCP，每个 IP 最多 8 个）、每 IP 配对次数、每秒消息数都有上限。防骚扰：邀请被拒（「以后再说」）、过期、被屏蔽，或出现在屏幕上之后被邀请方撤回（关闭或违规断开）后，该 IP 的配对请求 10 分钟内一律静默关闭；每 10 分钟最多 3 个邀请出现在屏幕上（气泡或设置页），超出的静默关闭；`blockInvite(inviteId)` 拒绝当前邀请（该 IP 同样等 10 分钟），邀请者不是好友时再屏蔽它的 id。reveal 里只有公钥，而任何 Clawd 都会把公钥发给来请求配对的人，接受之前没有证明私钥，所以邀请卡片上的屏蔽从不屏蔽或移除好友；好友只能在自己那一行屏蔽，那里的会话证明了身份
  - `friends-store.js`：userData 下的 `lan-friends.json`（0600，tmp + rename 原子写入），存本机身份、好友和屏蔽列表。文件读不了或由更新的版本写入时只读，网络保持关闭，绝不覆盖
  - `friends-bubble.js`：更新气泡里的邀请（接受 / 以后再说）和挥手气泡，以及几行短提示：菜单挥手没送到（「{name} didn't get your wave」）、拜访被拒或无人回应（「{name} can't take a visit right now」）、帽子被借走或借来（「{name} went home in your Clawd's hat…」/「Your Clawd came home in {name}'s hat…」）、发球没人接（「{name} can't play ball right now」），各 5 s 自己消失、只在气泡空闲时出现；球赛结束的比分气泡（两行：谁没接住与来回次数、两人的纪录，8 s）；友谊升级气泡（等空闲气泡最多 30 s，出门在外时也等他回家，7 s）。等气泡空闲再显示，从不挤掉更新提示。DND 期间邀请不出气泡（只在设置页），DND 开启时收起，结束后 2 s 内回来；DND 期间也没有挥手气泡和这两行提示
  - `friends-service.js`：把上面几个组合成 main 开关的一个服务。决定谁拨号（看不见的好友按添加时的地址）、发送 profile、挥手、派对，并向设置页和右键菜单提供 `snapshot()` / `action()`（含 `block-invite`、`visit`、`recall`、`send-home`、`set-side`）。按地址邀请只接受 IPv4（服务只监听 IPv4），IPv6 地址返回 `ipv6`。拜访也在这里运行：线路起来时建一份 `friends-visit`，关网络或退出时先结束拜访（告诉对方 `visit-recall` / `visit-home` / `visit-cancel`）再说 bye；`visit-*` 与 `hat-back` 消息、好友下线、移除和屏蔽都转给它；有 `ball` 钩子时同样运行一份球赛（`friends-ball` 的 `createRally`），`ball` / `ball-end` 转给它，`snapshot().rally = { friend, n } | null`，`action({ op: "ball", id })`、`canPlayBall()`；一次一件事：球赛中不出门；收到 `visit-ask` 照常回答，只有答应时才先无比分结束球赛（`friends-visit` 的 `makeRoom`），回绝的请求不影响球赛；拜访进行中或邀请未结束时不开球；`snapshot().visit = { away, guest, underWay }`（`away` 是正在拜访的好友名，他在家里爬出箱子时已为 null；`guest` 是客人的名字，客人窗口打开后才有（`state().guest.onScreen`），答应了但还在等 `visit-start`、或窗口还在打开时为 null，菜单和设置页不会提前出现「送 {name} 回家」；`underWay` 从发出请求到他出了箱子、以及从答应别人的请求到客人离开都为 true，设置页的「拜访」按钮据此禁用；菜单的「拜访」看 `canVisit()`，同样从请求起就灰掉）
  - `friends-skits.js`：十二个双人场景的纯数据和三个函数（十个 0 级，`hatHeist` 1 级且主人戴着帽子，`hug` 2 级）。每个节拍有主人（H）和客人（V）各一段：动画 key、`loopMs`，或走路（`curious` / `bouncy` / `tired` 走到 `close` / `beside` / `near` / `far` / `behind`）。`@` 结尾的 key（`greet@`、`shy@`、`poke@`）到屏幕上才按对方所在的一侧定方向。`planVisit` 先放 `hello`，再按两边性格加权抽 2–3 个不重复的场景（21 点到 6 点 `napTwo` ×3），主题缺动画的场景、主人和客人的友谊等级（`level`，主人这边的）不够的场景、需要帽子而主人没戴（`hostHat`）的场景都不抽；`resolveSkit` 决定互换角色（50%）和 `catchBall` 接没接住
  - `friends-visit.js`：一次拜访两端的状态机，不依赖 Electron（计时、时钟、随机数注入）。旅行者 home → asking → leaving → away → returning → home，主人 free → expecting → playing → leaving → free。见下面的「拜访」；也管被扔过去的拜访（`throwTo` / `wallHit` / `withdrawThrow`、`pickThrowTarget`）和帽子的借还（`createHatLoans`），见「淘气」
  - `friends-friendship.js`：友谊的纯规则：`POINTS`、`levelOf`、`addMoment`（按本地日计每日上限）、`spontaneousChance`、`shouldVisit`
  - `friends-ball.js`：球赛的规则和轨迹（`pathTo`、`missChance`、`catchFor`、`outerSideFor`、`bodyOnScreen`）与一场球赛的两端（`createRally`），不依赖 Electron
  - `ball-window.js`：球的窗口（页面 `src/ball.html`，只有一张 `<img>`，CSP `default-src 'none'; img-src file:`，无 preload），见「淘气」
  - `guest-window.js`：主人屏幕上的客人窗口，见下面的「拜访」
- 界面：`src/settings-tab-friends.js`（Settings → Friends，经 `settings:friends-snapshot` / `settings:friends-changed` / `settings:friends-action`，移除、屏蔽和邀请卡片上的屏蔽由 main 弹原生确认框）。好友名字下面一行是友谊等级（「友谊：伙伴」），好友行是「挥手 / 拜访 / 玩球 / 移除 / 屏蔽」（不在线、拜访进行中或球赛中时「玩球」变灰，球赛中「拜访」也变灰），下面单独一行是「{name} 的屏幕」和「左边 / 都行 / 右边」（`buildSegmentedRadio`，不在线也能选，见下面「好友在哪一侧」）；拜访进行中时网络列表上方有一张卡片：「你的 Clawd 正在拜访 Bia」带「叫回来」，或「Bia 正在拜访你的 Clawd」带「送回家」。右键菜单的「好友」子菜单在有好友在线或拜访进行中时出现：每个在线好友有「挥手 / 拜访 / 玩球」（玩球看 `canPlayBall()`），出门时最上面是「叫回来」，有客人时是「送 {name} 回家」；拜访类菜单项等菜单关掉后才执行（菜单开着时 `isPetFreeForIdle()` 为 false）。`src/settings-doll.js` 按每个好友自己的装扮画小人（衣橱页也用它）
- 收到挥手时由 `companion-runtime` 的 `playSocial` 播放 `greet`（与测试模式同一个 gate，不花心情、不占冷却）；本机里程碑派对时向在线好友发 `party`（出门在外时不发），收到的 `party` 每个好友每分钟最多播一次。agent 工作、DND、mini 等照常优先
- 社交场景的规则（`playSocial`，`companion-runtime` 里的契约注释为准）：
  - 返回 true 即接受，之后 `onEnd(finished)` 恰好一次；返回 false 的从不回调。启动时发送失败会在 `playSocial` 返回 true 之前就 `onEnd(false)`
  - 好友的场景从不被另一个好友场景打断，本机的里程碑派对也不会：两者播放时 `playSocial` 返回 false；要替换先 `stopSocial()`。伴侣自己的其他场景（淘气、节拍、抚摸）会被切掉。被切场景的 `onEnd(false)` 运行期间 `playSocial` 也返回 false，想重试要放到计时器里
  - 工作、关闭的测试 gate 或任何别的视觉立刻结束社交场景：main 每登记一次视觉请求（状态变化、点击和拖拽反应、刷新）就在微任务里调用 `checkSocial()`，tick 在所有状态下兜底
- 出门（`startAway({ thrown, onAway, onEnded })` / `endAway()` / `isAway()`）：同一类社交场景，`boxIn`（被扔出去时省略）→ `boxAway` 循环（最多 240 s）→ `boxOut`。箱子合上、发出第一帧 `boxAway` 时 `onAway()` 一次；`onEnded(reason)` 一次：`home`（`endAway()` 叫他出来）、`timeout`（240 s 到）、`called`（工作、权限、点击或拖拽、DND、mini、Alive 关闭、`stopSocial` 或发送失败抢走了屏幕：他立刻在家，不播 `boxOut`）。爬进去时 `endAway()` 会让 `boxIn` 播完再 `boxOut`。菜单打开不收起箱子。单击箱子 = 叫他回来（`visit-recall` 后 `boxOut`）；抚摸箱子、拖拽、点击反应 = `called`；悬停什么也不做
- 出门在外或有客人时（`setSocial(true)`）他不打瞌睡（`sleepClockMs` 为 0）、不走动，不播 tick 的 20 s 随机 idle 动画（`holdsIdleLook()`，场景之间的空拍也一样），也不开始自己的任何场景（派对、淘气、节拍、欢迎、闲置活动），到期的等拜访结束再说
- 拜访（规格 6.3，六种消息，主人那边上演全部）：
  - 顺序：旅行者 `visit-ask { visitId, mode: "box" }` → 主人 `visit-yes`（或 `visit-no { reason: busy | off }`）→ 旅行者播 `boxIn`，箱子合上后 `visit-start` → 主人开客人窗口：`boxDrop`、`boxOut`、`hello`、2–3 个场景、`boxIn`、`boxLift`、关窗口 → `visit-home { visitId, skits, hat }`（`hat` 是客人戴回家的主人的帽子 id，没有时为 null；`skits` 只在帽子真的换了头时才列 `hatHeist`）→ 旅行者在家播 `boxOut`。提前结束：`visit-cancel`（任一方，`visit-start` 之前）、`visit-recall`（旅行者，之后）；主人收到后客人快速离开，照常发 `visit-home`
  - 谁能接待（main 的 `canHostFriendsVisit`）：`lanFriendsVisits` 关为 `off`；主题不是 clawd 或有调试阻挡原因（DND、mini、权限气泡、agent 工作、拖拽、隐藏）为 busy；还没有客人时还要 `isPetFreeForIdle()`（菜单开着、快打瞌睡也算 busy）且醒着（`isFriendsPetAwake`：逻辑状态 `idle`，或「自由漫步」走路中的 `roam`，场景开始时会停下走路；睡着、打盹、醒来途中都不接待：GNOME 的空闲时间很短而没人叫醒他时，防瞌睡检查会说他有空），客人来了以后每 500 ms 只检查工作，所以主人打开自己的菜单不会赶走客人。谁能出门（`canTravelToFriend`）：clawd 主题、无阻挡原因、`isPetFreeForIdle()`、醒着（`idle` 或 `roam`），不看「接受拜访」（被扔出去时只看阻挡原因，不看拖拽和下落）。一次一个：出门的不接待，接待的不出门；两边同时请求时 id 小的去，另一个收到 `busy`。防刷（每个好友分开算，`friends-visit.js` 的 `ASK_REST_MS` / `ASKS_PER_WINDOW`）：答应过的请求没走到 `visit-start` 就结束（对方撤回、10 s 超时、线路断开）后，这个好友接下来 30 s 的请求一律答 `busy`；每个好友 10 分钟内最多受理 6 个请求，多出的也答 `busy`。这些 `busy` 不调用 `setSocial`、不开窗口，也不去问 main 的 `canHostFriendsVisit`
  - 时限：请求 10 s 没回答就放弃（显示被拒提示），主人答应后 10 s 没有 `visit-start` 就放弃；场景从 `hello` 开始最多 120 s（只在场景之间检查，正在演的场景演完）；主人从 `visit-start` 起最多 200 s，旅行者从答应起 270 s 看门狗（时钟回拨超过 2 s 也算），他在家爬出箱子 10 s 后无论如何结束。被拒（`visit-no`）或无人回应时，旅行者那边显示一次「{name} can't take a visit right now」
  - 工作总是赢：旅行者在家被叫回（`called`）就发 `visit-recall`，人立刻在家；主人这边自己的部分被切（`onEnd(false)`），或 500 ms 检查发现不能接待，客人就快速离开（4 s 内：`boxIn` + `boxLift`），再发 `visit-home`。主人的每个出口都关窗口并 `setSocial(false)`
  - 节拍：两段同时开始，都结束才算完，下一拍在同一轮开始（不留空隙，theme 的 idle 不会闪出来）。主人那段经 `playSocial`（`@` key 朝客人所在的一侧，`once` 保留作者的时长）；场景给主人的走路让他原地站着。`playSocial` 拒绝时：不能接待就快速离开，否则（例如另一个好友的挥手正在播）这一拍他站着，拜访继续
  - 客人窗口（`src/friends/guest-window.js`，页面 `src/guest.html` + `src/guest-renderer.js` + `src/dressed-sprite.js`，preload `src/preload-guest.js`）：和主人窗口一样大的透明窗口，`focusable: false`、`showInactive`、`keepOutOfTaskbar`，Linux 上 `type: "toolbar"`（X11 / XWayland 上 `focusable: false` 让 Chromium 建成 override-redirect 窗口，见 `src/linux-x11-input-hint.js`：窗口管理器不管它，「总在最前」对它无效，关掉时他也可能留在别的窗口上面）；位置以中心距、窗口宽度 L 计：`close` 0.62、`beside` 0.8、`near` 1.6、`far` 3，`behind` 是另一侧的 `beside`；好友设置了所在一侧（`open({ side })`）时站在那一侧，那边放不下 `near` 就换到另一侧，没有设置时选工作区里空间更大的一侧，和主人同高；主人被拖走时下一拍跟过去，主人改大小或显示器拔掉时重新摆到旁边，没地方就算丢失。主人总在前面：他的身体框和主人的身体框（主题 idle 的身体框）重叠时（走到 `behind`，或主人被拖到他身上），页面把他淡出（120 ms）、他不接鼠标、Linux 命中窗口收起，身体离开后再出现，所以他从主人身后绕过去，从不穿过主人。只有他的身体接鼠标：Windows / macOS 上窗口其余部分穿透、页面报告指针是否在他身上；Linux 上窗口全部穿透，身体上方另有一个小命中窗口（`src/guest-hit.html` + `src/preload-guest-hit.js`，大小是主题的身体框，跟着他走和转身）。单击：按点击的一侧播 `clawd-react-left/right`，然后接着做原来的事；右键：菜单顶上是他的名字（`src/friends-name.js` 的 `cleanName`，和别处的好友名一样；macOS 以外 `&` 双写，同 `src/menu.js`），下面是「送回家」；不能拖拽
  - 衣服和身体颜色：只有装扮和颜色的 id 过网络（`normalizeLook`，本机目录里没有的忽略），用主人本机的美术和衣物画。颜色由 main 按 id 换成本机目录（`pet-customization-catalog.js` 的 `resolvePetTintPayload`）里固定的 CSS filter，主人的主题不支持染色时不染，和 `guest:wear` 一起发给页面；页面（`dressed-sprite.js`）只把它加在身体的 `<object>` 上，衣物不染，和桌宠、好友页一样，不是目录里那几种函数组成的 filter 一律不用。旅行者拜访途中换装或换颜色，主人那边的客人跟着换
  - `CLAWD_FRIENDS_SKIT=<id>`（只在未打包的 app 里读取）：主人这边每次拜访只演 `hello` 和这个场景，用来逐个查看场景；未知 id、`hello` 忽略
- 淘气（阶段 C，规格第 7 节）：
  - 友谊：每台电脑各自给每个好友计分，从不发出去。挥手送到或收到的挥手被回应 1、本机加入的派对 3、真的发生过（箱子合上了）的拜访两边各 3、帽子换了头 2、有比分的球赛 2，每个本地日最多 20 点（时钟回拨算另一天，点数只增不减）。等级 0 Acquaintances、1 Pals（10）、2 Friends（30）、3 Best friends（80）。服务里的 `moment()` 记分并存进 `lan-friends.json`（`points`、`counts`、`today`、`lastVisitAt`、`recordBall`），升级时出一次升级气泡（DND 时不出也不补；出门在外时等他回家，最多 30 s）。`noteMoment(id, kind)` / `noteBallRecord(id, n)` 对外；帽子（`onHatTaken`）和球赛（`createRally` 的 `onEnd`）在服务里直接记分，球赛纪录以文件里的 `recordBall` 为准，比分气泡也读它。主人对客人的等级经 `friendLevel(id)` 传给拜访，决定能抽哪些场景
  - 自发拜访：服务里一个 10 分钟的计时器。两个开关（「接受拜访」和 `lanFriendsSpontaneous`）都开、`canWander()`（main：`freeRoam` 或 `idleActivities`，「Stay put」下从不出门）、没有拜访进行（两个方向）、没有邀请、没有球赛、有在线且接受拜访的好友时，先挑出除骰子外都满足 `shouldVisit` 的好友（7:00–22:59，与该好友上次拜访至少 45 分钟，时钟回拨造成的「未来」时间只挡 45 分钟内），随机挑一个，再按他的等级掷骰（12%，playful 20 / curious 16 / calm 8 / shy 6，每级加 4%）。之后 `go()` 照常检查能不能出门。这次请求没人答应时不显示被拒提示；对方答应后（行程离开 asking），这个「安静」标记就清掉，之后的请求失败照常提示
  - 偷帽子（`hatHeist`）：主人在 `take-hat` 那一拍经 `setHead("none")` 光头（main 的 `setHeadOverride`，只在内存里，盖在衣橱和节日帽子之上，只对 clawd 主题），同一拍客人 `wearHat(帽子)`；`give-back` 撤销。60% 还回来，40% 客人戴着回家：正常结束的拜访才借出（`visit-home.hat`），旅行者只在拜访真的开始了（箱子合上、已发 `visit-start`）且 `skits` 里有 `hatHeist` 时才戴（否则立刻回 `hat-back`，也不记偷帽子、不出气泡），戴 10 分钟后发 `hat-back`；主人最多光头 15 分钟。好友下线、任一方退出（`dispose` 先发 `hat-back`）、提前结束的拜访、时钟跳变、衣橱换帽子或开关节日帽子（只在真的换了他自己头上那顶时；main 订阅 `petAccessory` 和 `holidayAccessoryEnabled`，调 `noteHatChanged()`）都让每个人戴回自己的。偏好、保存的搭配和解锁的衣物从不改变；重启也就忘了
  - 扔到好友的屏幕：重力开着时 `src/gravity.js` 的三个可选回调：`onThrow({ flight, side, speed, etaMs, at })` 在松手时、预测会先撞侧墙时调一次；`onWallExit({ flight, side, vx, vy, y })` 撞墙时调，返回 true 就在那里结束飞行（立直、不挤压、不记落地）；`onThrowEnd({ flight })` 在问过的飞行没出去就结束时（落地、接住、被新的飞行替换）调。没有这些选项时重力和以前完全一样。main 只在外侧边缘（`display-edge.js` 判断，旁边有自己的显示器就是接缝，照常弹回）且横向速度 ≥ 900 px/s 时让服务挑好友（只在所在一侧就是这面墙或为「都行」的好友里挑，`pickThrowTarget`：点数最多，其次最近拜访，再次先上线的）发 `visit-ask { mode: "thrown" }`。撞墙前收到 `visit-yes` 且是同一次飞行：他穿墙离开，箱子在原地出现再落到地上（不播 `boxIn`）。顺序是：飞行结束时拖拽姿势一起结束（手扔时 main 把姿势留到飞行结束），渲染器一两帧后回 `resume-from-reaction` 才解除 `idlePaused`，所以箱子每 16 ms 再试一次 `startAway`，最多 300 ms，还不行就放弃（`visit-cancel`）；main 等 `wallHit(info, afterWall)` 的 `afterWall(away)` 才调 `startFall()`：箱子到位后是箱子落地，放弃（召回、断线、关网络）时是他自己落地。箱子在位时，迟到的拖拽 `resume-from-reaction` 只恢复光标轮询、不发状态（`pet-interaction-ipc` 的 `isPetAway`），免得 idle 盖掉箱子。`visit-start` 带 `fly { side, vx, vy, y }`（速度绝对值 ≤ 10000，`y` 0–1）；主人那边客人 `fly()` 从主人为他设置的那一侧的外侧边缘（那一侧是自己显示器之间的接缝时换另一条外侧边缘；没有设置时照旧从另一侧边缘）、同样高度旋转着飞进来，落在主人的地面线上，`landDizzy`、`landCheer`，然后照常拜访（飞不了就改用箱子）。没收到就发 `visit-cancel` 照常弹回，迟到的 `visit-yes` 也回 `visit-cancel`；被扔的请求被拒不提示
  - 跨屏玩球：「玩球」发球，每人都在自己的屏幕上。球的窗口是 pet 宽度的 0.3，透明、无边框、`focusable: false`、`skipTaskbar`、`setIgnoreMouseEvents(true)`（Linux 移动后重设），Linux `toolbar`、macOS `panel`、Windows `pop-up-menu` 层级，第一次需要时建、在对方屏幕时隐藏、结束时销毁，一次一个。发球方播 `poke@`（朝外侧边缘），球沿抛物线（`pathTo`，至少高出两端中较高的 60 px）飞出，对方从自己的外侧边缘（每边都按这场球的好友所在一侧选，见下条）、同样相对高度进来，按高度三等分 `catchHigh` / `catchBody` / `catchLow` 接住再 `poke@` 打回。每次触球失误率加 6 个百分点（`0.02 + 0.06 × (n − 1)`，上限 0.7，playful −0.03、shy +0.03）。失误：`catchMiss…`、`grumpy`，球从他身上弹开掉出屏幕底部，另一边 `landCheer`（先停掉自己还在播的 `poke@`）。消息只有 `ball { rally, n, y, speed }` 和 `ball-end { rally, n }`：`n` 是送出那一球的序号，只有在正等着这一球时收到的 `ball-end` 才算失误，其余都是无比分结束。工作、mini、隐藏、DND（每 500 ms 检查 `canPlay`）、答应了拜访请求、屏蔽或移除好友、好友下线、6 s 没回应都无比分结束；球赛没有自己的开关，「接受拜访」不管它。开新球还要 `canStart`（`isPetFreeForIdle()` 且醒着：`idle` 或 `roam`），睡着的 Clawd 回绝发球而不是丢分。拖拽和菜单不结束球赛：空中的球按原路线飞，下一球瞄准他现在的位置。防刷（每个好友分开算，`friends-ball.js` 的 `SERVE_REST_MS` / `SERVES_PER_WINDOW`）：好友发起的一场球不管怎么结束，之后 20 s 内他的发球一律回绝；每个好友 10 分钟内最多受理 6 次发球。回绝就是 `ball-end`（无比分），不开球的窗口、不 `setSocial`、没有气泡。球的飞行时间按帧累计（每帧加上距上一帧的时间，不倒退，最多 250 ms），时钟回拨或调快都不会让球停在空中或跳到终点
  - 好友在哪一侧（alive-1.7.0.18）：每个好友一个只在本机的 `side`（`"left"` / `"right"` / `null` 都行，默认 `null`），说的是对方的屏幕在本机屏幕的哪一侧。存在 `lan-friends.json` 的好友记录里（`friends-store.js` 的 `UPDATABLE`；文件里的非法值读成 `null`，不会因此丢掉好友；重新配对 `rekey` 保留，移除后再邀请回到 `null`），从不发出去，两台电脑各设各的。设置页经 `action({ op: "set-side", id, side })` 写入（不是好友为 `unknown`，`side` 不是这三种为 `bad-side`），`snapshot().friends[i].side` 给设置页。三个用处：扔——`noteThrow` 只从所在一侧等于撞的那面墙或为 `null` 的在线、接受拜访的好友里按 `pickThrowTarget` 挑，没有就照常弹回；球——服务把这场球的好友的 `side` 交给 main 的 `outerSide(prefer)`，`outerSideFor` 在那一侧没有自己的显示器时用它，否则照旧（只有一边是外侧就用那边，两边都是或都不是时用空间大的那边），发球、接球、打回和失误都按这场球的好友问；拜访——`getFriend` 带 `side`，客人窗口 `open({ side })` 站在那一侧；被扔过来时 `fly()` 从 `friends-visit` 的 `outerSide(side)` 给的边缘进来（main 的 `friendsOuterSide`，和球共用 `outerSideFor`：那一侧是外侧就用它，否则另一条外侧边缘；只在设置了一侧时才问），落在飞行结束的地方，所以「站在那一侧」只对箱子拜访成立（`visit-start.fly` 不变）。`null` 时一切和 alive-1.7.0.17 一样；没有新的网络消息，重力本身也没变
- 信任规则：网络来的东西只会变成解析过的 id 和文本。名字经 `cleanName` 清洗（去掉控制字符、所有格式字符 `\p{Cf}`、组合用连接符和韩文填充符；只剩空白、无底字的组合符号或盲文空格时用默认名），只以文本放进页面；装扮只接受本地目录里存在的 id（`normalizeLook`），未知的忽略；颜色 id 只换成本机目录里固定的 CSS filter；从不变成文件、路径、HTML、CSS 或代码。好友只有在对方用新的配对密钥证明持有私钥（第一个封帧打开）之后才写入文件。帽子只接受本地目录里的头饰 id，飞行和球的数字都先检查范围。日志只记消息类型、数量和错误码，不记名字、地址、密钥、验证码或消息内容

### Click Reactions

- 双击 → 左/右戳反应
- 4 连击 → 双手拍反应
- 拖拽 → 持续拖拽反应
- 反应动画期间会暂时 detach 眼球追踪

### Test Result Reactions

- Settings → Pet → Reactions 的“测试结果动画”是独立 opt-in，默认关闭
- Claude Code（包括 Cursor 导入的兼容 hook）的 Bash `PostToolUse` / `PostToolUseFailure` 只在命令以常见测试 runner 开头、且结果可可靠判断时上报 `pass` / `fail`；命令和测试输出不会传给 renderer，server 也只接受这两个来源的结果标签
- `pass` 在 `#pet-particle-layer` 播放一次像素纸屑，`fail` 只对 `#pet-facing-stage` 使用独立 `translate` / `rotate` 抖动，不覆盖 mini 镜像、漫步位移或跨屏 viewport offset
- DND、隐藏桌宠、mini / mini transition、拖拽和 headless 会话都会压住测试结果动画；状态机本身仍照常处理测试事件

## Electron And Platform Notes

- `win.setFocusable(false)`：渲染窗口永不抢焦点
- Windows `hitWin`：原生 activation controller 可用时 Electron 始终 non-focusable；仅在非全屏前台时清除 `WS_EX_NOACTIVATE`，全屏时重新设置。生命周期内的 mouse-activation hook 防止 Chromium 返回 `MA_NOACTIVATEANDEAT`。controller / Koffi 或首次 hook 准备不可用时回退到旧的 Electron focusable 路径，优先保住桌面点击与拖拽，但不承诺全屏防抢焦点
- `win.showInactive()`：显示时不打断用户输入
- 渲染 / 输入窗口都依赖 `backgroundThrottling: false`；unfocused 节流会放大眼球追踪和输入恢复的时序问题
- 路径统一用 `path.join(__dirname, ...)`
- 透明无边框浮窗：`frame: false`, `transparent: true`, `alwaysOnTop: true`
- 使用单实例锁：`app.requestSingleInstanceLock()`
- 位置持久化到 `clawd-prefs.json`
- 多显示器钳制走 `clampToScreen()` + `getNearestWorkArea()`

## Known Limits

- Windows 原生 activation controller 依赖打包目标内的 Koffi；不可用时不调用会扰动前台的 Electron `setFocusable(false)`，而以旧的 focusable 输入窗降级，桌面交互仍可用但全屏点击可能短暂抢前台
- Windows 非全屏态会清除输入窗的 `WS_EX_NOACTIVATE`；点击桌宠可能短暂把 OS 前台归属切到 Clawd，即使 Electron `win.isFocused()` 仍为 false。mouse-activation hook 不消除这项既有的普通桌面限制
- 当前开发环境没有 macOS 手测机；所有 macOS 特定路径都只能做 code review + best-effort 推断，真正行为变化需要额外人工验证
- 启动恢复依赖 `detectRunningClaudeProcesses()` 与后续 hook 事件
- Windows 前台窗口锁通过 ALT trick + `koffi` FFI 绕过，仍有边缘失败可能
- hook 脚本依赖 Node.js
- Windows 终端聚焦依赖 `koffi`；macOS 依赖 `osascript`
- Codex CLI 以 official hooks 为主、JSONL 轮询为 fallback；WebSearch / compaction / abort 等 hook 未覆盖事件仍可能有轮询延迟
- Copilot CLI 自动同步 `<COPILOT_HOME 或 ~/.copilot>/hooks/hooks.json`；`disableAllHooks: true` 时 doctor warning 且不挂 Fix 按钮
- ZCode 自动同步 `~/.zcode/cli/config.json` 的 `hooks.events.*`；显式全局或单项 `enabled:false` 保持不变，doctor warning 且不挂会覆盖用户选择的 Fix 按钮
- Gemini 无权限气泡，除非未来提供兼容的阻塞式审批协议；Cursor 权限走 stdout；Kiro 没有 global hooks；opencode 与 MiMo Code 权限只能走 event hook + bridge
- opencode child / subtask session 只有在 `session.created` 明确带 `event.properties.info.parentID` 时才会被标记为 headless；这类后台 child 不进入 HUD / focus / 多会话 fanout；MiMo Code 与 opencode 同源，child session 行为一致
- 进程存活检测依赖进程名匹配，非标准进程名可能漏检

## Do Not Fix This Again

Language 子菜单底部截断是 Electron 透明窗口 + Windows DWM 的底层兼容问题，不要再尝试通过纯 JS 调整 `alwaysOnTop` 或透明窗策略来修。
