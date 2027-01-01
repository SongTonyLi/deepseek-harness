---
description: "dsh 的交互式终端模式：在你的终端里与 agent（智能体）对话，带流式回复、工具卡片、用键盘浏览对话记录、逐轮次阅读的全屏阅读器、审批、提问、斜杠命令、! 本地命令、@ 引用、附件与会话切换。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-tui-app

[English](README.md) | 中文

## 概述

`dsh-tui-app` 是 dsh 的终端表层：`dsh tui` 在没有浏览器、也没有服务器的情况下运行多轮会话。回复流式显示，工具调用变成可折叠的卡片，审批与提问出现在输入框上方，`/` 共用 Web 命令，`@` 补全引用。`/preset` 默认以 Agent Mode（`ptc`，暴露 `run_code`）启动全新会话，也可保留标准模式的原生编码工具或选用聊天模式的 persona。检视面板走遍对话记录；`Ctrl+G` 将其整屏读出。`/resume`、`/sessions`、`/new`、`/clear`、`/fork`、`/export` 与 `/import-chat` 管理会话，全新会话在未配置覆盖时默认以 `auto` 启动，并沿用 `dsh web` 的模型与工具配置。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

启动会话、输入、就地阅读答案。`dsh tui` 是 `dsh --profile tui` 的别名；命令行上可选的首个提示会在终端就绪后立即提交。

### 启动与恢复

```sh
dsh tui                                   # new session, wait for input
dsh tui "explain this repository"         # new session with a first prompt
dsh tui --resume <session-id>             # continue an earlier session
dsh tui --no-open                         # print sign-in URLs without opening a browser
```

一次退出保存会话之后，应用在 stderr 为当时绑定的根会话打印 `dsh: session <id> saved; resume with: dsh --profile tui --resume <id>`；[退出](#quitting)列出退出时打印的每一行。当 Auto review 存活且未设置 `DSH_PERMISSION_MODE` 与显式 `permission.defaultPreset` 时，全新会话——包括首次启动、`/new` 与 `/clear`——默认以 `auto` 权限预设启动；否则回退到配置或推断的预设（默认为 `workspace-write`）。恢复的会话会在接受输入前先重绘其持久化历史，并沿用该会话上次使用的模型与记录的 agent 预设；日志里还没有请求头或预设选择时则使用启动默认值。在终端内，`/resume` 与 `/sessions` 打开同一个选择器，按从新到旧列出当前会话以外的持久化根会话，并恢复选中的先前会话，`/new` 使用启动默认模型与 Agent Mode（`ptc`）预设开始新的空会话，而 `/clear` 开始新的空会话并保留当前模型和推理强度；先前会话仍留在磁盘上可用 `/resume` 恢复，`/fork` 把当前会话复制到其最后一个完成轮次并作为带有所记录预设的新会话，切割点与浏览器的 fork 相同。切换会释放先前的 Agent 并重绘下一个会话的对话记录。手动切换到 `auto` 会打印一条非阻塞通知，列明解析出的审查模型、额外 token 开销与沙箱模式（不可用时为 `unavailable`）；全新会话的自动 `auto` 初始化不打印该通知。最终轮次失败通知会为已知错误码和 `HTTP_*` 状态附加终端下一步指引，并保持实时重试通知与最终失败分离。

恢复或切换会话后，失败尝试中已保存的文本与推理仍会显示。这些诊断条目不会进入模型历史、添加未执行的工具卡片，也不会计入已提交的 token 总量。

### 屏幕布局

终端宽度至少为 10 列时，主屏幕左右各留一列空白。宽度为 8 或 9 列时，主屏幕占满整行。不足 8 列时，TUI 显示 `↔`，只响应 `Ctrl+C`。加宽终端即可再次看到草稿或已打开的提示。每个可选择列表都以粗体强调色 `❯` 标记当前选中行（启用 `NO_COLOR` 时仍可见），包括选择器与编辑器补全；选择器继续以 `✓` 标记当前生效项，行内激活的标签页与状态分段保留 `[label]`，`▸` / `▾` 仅用于折叠。

页眉在标题生成或设置后以标题命名会话，并在旁边显示 id。对话记录在终端自身的回滚区中增长：你的提示以 `❯` 开头，启用颜色时铺在一条通栏的着色背景带上（附件列在其下），而在已有模型步骤的轮次中被引导或注入的提示以暗色文字铺在更深的背景带上，退到它所加入的轮次之后，assistant 的推理以暗色斜体显示在 `✻ Thinking` 标题之下、Markdown 回复上方，流式期间标题旁的绽放符号随之旋转，每次工具调用是一张卡片，含状态符号（运行中为按工具族混合花朵、绽放与星形（worktree 族改用技术符号）的黄色旋转指示（开启减弱动效或滚过重绘边界后为静态黄色 `●`）、完成为绿色 `◆`、来自终端呈现器的非零 shell 退出或信号为黄色 `◆` 并附 `· exit <n>` 或 `· signal <name>`、工具失败为红色 `✗` 并附 `· failed`、移到后台为强调色 `◇` 并附 `· background`）、粗体青色工具名、以蓝绿色显示的呈现器标题（去掉呈现器重复写出的工具名，因此 `Read src/app.ts` 画成 `read src/app.ts`；shell 卡片取该次调用自身的摘要，绝不取命令，命令只由卡片的 `$` 行绘制一次）、运行中的一行加载标记与已用时间，以及折叠到 `toolPreviewLines` 行的正文。有作业注册表时，运行中的 shell 卡片以三行实时输出尾部取代加载行，读取时不消费 agent 读到的内容，结束后在原处落定为完成卡片。尾部的每一行只占一个终端行，超宽以 `…` 截断，并移除终端控制序列；滚出重绘边界的运行中卡片保留最后的时间与输出，直到结果到达。结束后的 `read` 或搜索卡片折叠为标题加计数，如 `· 42 lines`、`· 3 matches` 或 `· 2 files`（结果被截断时为找到的总数）；shell 卡片在 `+<n> earlier rows` 之下保留输出的末尾；只改动标题所指文件的 diff 卡片省略重复的路径行；相邻的工具卡片之间不留空行。shell 输出以暗色显示，与使用语法着色的命令区分；完整的 JSON 对象或数组结果绘成树，以暗色导引线、青色键、橙色数组下标和按类型着色的标量值取代括号包裹的原始 JSON；调用输入为 JSON 对象或数组时同样绘成树，除非其展示转换器自带行内容；格式错误或混合文本的输出保持不变。卡片在模型开始调用时出现，并逐行向外流出，每行从左到右，无论卡片装着什么，速度都一致：一整行宽的内容需 `toolRevealFrames` 帧，较短的行按比例更短，刚画出的列会从终端背景色亮起到各自的颜色。工具回答后，结果行也以同样方式流出，排在卡片尚未画完的内容之后；调用与结果都不会等待动画。在调用的参数 JSON 闭合之前，卡片的行取自正在流入的参数：文件路径、命令或描述的第一行，各在该参数完整后出现；`content`、`old_string` 或 `new_string` 参数则显示为一行大小，如 `content 3 KB`，并随其文本到达而增长；两者都没有的调用只画加载行。`edit` 或 `write` diff 卡片把每一新增行整行铺满绿色背景、每一删除行整行铺满红色背景，删除的旧行在上、新增的新行在下，并把 `+` 与 `-` 画成各自更亮的颜色，使符号从填充色中读得出来；折行续行只延续填充色，不再画第二个符号；工具应用变更后，已应用的 hunk 取代调用时携带的 diff，并在每行前标出文件行号，新增行与未变行用新文件的行号，删除行用旧文件的行号。失败的卡片在工具于其面向模型的结果之外记录了理由时，以 `reason: <text>` 行收尾，Auto review 拒绝调用时即是如此。当上下文修剪器把较早的工具结果在模型上下文中剪成头部与尾部时，该卡片仍保留工具返回的输出，并由一条暗色通知统计这一轮修剪了多少个结果，如 `pruned 3 tool results to head and tail in the model's context (~12.3k tokens before) · cards keep the full output`；连续修剪的结果共用一条通知，重放的会话会在修剪发生之处绘制它。`subagent` 与 `subagent_*` 卡片折叠时只画一行，行首是同样的状态符号，运行中旋转（减弱动效时为静态黄色 `●`），交给后台的子 agent 为暗色 `◌`，失败为红色 `✗`，移到后台为强调色 `◇`：运行中显示工具名、任务描述，以及调用指定的模型与 `background`；结束后描述变暗，右端标出 `[done]`，交给后台的子 agent 标 `[started]`，移到后台标 `[background]`，失败标 `[failed]`。在被标记的行上按 `Space`，或按 `Ctrl+O`，即可展开完整卡片。非空的系统提示词与每一条注入的上下文——instructions、catalogs、snapshots、notices、relays 与 recalls——绘制为暗色 `⬡` 标题，其下是面向模型文本的前 `contextPreviewLines` 行，快照的每一份贡献具名写在其自身各行上方；空的系统提示词则省略。一次压缩（compaction）——无论来自 `/compact` 还是自动触发——绘制为一个上下文块，其强调色 `⬡` 标题写明来源，以及被替换内容与摘要各自的估算 token 数，如 `context compacted by /compact · ~6.4k → ~0.9k tokens` 或 `context compacted automatically in turn 12 · …`；标题之下，`compressed` 写明摘要替换的条目数与轮次、其中的每条提示（最多五条，每条一行），以及回复、按工具分列的工具结果、上下文块与更早摘要的计数，`preserved` 写明系统提示词以及之后每一轮仍逐字保留的内容；这两部分始终绘出，其下的摘要则像其他上下文块一样折叠到 `contextPreviewLines` 行。检查点消息本身不再重复绘制。日志以错误结束的 `/compact` 尝试会在会话重绘时打印 `/compact failed · <error>`，因为实时运行的命令会自己报告失败；失败的自动尝试不改变任何内容，也不绘制任何内容，与浏览器一致。承载的行数多于其绘制行数的工具卡片或上下文块标出 `+<n> rows`；在被标记的块上按 `Space`，或按 `Ctrl+O`，即可展开。回复中的围栏代码、`read` 卡片的文件行、`edit` 或 `write` diff 卡片的变更行——其中 `+` 新增项标为绿色、`-` 删除项标为红色，符号后的源文本按文件扩展名对应的语言绘制——以及 `!` / `!!` 草稿、用户 shell 的 `$ command` 行（其 `$` 用强调色）与终端工具卡片中的 shell 命令，都使用语法高亮，配色主题由终端自身的背景在明暗之间选定；某种语言的语法会在第一个用到它的代码块出现时才加载，因此该块先以纯文本绘制、随后被重绘为彩色；这里没有对应语法的语言、既不支持 24 位也不支持 256 色的终端，以及 `codeHighlight: false`，都会把每个代码块画成纯文本。标题与列表标记使用橙色，链接与行内代码使用品红色，引用保持暗色。同一条消息中的多个文本块或推理块以一个空行隔开，流式输出期间与提交之后都是如此。每种色相都是 Tokyo Night（Night）配色，当 `COLORTERM` 声明 `truecolor` 或 `24bit` 时按原色精确绘制，否则取 256 色索引中最接近的一色；背景带保留其 256 色灰阶与 diff 底色。`/theme` 让整个屏幕换用其他预设，或换用你为某个角色输入的单一颜色，并在你确认之前先预览每种选择。流式推理、回复文字与工具参数到达时先入队，再按帧（默认约每秒 60 帧）分批绘制，因此一次网络突发会分摊到 `streamPaceFrames` 帧里，而不是一次落下，队列也从不拖慢模型调用。流式回复文字会淡入，而且每个词各走各的时钟：一个词以接近终端背景色的亮度出现，并经 `streamFadeSteps` 次、每次 `streamFadeStepMs` 提亮到它最终稳定的颜色，因此流得更快只会留下更长的一串正在提亮的词，而不会更暗。流式回复中带语法高亮的代码以同样方式淡入，从纯文本起始的亮度级别提亮到每个语法记号自己的颜色。流式推理在同一时长内浮出：以抬高的颜色出现，再退回到稳定时的暗色斜体。工具卡片的每一列则在这段时长内从终端背景色亮起到它稳定时的调色板颜色；从持久化历史重绘的卡片不带流出或淡入，已经稳定下来的文字也不会再被调暗。

对话记录下方依次是 agent 工作时的旋转指示——`thinking`、`writing`、正在运行的工具调用在做什么及其已用时间（如 `Running the API tests · 4s` 或 `Reading src/app.ts · 2s`；shell 调用的说明按原文显示，开头的 `Run` 改写为 `Running`；有提示打开或该行已滚出重绘窗口时，该计时停住）、重试或 `compacting`，各自旁边是它自己的盲文动画：环绕的点、逐行填满的线、绕行的单点、滑动的横条，或沉降又回满的方格——标签单词上带着一道扫过的高亮，并带着当前这次模型调用的实时 `↑` 发送与 `↓` 接收 token，以紧凑的 `k` / `M` / `B` 计数，随数据流入增长，并在提供方的 usage 块到达后落定——任何打开的提示、有消息等待时的带框 follow-ups 列表、本轮 todo 与每个子 agent 一行的 activity board（有行时才绘制；已完成内容划掉，状态符号为绿色（`✓` 已完成）、黄色（`●` 进行中，开启动效时为旋转指示）或暗色（`○` 待处理），todo 最多四行其后 `+<n> more`，每个子 agent 行是其旋转指示或 `✓` / `✗`、任务标签（Agent Teams 的 teammate 为 `<name> · <role>`），以及它自述正在做什么的最后一句话，截成终端的一行，运行中的子 agent 在前，最多三行其后 `+<n> more subagents`，不是焦点区域，在 `turn/end` 与 bind 时消失）、编辑器、子 agent 面板，以及页脚：未聚焦时是一行由两端向内构建的状态栏。编辑器的光标是终端自身的闪烁竖条：应用在启动时请求这一形状，退出时把你的默认形状还回去，而状态栏或面板持有键盘期间完全不绘制光标。模型为紫色，入口按键为品红色；进行中的轮次为黄色，上下文百分比达到 80% 时转为黄色，todo 全部完成后计数转为绿色，其他事实为暗色。模型锚定在左端且永不丢弃——超过 20 列时退回到裸模型名，只有仍然过宽的标签才会被省略号截断——离开编辑器的那两个按键则锚定在右端，写作 `Shift+↑ read · Shift+↓ status`，有 follow-ups 等待时则写作 `Shift+↑ select · Shift+↓ status`，窄到一定程度收缩为 `Shift+↑↓ nav`，不足 40 列时整体丢弃。其后按状态栏顺序排列其他事实：选择设定了推理强度时的该强度、进行中轮次的已用时间、权限预设名、窗口占用 `context <n>%`、`todos <done>/<total>`、来自投影接缝的目标与计划模式标记、待发送附件的数量，以及 workspace 路径（过长时以 `~` 与 `…/` 缩短）。宽度不足时按此顺序丢弃——workspace、推理强度、todos、goal、plan、附件、权限、context——末尾的 `+<n> more` 计数被丢弃的项；模型与进行中的轮次保留到最后。默认推理强度（`effort default`）与 token 用量（会话合计加上进行中的这次调用，以 `last prompt <tokens>` 结尾）只在状态栏持有键盘时显示，且不计入。每次已排定的模型请求重试都会留下一条暗色通知 `model request failed · retrying (2/5) in 4s · RATE_LIMIT: provider busy`，与浏览器标记承载的事实相同；等待期间旋转指示显示同样的文字。

键盘在对话记录中移动时，编辑器正上方停靠着一个带边框的检视面板，边框即模式：它恰好在对话记录持有键盘时绘制。其顶边线带有一个反白的 ` ● READ ` 徽标与当前聚焦小节的标题——该小节在可导航块中的位置、所属轮次，以及这是哪一种小节——例如 `╭ ● READ ─ 3/12 · turn 2 · bash git status · result ─╮`。其下在块含多个部分时，把这些部分绘制成形如 `← 1 call · [2 result] →` 的带编号、会折行的选择行，被持有的标签除强调色外还加上方括号，因此完全无颜色时选择仍然可读；再往下是该小节自身的源文本行，每行左右两侧都由 `│ ` 边框闭合并按窄四列换行，对每一种小节——含系统提示词与注入的上下文——都折叠到 `focusPreviewLines` 行，其下写出 `… <n> more rows · Ctrl+G reads it`。底边线列出对话记录所应答的按键 `↑↓ sections · ←→ parts · Space folds · Ctrl+G reader · Esc input`，随着终端列数减少收缩为 `↑↓ ←→ · Space folds · Esc input`，再收缩为 `Esc input`。

被聚焦的块也会在原地被标记：一条两列宽的标记条，在块的其他行旁为暗色、在被聚焦小节自身的行旁为强调色——若折叠把该小节整个留在了绘出的行之外，强调色便落在那一行折叠标记旁——标记绘制期间该块的内容按窄两列换行。这个标记只能落在 pi-tui 仍以差分方式重绘的行上——也就是它写出的上一帧的最后 `rows` 行，这条边界只会被更高的帧抬高、不会被更矮的帧降低——因为改动其上方的任何一行都会清空终端的回滚区。已经滚过该位置的块不带标记条，检视面板的标题追加 ` · off screen`，其边框线也改画暗色而非强调色，于是边框本身就报告出标记无法画在该块所在之处。淡入中的各行抵达这一边界时，会在写出它们的同一帧内被结算为最终颜色，因此回滚区里不会留下暗色文字。

在任一区域按 `Ctrl+G`、在对话记录的某个小节上按 `Enter`，以及 `/turns`，都会整屏读出对话记录，一次读一个轮次。阅读器并不画在对话记录之上，而是接管终端：它运行在终端的备用屏幕（alternate screen，分页器所用的那块屏幕）上，只要它还开着，对话记录自己的屏幕就被挡在终端之外。因此它不占用对话记录的任何一行，让重绘边界保持原位，在任何终端上都铺满整屏，也不可能把自己的任何一行留在你的回滚缓冲里；关闭它会把对话记录原样恢复成你离开时的样子，期间落地的内容则绘制在其下方。轮次面板滚过首行后，紧凑的着色条会替代顶边线，将当前用户提示合并为一行，并按终端宽度以省略号截断；滚回顶部时恢复 ` ● READER ` 徽标与 `turn <n> of <total>`。在这个固定页眉之下，正在阅读的轮次占据屏幕的大部分，左侧是一列窄的轮次列表，每个正文行都以右边框收口。列表每个轮次一行——正在阅读的轮次带 `❯`、轮次编号、其提示的首行，以及右对齐的标记 `⬡<n>` 注入上下文块数、`✻` 有推理、`¶` 有回复、`◆<n>` 工具调用数——并在正在阅读的那个轮次之下列出它的各小节，`❯` 落在阅读器所持的那一个上，因此任何轮次自己的上下文都只有一步之遥。轮次面板用对话记录自己的符号把该轮次从头到尾滚动读出，相邻两个小节之间隔一空行：提示以 `❯` 开头、铺在着色背景带上，其后是暗色斜体的 `✻ Thinking`、按对话记录的方式渲染 Markdown（标题、强调、行内代码，以及带语法着色的围栏代码）但无序列表符号画成 `•` 的 `¶ Reply`、工具调用的结果符号（完成为绿色 `◆`、非零 shell 退出或信号为黄色 `◆` 并附 `· exit <n>` 或 `· signal <name>`、失败为红色 `✗` 并附 `· failed`、移到后台为强调色 `◇` 并附 `· background`、运行中为黄色 `●` 并附 `· running`）连同粗体青色工具名与蓝绿色的标题、缩进在调用之下的 `⎿ Result`（diff 的 `+ ` 行为绿色、`- ` 行为红色，各铺在着色背景带上；`read` 卡片的文件行带语法着色），以及带注入上下文标签的 `⬡`。顶行所属的小节带强调色，并在每一行带上对话记录走查所用的 `┃` 标记条，无色时也能辨认。背景带由终端报告的背景色混合而成，因此没有报告背景色、或不绘制颜色的终端画出的面板不带背景带。那里的行从不折叠：阅读器正是读取系统提示词、注入快照、长回复或工具结果完整面向模型文本的地方。`Right` 打开被选中的轮次，`Left` 回到轮次列表；在列表中 `Up` / `Down` 每次步进一个小节并跨入相邻的轮次，而 `PageUp` / `PageDown` 步进整个轮次；在轮次面板中它们逐行滚动，而顶行所属的小节就是阅读器关闭后对话记录恢复到的位置。`/` 在按键提示的位置打开一行查询，把轮次列表收窄到提示或文本匹配的轮次，读数写作 `<kept>/<total> turns`；其余时候提示边线在右端报告 `turn 3/12 · row 14/212`，任何宽度都不会丢弃它。列数不足 `readerMinColumns` 时正文一次只画一个面板——轮次列表，或由 `Right` 从中打开的那个轮次——不足 24 列或 8 行时只画一行暗色文字 `terminal too small for the reader (needs 24×8)`，并且只应答 `Esc`、`Ctrl+G` 与 `Ctrl+C`。它每一帧都会重新读取对话记录，只绘制视区内的小节，并在内容、宽度和样式与缓存匹配时复用已有行，因此长轮次在会话运行期间仍能保持响应；流式回复会在其中增长、落地的工具结果会出现、新轮次会加入轮次列表；重新换行时它按正在阅读的小节重新锚定，而不是按行号；审批或提问出现时它在该提示存续期间让位；切换会话会让它随通知 `the transcript changed · reader closed` 一同关闭。

临时按键反馈以一行暗色带框文字浮在视口右上角：`press Esc again to stop turn <n>`、`press Ctrl+C again to quit`——有命令、后台作业或子 agent 在运行时为 `press Ctrl+C again to quit · stops 1 command, 2 background jobs`——与 `nothing in the transcript to read yet`。它以全亮度保持 `toastMs`、随后淡出，不占用对话记录自身的任何一行，也不接管键盘；渲染器已无法重绘视口顶部时，它改为打印进对话记录，从而被保留下来。值得留存的事实则是对话记录中的通知：`stopping the turn…`、`wait for the session switch to finish`、`above the repaint window · opened in the reader` 以及每一条命令结果。

动效不止于流式文本：每种抬亮与浮出都乘着同一个淡入时钟，每种工作动画则乘着同一个旋转时钟。键盘落到对话记录、子 agent 面板或状态栏上时，会把该表层的边框、其徽标与它持有的标记抬亮十二拍（每拍一个 `streamFadeStepMs`）；对话记录走查中的一步把新聚焦的标记条抬亮六拍；状态栏上的一步把所选标签抬亮八拍。活动板上新出现或状态已变的 todo 行，以及变化了的子 agent 行，也在淡入时钟上浮出；重放与 `reducedMotion` 则画出已稳定的活动板。每种工作动画都有八帧，由时钟决定当前画哪一帧，并在周期为 `spinnerMs`（默认 100 ms）的旋转时钟上步进，因此一切旋转中的指示都在同一时刻、以同一速度前进，标签变化也不打乱节拍，而该时钟只在其中之一被绘制时才启动。只有工作时的旋转指示画盲文，其动画随状态而变，因此它从不与卡片的符号重复。运行中的工具卡片与折叠的子 agent 行画该工具族的动画，进行中的 todo 行画规划族的动画。这些动画都把花朵、绽放与星形混在同一组帧里（worktree 族改用技术符号），族与族之间不共用符号，同一族的每一帧也各不相同，因此同一族里相位不同的两个指示在任何时刻都不会画出相同的符号。某个指示开始旋转时若同族已有其他指示在转，它会取一个相位，使它在任何时刻都不与它们画出相同的符号，同族同时旋转的不超过八个时都能做到；超过八个后，它取同族中被持有指示最少的那个相位。标题行已滚动到渲染器可重绘区域之上的卡片自此画出静态的 `●`，而 `reducedMotion` 把它们全部画成静止的——卡片的 `●`、todo 的 `●`，以及不带符号、只剩标签的工作旋转指示——且不启动旋转时钟。阅读器在自己占据的屏幕上一次性完整出现，而它新显示的内容会在淡入时钟上浮出：打开它与显示另一个轮次时浮出整个轮次，在列表中步进到同一轮次的另一个小节时浮出该小节，历时 `streamFadeSteps` 拍；滚动、实时增长与重新换行都不浮出任何内容。任何抬亮都不改变任何东西绘制的行数，而 `reducedMotion`——与 `NO_COLOR`、被禁用的调色板和 `TERM=dumb` 一样——会关闭每一种抬亮与浮出，并且不为它们安排任何重绘。

子 agent 面板在绑定会话之下有常驻的本地子 agent 会话、或列表中带有无法读取的候选者时绘制；外部任务没有本地会话，因此不在面板中出现；启用 Team 模式时，可继续后代也不在面板中出现，改由团队行和 activity board 显示。未聚焦时它是一行摘要，含列出的数量与第一个子会话的关键标签；聚焦时其标题统计所列出的条目，并以它所应答的按键 `↑↓ children · Enter opens · Tab regions · Esc input` 结尾，在容纳不下时收缩为 `↑↓ children · Esc input`，再收缩为 `Esc input`；每一行给出该子会话的选择标记（选中行 `❯`，其余行保留两列空白）、层级缩进、状态符号（`●` 运行中、`✓` 已完成、`✗` 已停止、`○` 空闲或 `⊘` 不可读）、其标签或 id、其模式（`one-shot` 或 `continuable`）、`resident`、其 agent 处于 `running`、最新已结束轮次后为 `completed`、非完成轮次结束后为 `stopped`，还是 `idle`、其已用时间——进行中轮次的用时，否则是已结束轮次的合计——以及其 token 用量，以本进程对该子会话的可见程度与已组合的投影所能提供的为限。最多绘制六行，其下是 `+<n> more · /subagents lists them all`；`/subagents` 把外部任务显示为 `external task · no local session`，并显示其没有本地会话的详情而不打开会话，列表无法解读的候选者绘制为 `unreadable: <reason>`，并显示其原因而不打开会话，读取失败的列表则保留上一次成功读取产生的各行，并在其下写出 `listing failed: <reason>`。面板随其最后一行一同消失。在可读的行上按 `Enter` 或 `Right`，与在可读的 `/subagents` 行上按 `Enter` 一样，会把该子会话作为子 agent 视图打开：终端在已绑定会话的位置绘制子会话——其对话记录、实时流、对话记录走查、检查器、阅读器以及它自己的子 agent 面板——而进入它之前的会话保持打开。常驻的子会话被实时读取，其他子会话则被恢复。条目的详情行作为通知打印在 `subagent <label> · Ctrl+P or /parent returns to session <id>` 之下，页眉以 `◆ subagent view ›`（每进入一层一个 `›`）与 `· Ctrl+P returns` 结尾，只要视图打开，输入框正上方就有一条着色行写着 `◆ subagent view · main › <label> · Ctrl+P back to <parent>`，无论对话记录滚动到哪里，`Ctrl+P` 或 `/parent` 返回上一层，并按父会话此刻的日志重绘它。`one-shot` 子会话以只读方式打开：其横幅以 `◆ subagent view · one-shot, read-only` 开头，在其中输入的提示词或 `!` 行会被通知拒绝并留在编辑器中，`Esc` 不会停止它的轮次，而 `/parent` 等命令仍可运行；`continuable` 子会话则像任何会话一样接受提示词与停止。只要这条链中任一会话正在运行轮次或后台任务，`/new`、`/clear`、`/resume`、`/sessions` 与 `/fork` 都会拒绝（释放会话会结束它的后台任务），否则它们会随所离开的会话释放每一个视图；退出会释放每一个视图并保存根会话。

启用 Team 模式时，标准 subagent 目录中的可继续后代提供 teammate 行，共享任务板提供任务。相对于根的名称标识 teammate，目录标签描述其工作；较早的无名条目使用标签作为名称。当前状态不维护独立的 Team 名册。存活成员显示当前选中的模型，冷成员不显示模型。团队面板在绑定会话有 teammate，或有一条状态不是 `deleted` 的共享任务时，是一行不占键盘的摘要 `✦ team · <n> teammates · working: <name>, <name> · tasks <completed>/<total> done · /team-play`，除强调色的 `✦` 外均为暗色；只有 lead、且没有这类任务时，面板不挂载。有 teammate 运行且未开启减弱动效时，`✦` 随 spinner tick 播放委派动画。计数不含 lead，`working:` 列出正在运行的 teammate 名字，没有 teammate 运行时省略，任务计数不含已删除任务。该行宽于终端时，先把末尾的名字折成 `+<n>`，再改为 `<n> working`，最后以 `…` 截断。它是团队唯一的摘要：可继续后代不作为子 agent 面板的行，也不计入其计数；teammate 在 activity board 上的行显示为 `<name> · <role>`，其中 lead 的角色是 `orchestrator`，子级的角色是其描述；没有描述时是 `teammate`。teammate 的会话视图在页头和输入框上方那一行以 `teammate <name> · <role>` 为标题（角色截为 28 列），而不是 `subagent view`。`/team-panel off` 隐藏该行，`/team-panel on` 强制显示，既没有 teammate 也没有共享任务时绘制 `✦ team · no teammates or shared tasks yet`，单独的 `/team-panel` 在这两种选择之间切换。`/team on` 和 `/team off` 保存根 Session 的 Team 选择，不停止子级或删除任务；后代共享该选择，不能修改它。`/team` 列出每一名成员和每一条未删除的共享任务；在 `running` 或 `inactive` 的 teammate 上按 `Enter` 会把该会话作为可继续的会话视图打开，lead 或任务则打开详情页。`/team-tools` 打印 Agent Teams 插件当前限定在本 agent 上的工具，每条带上插件给出的描述，并略去没有该插件时就已经可见的工具。插件新增或移除的工具，下一次 `/team-tools` 就会反映出来，终端本身不必改动。`/team` 的详情页也会打印插件加在成员或任务上的字符串、数字和布尔字段。`/team-play` 列出这些限定工具的调用、收到的团队消息，以及 `team/` 事件所记录的往来。没有该服务时，每条命令提示 `Agent Teams are not enabled in this composition`，面板保持不挂载；会话的 Team 模式关闭时提示 `this session is not on a team`。

`/btw` 在屏幕上的会话之上打开一个临时的旁路 agent 视图，让用户在该会话的 agent 继续工作时提问。旁路 agent 是一个新的 Agent，以该会话迄今记录的全部事件为种子，包括尚未结束的轮次：仍在等待结果的工具调用会得到分叉产生的错误结果，仍在流式输出的回复文本不包含在内。该会话仍在排队的输入，无论是提示还是下一步上下文，都留给该会话的 agent，不会带进旁路 agent。它使用该会话最后记录的模型（否则使用其当前选择），并且只能读取：它的会话运行在 `read-only` 沙箱模式与 `never` 审批策略下，因此写入会失败且无法获批；它只看得到 `btwTools` 中列出的工具，以及在命令执行器会约束命令时 `btwSandboxedTools` 中的命令工具。其他工具对它隐藏，被调用时也会被拒绝。它运行自己的轮次：`/btw` 之后的问题是它的第一条提示，它在屏幕上时输入的每一行都交给它，`/btw <question>` 也一样。该视图的绘制方式与子 agent 视图相同：页眉以 `◆ btw side agent · Ctrl+P ends it and returns` 结尾，输入框上方的着色行写着 `◆ btw side agent · main › btw · Ctrl+P back to main`，对话记录从空开始，而不是重复继承来的对话。`Ctrl+P` 或 `/parent` 结束旁路 agent（取消它正在运行的轮次），并在 `btw ended · back in session <id>` 之下重绘打开它之前的会话。工作中的会话只被读取：不向其日志追加任何内容，不触碰其收件箱，其子 agent 面板、`/subagents` 与面向模型的子 agent 列表都不显示旁路 agent，旁路 agent 也不能给它发消息。被任一视图挡在后面的会话发起的审批或提问，会在 `session <id>, behind this view, asks:` 之后显示在屏幕上，而不是被拒绝。

### 按键与命令

对话记录、编辑器、子 agent 面板与状态栏构成垂直方向键走查：在最新小节上按 `Down`、在子 agent 面板第一行上按 `Up`、在没有绘制子 agent 面板时于状态栏上按 `Up`，都会落到光标处。follow-ups 列表位于输入框上方；绘制该列表时，`Shift+Up` 会进入它，它也加入 `Tab` 走查。activity board 位于 follow-ups 与输入之间，不是焦点区域。编辑器以外的区域持有键盘时，`Tab` 与 `Shift+Tab` 走遍已绘制的各区域，并在两端环绕；在编辑器中，`Tab` 采用给出的补全，`Shift+Tab` 打开推理强度选择器。在其中任何一个区域按下可打印键都会回到编辑器并在那里输入，因此在阅读时开始写的句子会落在它所指向的地方；对话记录中的 `Space` 是唯一的例外，它折叠被标记的工具卡片或上下文块。`Ctrl+G`、`Ctrl+O`、`Ctrl+B`、`Ctrl+T`、`Ctrl+P` 与 `Ctrl+L` 在这些区域中含义完全相同，而 `Ctrl+C` 与 `Ctrl+D` 会先把键盘交还编辑器再行动。提示与阅读器则各自持有整条按键流，并以交还键盘的方式应答 `Ctrl+C`。

屏幕上写出的每个按键都画成一枚徽标，以强调色的斜体与周围文字区分开：出现在状态栏、各区域的按键提示、选择器与提示、临时提示行、检查器的折叠标记、通知、`/help` 与阅读器中。设置 `mouse: true` 后，左键点击一枚徽标就按下该键，与键入它完全相同：点击状态栏中的 `Shift+↓` 会走到状态栏，点击已布防的停止提示行中的 `Esc` 会停止轮次，`↑↓` 这类成对箭头中的每个箭头各自按下自己的键。左键点击工具卡片的 `+<n> rows` 行，或点击折叠的 `read` 或搜索卡片，即展开该卡片；起始位置在重绘窗口之上的卡片改为在阅读器中打开。开启它会打开终端的鼠标报告：滚轮在最新小节打开全屏阅读器并向上或向下滚动，但审批或提问打开期间不响应滚轮。滚轮与普通的点击拖动交给应用，而不再滚动终端的回滚缓冲区或选择文本；大多数终端在按住 `Shift`（iTerm2 中为 `Option`）时仍可滚动与选择。

编辑器以强调色显示开头的 `/command`，参数保持普通文本；`NO_COLOR` 会禁用此样式。

编辑器持有键盘时：

| 按键 | 效果 |
|---|---|
| `Enter` | 发送编辑器文本；轮次进行中时它在编辑器上方的带框 follow-ups 列表中等待下一轮次，直到循环领取它后才进入对话 |
| `!command` / `!!command` | 在本终端运行；`!` 会作为下一步上下文供下一条提示阅读，`!!` 只留在本地 |
| `Shift+Enter` | 插入换行 |
| `Ctrl+S` | 轮次进行中时，把编辑器文本引导（steer）进当前轮次的下一步 |
| `Up` / `Down` | 调出先前的提示；有 follow-ups 等待时，在空输入上按 `Up` 会把最新的 follow-up 从队列移入编辑器，与 follow-ups 面板中的 `E` 是同一种修订 |
| `Shift+Left` / `Shift+Right` | 用 pi-tui 的编辑器导航向左 / 右移动一个词；在 `I want to do` 末尾按 `Shift+Left` 会落在 `do` 之前 |
| `Tab` | 采用编辑器给出的补全 |
| `Shift+Tab` | 打开当前模型的推理强度选择器，从下一次请求生效；与空参数 `/effort` 打开的是同一个选择器 |
| `Shift+Up` | 有提示等待时把焦点放到 follow-ups 列表第一行，否则放到对话记录上、停在走查上次停下的小节；首次进入以及切换会话后的首次进入停在最新小节 |
| `Shift+Down` | 在子 agent 面板已绘制时放到其第一行，再否则放到状态栏 |
| `Ctrl+G` | 整屏读出对话记录，停在其最新小节 |
| `Ctrl+O` | 展开或折叠所有工具卡片与上下文行 |
| `Ctrl+T` | 打开 todos 页面，与 `/todos` 打开的是同一个页面；在该页面上按下则关闭它 |
| `Ctrl+B` | 轮次运行期间，把它正在运行的工具调用移为后台作业，让 agent 继续工作；轮次之外由编辑器把光标左移 |
| `Ctrl+P` | 从子 agent 视图返回进入它之前的会话，或结束 `/btw` 旁路 agent，与 `/parent` 相同 |
| `Ctrl+L` | 从头重绘整个屏幕 |
| `?` | 输入为空时列出命令与按键，与 `/help` 相同；在草稿中则作为文字输入 |
| `Esc` | 取消正在运行的 `!` 或 `/compact`；在没有轮次进行且草稿以 `!` 开头时清空编辑器；否则装填停止，该提示仍在屏幕上时再按一次会停止正在进行的轮次 |
| `Ctrl+C` | 清空编辑器并装填退出；`press Ctrl+C again to quit` 这一行仍在屏幕上时再按一次即退出 |
| `Ctrl+D` | 编辑器为空时退出 |

仅仅交还了键盘的 `Esc`——离开某个区域、关闭页面、选择器或阅读器——会打开一个 750 ms 的窗口，其间到达编辑器的 `Esc` 完全不做任何事，因此习惯性的连按停不掉任何轮次。没有轮次进行时，`Esc` 在补全列表打开时关闭它，清空以 `!` 开头的草稿，其余情况保持沉默。尚无可读内容的会话对 `Shift+Up`（没有 follow-up 等待时）与 `Ctrl+G` 回以 `nothing in the transcript to read yet`，并把键盘留在编辑器。

follow-ups 面板持有键盘时：

| 按键 | 效果 |
|---|---|
| `Up` / `Down`、`Home` / `End` | 选择一条待处理 follow-up |
| `Enter` | 从队列移除所选 follow-up，并把它引导进最近的步骤，同时唤醒 Agent |
| `S` | 与 `Enter` 相同的引导 |
| `I` | 把所选 follow-up 移到下一步骤的注入队列，但不唤醒 Agent |
| `E` | 从队列移除所选 follow-up 并放入编辑器；`Enter` 发送修订内容，`Ctrl+C` 把原提示恢复到下一轮次队列 |
| `Tab` / `Shift+Tab` | 下一个 / 上一个已绘制区域 |
| `Esc` | 取消并返回输入框 |
| 任何其他可打印键 | 返回输入框并在光标处输入该字符 |

对话记录持有键盘时：

| 按键 | 效果 |
|---|---|
| `Up` / `Down` | 上一个 / 下一个小节；在最新小节上按 `Down` 落到编辑器 |
| `Shift+Up` / `Shift+Down` | 上一个 / 下一个块，停在该块的第一个小节 |
| `PageUp` / `PageDown` | 上一个 / 下一个轮次，停在该轮次的第一个小节 |
| `Home` / `End` | 最早 / 最新的小节 |
| `Left` / `Right` | 被持有块的上一个 / 下一个部分，到该块两端即停 |
| `Shift+Left` / `Shift+Right` | 被持有块的第一个 / 最后一个部分 |
| `Space` | 折叠或展开被标记的工具卡片或上下文块；渲染器已无法重写的块改为在阅读器中打开，并附上通知 `above the repaint window · opened in the reader` |
| `Enter` | 整屏读出该小节 |
| `Tab` / `Shift+Tab` | 已绘制区域中的下一个 / 上一个 |
| `Esc` | 回到编辑器 |
| 其他任何可打印键 | 回到编辑器，并把该字符输入到光标处 |

走查按阅读顺序覆盖每一个小节——系统提示词、注入的上下文（快照的每一份贡献各自作为一部分）、一条消息的推理与回复、一次工具调用的调用与结果，以及你的提示，轮次结束通知与打印出的报告会被跳过。各部分承载的是块自身的源文本，因此一条回复读到的是模型写下的 Markdown，而不是其上方绘制出的渲染结果。一条先流出推理再调用工具的消息在可见文本到来之前只暴露推理小节，因此走查不会落在空白回复上。切换会话会把键盘放回编辑器，并忘掉走查停下的小节。

子 agent 面板持有键盘时：

| 按键 | 效果 |
|---|---|
| `Up` / `Down` | 上一行 / 下一行；在第一行按 `Up` 落到编辑器，在最后一行按 `Down` 到达状态栏 |
| `Shift+Up` / `Shift+Down`、`Home` / `End`、`PageUp` / `PageDown` | 第一行 / 最后一行 |
| `Enter`、`Right` | 把该子会话作为子 agent 视图打开；`Ctrl+P` 返回本会话 |
| `Tab` / `Shift+Tab` | 已绘制区域中的下一个 / 上一个 |
| `Esc` | 回到编辑器 |
| 任何可打印键 | 回到编辑器，并把该字符输入到光标处 |

面板的最后一行离开时，它也会把键盘交还编辑器。

状态栏持有键盘时：

| 按键 | 效果 |
|---|---|
| `Left` / `Right` | 上一个 / 下一个分段，并在两端环绕 |
| `Shift+Left` / `Shift+Right`、`Home` / `End`、`PageUp` / `PageDown` | 第一个 / 最后一个分段 |
| `Shift+Up` / `Shift+Down` | 对话记录上走查停下的那个小节，以及状态栏自身的第一个分段 |
| `Up` | 面板已绘制时到达其最后一行，否则到达编辑器 |
| `Enter` | 打开所选分段且状态栏保持键盘 |
| `Tab` / `Shift+Tab` | 已绘制区域中的下一个 / 上一个 |
| `Esc` | 回到编辑器 |
| 任何可打印键 | 回到编辑器，并把该字符输入到光标处 |

阅读器打开时：

| 按键 | 效果 |
|---|---|
| `Up` / `Down`、`k` / `j` | 在轮次列表中是上一个 / 下一个小节，并跨入相邻的轮次；在轮次面板中是上滚 / 下滚一行 |
| `PageUp` / `PageDown` | 上一个 / 下一个轮次，或翻一页行并重叠一行 |
| `Space` / `b` | 在轮次面板中向下 / 向上翻一页行并重叠一行 |
| `[` / `]` | 在轮次列表或轮次面板中切到上一个 / 下一个轮次 |
| `Home` / `End`、`g` / `G` | 整个对话的第一个 / 最后一个小节，或该轮次的第一行 / 最后一行 |
| `Right`、`Tab`、`Enter` | 从轮次列表进入旁边的那个轮次 |
| `Left`、`Tab`、`Shift+Tab` | 从轮次面板回到轮次列表 |
| `/` | 在轮次列表中打开轮次过滤：可打印键扩展查询，`Backspace` 删除一个字符，`Ctrl+U` 清空，`Enter` 保留收窄后的列表并关闭该行，`Esc` 先清空非空查询、再关闭该行 |
| `Esc`、`q` | 关闭阅读器，并回到对话记录上最后阅读的那个小节；查询行打开时，`Esc` 先清空非空查询、再关闭该行，`q` 则扩展查询 |
| `Ctrl+G`、`Ctrl+C` | 关闭阅读器并回到编辑器 |

到达阅读器的其他每个按键都被消费，而关闭它同样打开那 750 ms 的交接窗口，因此连按多少次 `Esc` 都到不了编辑器的停止。

每个聚焦的分段都在第二行展开其最重要的事实。除 `todo` 之外，`Enter` 把这些事实打印到对话记录，并指出改变它们的方式：模型分段指出 `/model`，推理强度分段指出 `Shift+Tab` 与 `/effort` 共用的选择器，权限分段指出其预设以及 `/permission` 选择器；`turn` 分段——绘制在推理强度与权限分段之间、形如 `turn <elapsed>`，且只在轮次进行时出现——给出轮次编号、其开始时间、已用时间与排队消息数量；用量、上下文、目标与计划分段打印 `/status` 报告中对应的小节，workspace 分段显示完整的实时路径（worktree 移动可能改变它），附件分段列出待发送的附件。`todo` 分段展开按状态统计的计数以及正在进行的条目（若无正在进行的条目则为下一条待办），`Enter` 打开 todos 页面，与 `/todos` 打开的是同一个页面。

在编辑器开头输入 `/` 会补全终端自身的命令与共享注册表的命令；任意位置的 `@` 补全引用。非空的 `!command` 或 `!!command` 行经 `ctx.shell` 在会话的实时目录以 `danger-full-access` 运行；草稿与对话记录中的 `$ command` 行使用语法高亮，暗色输出或 JSON 树画在该行之下。`!` 会注入一条插件通知供下一步领取；`!!` 不会。单独的 `!` 仍是普通提示。草稿以 `!` 开头时，编辑器边框改为警告色。

| 命令 | 效果 |
|---|---|
| `/help` | 按组列出全部命令，每条一行、超宽以 `…` 截断——Conversation、Sessions、Model and permissions、Work and team、Setup and files，插件命令归入 Other——其后是每个焦点状态所应答的按键；输入为空时按 `?` 效果相同。`/help <command>` 打印该命令的输入提示与完整说明，`/help keys` 只打印按键 |
| `/model` | 为下一次请求选择模型（输入即可过滤行），若模型声明多于一种推理强度则接着选择强度；当前生效的行标出其推理强度，选择把推理强度交给模型时标为 `effort default`。`/model <provider>/<model>` 直接选择，`/model save` 把当前选择存为默认，在模型列表中按 `Ctrl+S` 则把高亮的模型存为下次启动的默认而不关闭列表：当前生效的行连同其推理强度一起保存，其他行不带推理强度保存。每条保存通知都写明所存的推理强度 |
| `/effort [id]` | 不带参数时为下一次请求打开当前模型的推理强度选择器，与编辑器中的 `Shift+Tab` 打开的是同一个；id 直接选择，`/effort default` 恢复提供方默认值 |
| `/preset [id]` | 不带参数时打开标准与聊天预设选择器；id 通过 `agentPresets.select` 直接选择。只有在所记录预设尚未开始轮次时才可选择，轮次运行期间会被拒绝。标准模式保留编码工具，并要求模型简短汇报进度；聊天模式使用中文 DeepSeek persona 与 latest-reminder，不加入工作目录上下文，并在执行器上只允许 `web_search` 与 `web_fetch`，包括直接调用与之后注册的工具 |
| `/permission [preset]` | 不带参数时打开权限预设选择器；preset 直接选择。随附 profile 包含实验性 Auto review，并在未配置 `DSH_PERMISSION_MODE` 与 `permission.defaultPreset` 且未停用 Auto review 时默认以 `auto` 启动全新会话；`/permission auto` 也会显式选中它，在 Apple container 后端上它保留容器（`workspace-write`），而不是切换到完全访问 |
| `/sandbox [container\|local]` | 已组合 Apple container 提供方时，打开带有实时访问预览的后端选择器；带参数时通过共享命令直接切换。选择器标记当前后端，隐藏不可用的容器选项并说明原因，显示 workspace、读写限制，以及 `danger-full-access` 绕过任一后端时的警告。`Enter` 应用，`Esc` 保留当前后端。文件策略与审批设置不变；使用 `/permission` 控制它们，但仍处于完全访问的 Auto 会话除外：选择器把容器预览为受限，因为 Auto 会从下一次调用起把自己限制在容器内 |
| `/search [deepseek\|openrouter [model]]` | 不带参数时打开网页搜索路由选择器；`deepseek` 恢复默认路由，`openrouter` 通过 OpenRouter 路由 `web_search`，使用 `OPENROUTER_API_KEY` 与所输入的模型（默认：`/model` 所选模型属于 OpenRouter 时使用该模型，否则为 `deepseek/deepseek-v4-flash-0731`）。默认 DeepSeek 搜索 API 支持文字和图片，可能按次收费。OpenRouter 通过 Messages 仅搜索文字。若未通过配置或 `DSH_WEB_SEARCH_PROVIDER` 指定提供方，启动时会恢复已保存的 OpenRouter 端点、密钥引用和模型组合；无法恢复时（例如更高层配置设置了 `web`，或已保存明文密钥），终端照常启动并给出提示。`/search` 拒绝将 `web-search-deepseek.apiKey` 中的明文密钥发送到其他端点；可用 `/settings reset web-search-deepseek` 清除。重置搜索不会改变网页抓取设置 |
| `/resume` | 打开与 `/sessions` 相同的持久化会话选择器，并恢复选中的先前会话 |
| `/sessions` | 打开持久化会话选择器，并切换到选中的会话 |
| `/delete` | 选择非活动会话，核对标题和 ID 后确认永久删除该会话及其子代理会话和旁支对话。默认取消，不删除独立分支 |
| `/new` | 开始新会话 |
| `/clear` | 开始一个空上下文的新会话；先前会话仍留在磁盘上，可用 `/resume` 恢复 |
| `/fork [turn]` | 在本会话最后一个已保存的完成轮次处 fork，或在指定且已保存的第 `turn` 轮之后 fork |
| `/title <text>` | 重命名本会话；单独使用时显示当前标题 |
| `/attach <path>` | 把图片或文件附加到下一条提示，或附加到接受附件的共享命令；`/attach` 列出，`/attach clear` 丢弃 |
| `/queue` | 显示为下一轮次与下一步排队的消息；`/queue resume` 无需新提示词即按排队内容发送它们，`/queue clear` 丢弃它们，编辑器上方的对应行也随之消失 |
| `/retry` | 不添加新提示，继续符合条件的失败轮次；待处理的人类输入或正在进行的工作会阻止提交，暂存附件保持待发送 |
| `/skills` | 列出当前 agent 和工作目录可用的技能，包括全局技能 |
| `/signin` | 通过提供方的通知与提示登录；`/signin <key>` 跳过选择器 |
| `/login` | 用提供方订阅登录（隐藏仅收集密钥的登录）；`/login <key>` 跳过选择器 |
| `/export [dir]` | 把本会话的日志 ZIP（含子会话与附件）写入 `dir`，默认 workspace |
| `/import-chat <path>` | 从本地文件把 DeepSeek 会话导出 ZIP 导入本会话记录目录所属的工作区（Workspace）；结果统计导入的会话数，逐条列出被跳过的会话及原因，并统计因导入上限而未纳入的较早会话，这些会话可通过 `/resume` 打开 |
| `/status` | 上下文窗口用量与构成、含缓存命中的 token 总计、会话统计、todo、目标、计划模式与权限 |
| `/context` | 上下文窗口此刻的用法：200 个单元格的网格，旁边是模型、占用，以及系统提示词、工具定义、指令文件、技能、其他注入上下文与消息的估算 token，最后是剩余空间。每个类别以自己的色相绘制单元格——系统提示词蓝色、工具青色、指令橙色、技能黄色、其他上下文绿色、消息品红色。保存最新一轮新增 token 的单元格是热区，以粗体绘制，并在 `▲ hot` 行计数。终端运行动效时，网格在打开时逐格填充，一道亮带扫过热区；轮次进行期间，报告每四分之一秒重新读取用量、标记为 `live`，并让第一个空闲单元格闪烁。当没有轮次进行且打开动画结束、另一个 `/context` 打开、会话切换，或它离开重绘窗口时，报告定格。减弱动效时只绘制定格后的报告 |
| `/todos` | 在独立屏幕上打开 todos 页面：共享任务及其负责人与子任务，以及本 agent 的 todo 列表，每项标为 delivered、in progress、stuck、deferred 或 pending；`Enter` 打开任务负责人的会话，`Esc` 关闭 |
| `/outline` | 本会话各轮次及其提示与回复预览 |
| `/deliverables` | agent 交付的文件，按轮次分组 |
| `/changes [turn]` | 浏览最近一轮（或第 `turn` 轮）改动的文件及其行数；`Enter` 打开某个文件从轮次开始到结束的对比 |
| `/subagents` | 浏览本会话之下的本地子 agent 会话和外部任务记录；`Enter` 把可读的会话作为子 agent 视图打开，对外部或无法读取的行则显示详情 |
| `/team-play` | 在独立画面打开团队室：每名成员及其角色和此刻在做的事、带负责人与阻塞项的共享任务，以及成员之间的消息。`↑` `↓` 选择成员，`Enter` 像 `/team` 一样打开该 teammate 的会话，`f` 把消息收窄到所选成员，`PgUp` `PgDn` 滚动消息，`Esc` 或 `q` 关闭团队室。子 agent 视图仍是 `/subagents` |
| `/team` | 浏览可继续 subagent 与共享任务；`Enter` 打开 running 或 inactive 的 teammate 会话，lead 或任务则打开详情。`/team on` 和 `/team off` 保存根 Session 的 Team 模式 |
| `/team-tools` | 列出 Agent Teams 插件当前提供给本 agent 的工具，并带上每个工具的描述 |
| `/team-panel` | 显示或隐藏团队摘要（`/team-panel`、`/team-panel on`、`/team-panel off`） |
| `/parent` | 从子 agent 视图返回进入它之前的会话，或结束 `/btw` 旁路 agent，与 `Ctrl+P` 相同 |
| `/jobs` | 浏览本会话的后台作业，即用 `Ctrl+B` 移走的调用与 agent 启动的作业，附带状态与耗时；`Enter` 显示一个作业的状态与输出末尾，`Ctrl+K` 停止高亮的作业 |
| `/settings [ns [path value]]` | 列出命名空间、显示某一个或设置某个字段；`/settings reset <ns>` 恢复默认 |
| `/theme [preset]` | 打开主题选择器，按 `↑` 或 `↓` 预览主题。请选择与终端背景明暗相符的预设。按 `Ctrl+E` 可为正在预览的预设输入 `#rrggbb` 覆盖值，包括提示与 diff 的背景色。按 `Enter` 保存到 `theme` 设置供下次启动使用，按 `Esc` 恢复原主题。也可输入预设 id 直接选择，例如 `/theme nord` 或 `/theme catppuccin-latte` |
| `/plugins`（别名 `/plugin`） | 在 profile 的插件管理器之上打开可选择的选择器：组合包列表与插件列表（`Tab` 切换），每行带开关框，列表下方说明高亮行提供什么、切换它会做什么；`Space` 或 `Enter` 开启或关闭并保存该选择，被锁定的行会说明为何不能更改，关闭时打印每条确认。没有插件管理器时列出已组合的插件。`/plugins list` 打印该列表，`/plugins bundles` 列出 profile 的组合包，`/plugins enable <id>` 与 `/plugins disable <id>` 切换某个插件条目或组合包，`/plugins add <spec>` 安装组合包，`/plugins remove <name>` 移除组合包 |
| `/tools` | 像 `Ctrl+O` 一样展开或折叠所有工具卡片与上下文行 |
| `/turns` | 像 `Ctrl+G` 一样整屏读出对话记录，各轮次并排 |
| `/btw <question>` | 打开一个带有本会话上下文的临时旁路 agent 并向它提问；它可以使用只读工具，本会话继续工作且看不到它，`Ctrl+P` 结束它。在旁路 agent 中，`/btw <question>` 向它再提一个问题 |
| `/quit`、`/exit` | 保存会话并退出 |

TUI profile 默认开启 Team 模式。Team 模式开启时，标题行以 `· ✦ team · /team-play · /help` 结尾。

TUI 在 `subagent` 与 `subagent_fork` 上均公开可选的 `provider`、`model` 和 `reasoning_effort` 字段，并通过 `list_subagent_models` 发现 Session 策略允许的路由。省略这些字段会继承 lead 的模型。显式 fork 路由记录在继承历史之后；更换路由可能使父级缓存前缀无法复用。

`/team-play` 在备用屏幕上打开团队室。第一行是 `team play · <n> teammates · <n> working · tasks <done>/<total> done`，第二行是按键图例，或 `Enter` 没有打开任何会话的原因。Members 区先列 lead，再列每名 teammate，每行有状态字形、名称、角色和此刻在做的事。running 的成员除非开启减弱动效，否则随旋转指示 tick 转动，inactive 成员画 `○`。角色对 lead 是 `orchestrator`，对可继续后代是 `teammate`。当前工作是该成员负责的进行中任务的主题，否则是它最近叙述的最后一句，再否则是它的状态。Tasks 区把每条未删除的任务列为 `#<id> <glyph> <subject>`、负责人或 `unowned`，仍有阻塞项时再加 `blocked by #<id>`。Messages 区把绑定会话记录的往来列为 `<from> → <to>  <kind>: <text>`，旧的在前，最新的在底部：每次创建只列一次并附带其分派内容，每次任务状态或负责人变化，本会话发出或收到的每条消息，以及记录过团队邮件的旧团队日志中的每条消息，发送方和接收方都通过 subagent 目录解析。成员与任务超过八行时折叠为 `+<n> more`，成员列表让所选成员保持在视野内，消息占用剩余的行。没有 teammate 的团队显示 lead 和 `No teammates yet — ask for work that splits into independent parts and the lead will delegate it.`。`team/` 事件、子 agent 事件或叙述到来时团队室重绘，只有成员在运行时才推进旋转指示。`/subagents` 仍然打开一份对话记录。

`/todos` 在备用屏幕上打开 todos 页面，它是团队室在分工维度上的对应页面。第一行是 `todos · <delivered>/<total> delivered`，后接非零的 in progress、stuck 与 deferred 计数；第二行是按键图例，或 `Enter` 没有打开任何会话的原因。左栏是一棵树：每条未删除的共享任务列为 `#<id> <subject>`，随后是本 agent 自己的 todo 列表，作为一个分支，以它在名册中的名称为标题（没有团队时为 `agent`）。进行中的任务在其负责人的 Agent 于本进程中存活时，把负责人当前的 todo 列表列为子任务；同时负责多条进行中任务的负责人，只把列表放在它最后认领的那条任务下。每行以状态开头：`✓` delivered（已完成的任务或 todo）、`◐` in progress（由轮次正在运行的负责人推进）、`⊘` stuck（有未完成阻塞项的待办任务，或负责人启动失败或没有运行中轮次的进行中任务）、`◌` deferred（被负责人交还或被重新打开的任务，或在能推进它的轮次结束后仍未完成的条目）以及 `○` pending。计数覆盖共享任务与本 agent 自己的 todo。右栏详述所选行：标题、`owner  <name> · <role> · <status>` 或 `unowned`、状态及其原因、子任务、它等待和阻塞的任务、写入范围、负责人最近的叙述、任务描述；对于本 agent 自己的 todo，还给出它首次写入的轮次与状态最后改变的轮次。窄于 72 列时两栏上下堆叠，树在分隔线之上。`↑` `↓`（或 `k` `j`）移动，`→` 展开分支或进入分支，`←` 折叠或退出分支，`g` 与 `G` 跳到第一行和最后一行，`PgUp` `PgDn` 滚动详情，`Enter` 像 `/team` 一样打开任务负责人的会话，或说明为何无法打开，`Esc`、`q`、`Ctrl+C` 或 `Ctrl+T` 关闭页面。进行中与 stuck 的任务以及 agent 自己的分支初始为展开状态。动效开启时，页面打开时各行自上而下出现，展开的分支逐一显示其子任务，状态改变的行会提亮几步，进行中的行会转动；减弱动效、禁用调色板、`NO_COLOR` 与 `TERM=dumb` 直接画出静止的页面。页面在 todo 写入、`team/` 事件或子 agent 事件到来时重绘；没有任何 todo 和共享任务时，`/todos` 打印 `no todos yet` 而不打开页面。

其他每条 `/name` 行都交给共享命令注册表，因此 `/compact`、`/goal` 与插件命令的行为和浏览器中一致。`/compact` 在轮次之间运行：有轮次正在进行时，它打印 `/compact runs between turns: let this turn finish, or stop it (Esc twice)`。运行期间，工作旋转指示显示 `compacting context · Esc cancels`，`Esc` 会取消它并给出通知 `/compact cancelled`，其间提交的提示在 follow-ups 列表中等待并提示 `queued: the prompt starts once compaction finishes`，切换会话也会等它结束；它落地的压缩块就是其结果，因此不再打印它自己的成功文本。运行中的轮次里发生的自动压缩，会把该轮次的旋转指示标为 `compacting`，直到下一次模型调用开始。

终端打开的每个选择器——`/model` 的模型列表与推理强度列表、空参数 `/effort` 与编辑器 `Shift+Tab` 共用的当前模型推理强度列表、空参数 `/permission` 打开的权限预设列表、`/resume` 与 `/sessions` 共用的持久化会话列表、`/subagents` 的列表，以及 `/signin` 与 `/login` 引出的各行——都随输入过滤其行：查询同时匹配每行的标签与描述，其以空白与斜杠分隔的各段必须全部匹配，各行按最佳匹配在前排序，因此 `dsk chat` 与 `deepseek/chat` 都能找到 `deepseek/deepseek-chat`，`gpt5` 能找到 `gpt-5`。`Backspace` 删除最后一个字符，`Ctrl+U` 清空查询，`Esc` 在查询非空时清空查询、在查询为空时取消选择器，`Up` / `Down` 在匹配行之间移动，`Enter` 选中高亮行。行上方的暗色行在查询为空时显示 `type to filter · Enter selects · Esc cancels`，此后显示 `filter: <query> · <kept>/<total>`；无任何行匹配的查询会以 `no row matches "<query>"` 取代这些行，而生效行上的 `✓`——也就是选择器打开时定位的那一行——只在查询为空时显示。在窄终端上，按键提示、过滤条件和提示文字会折行。列表行按宽度截断。

`/subagents` 中外部或无法读取的行使用先列表、后详情的交互：选择器列出各条目，`Enter` 把高亮条目作为只读页面打开，`Up` / `Down` 与 `PageUp` / `PageDown` 滚动该页面，`Enter`、`Esc` 或 `Left` 返回列表并停在刚读过的条目上，因此连续查看多个条目无需重新输入命令；在列表上按 `Esc` 返回编辑器。详情无法读取的条目会在其页面上说明原因，而不会关闭列表。

### 后台工具调用

运行中的轮次等待某个工具调用时，工作旋转指示以 `· Ctrl+B background` 结尾。`Ctrl+B` 把绑定 Agent 的每个此类调用作为 `tool-<n>` 作业交给作业注册表，并立即以一个写明该作业的结果应答该调用，因此轮次继续推进，而调用仍在运行。卡片停在一行强调色的 `◇` 上，即 `◇ moved to the background as tool-1 · /jobs lists it`，恢复的会话也以同样方式绘制它。只要会话有作业在运行，输入框上方就有一行暗色文字列出它们，例如 `◇ 2 in background · tool-1 bash npm test 1m04s · bash-3 sleep 20 12s · /jobs`，实时刷新会推进各自的耗时。shell 调用自己的进程作业属于该调用，只有在它比调用活得更久之后才会被列出。作业结束时，一行临时提示会写明它，例如 `◇ tool-1 completed · bash npm test · agent notified`，`dsh-tool-jobs` 则投递完成通知：忙碌的 agent 在下一步读到它，空闲的 agent 被唤醒。`/jobs` 浏览本会话的所有作业：`Enter` 显示其状态、标签、开始时间与输出末尾，包括被移走的 shell 调用的实时进程输出；`Ctrl+K` 停止高亮的作业，agent 会得知这一点。用 `Esc` 停止轮次也会停止从该轮次移出的调用，因为工具运行时把每个调用绑定到它的轮次；停止通知会计出它们的数量，它们的作业以 `killed` 结束且不会唤醒 agent。

### 订阅登录

`/login` 只存储订阅凭据，不会激活休眠的模型路由。先配置 catalog 路由，再使用完整的凭据键；例如先运行 `/settings llm-pi-ai providers.openai-codex {}`，再运行 `/login llm-pi-ai/openai-codex`。Cursor 已经注册：`/login llm-cursor/cursor`。被标记的授权页面会在本地默认浏览器中打开，其 URL 同时保留在对话记录中作为后备。SSH 启动、无桌面的宿主、`--no-open` 以及打开器失败时，手动 URL 与设备码路径仍然可用。

### 来自 agent 的提示

审批请求绘制 `Allow <tool>?`、请求方的理由、请求所指的已记录调用（与其工具卡片相同的行，因此 shell 命令在运行前可读）以及两行选项：允许一次或拒绝；`Esc` 拒绝，`Ctrl+C` 取消该请求。`ask_user_question` 的问题把其 `detail` 渲染为 Markdown，置于选项与一行自由文本之上；多选用 `Space` 切换各行并通过 `Done` 确认。计划评审（`exit_plan_mode` 设置的 `plan-review` 意图）把计划绘制为 Markdown，并提供 Approve、Decline 与 Discuss 行，其中 Discuss 像浏览器卡片一样把请求交回编辑器。提示排队、一次只显示一个，被中止的请求会撤回其提示。每个已被回答的审批请求都会依据会话日志留下一行 `bash: allowed once · <请求方的理由>`，其中的 `allowed once` 也可以是 `rejected`、`cancelled` 或 `unavailable`；恢复的会话会绘制同样的行，尚无人回答的请求则不绘制。该行属于其日志所在的会话，因此当前视图背后的会话所发起的审批，要等该会话显示在屏幕上才会看到其结果。

### 引用与附件

`@` 后接文本会列出匹配的文件与目录——相对工作区、从工作区出发的 `../`、从家目录出发的 `~/`、或绝对路径——以及其他会话，使用与浏览器编辑器插入相同的提及语法（`@path`、`@"path with spaces"` 与不透明的 `@[label](…)` 会话标记）；base 行把这些提及解析进提示，与浏览器中完全一致。`/attach <path>` 读取相对于 workspace 的本地文件并通过已组合的附件存储保存：`.png`、`.jpg`、`.jpeg`、`.webp` 与 `.gif` 作为图片块，其余作为文件块。待发送附件会在附件存储整批准入后，随下一条提示或一条接受附件的共享命令一起发送。图片总量超限、命令不接受附件、命令报错或取消时，所有已暂存附件都保留。`/permission` 与 `/sandbox` 不接受这些附件。准入进行中时，另一条提示、命令、清除、会话切换或视图变更都会等待，Esc 取消这次提交。

<a id="quitting"></a>
### 退出

按两次 `Ctrl+C`、在空输入上按 `Ctrl+D`、`/quit` 与 `/exit` 都会退出；第二次 `Ctrl+C` 必须在 `press Ctrl+C again to quit` 仍在屏幕上时到达，其间按下的任何其他键都会解除第一次的装填。退出会清点根会话之下正在运行的命令、后台作业与子 agent，停止正在运行的 `!` 命令，并把终端交还给你的 shell。随后它按顺序停止其余工作：取消进行中的轮次（这会停止模型的命令），等待 agent 进入空闲，保存会话日志，并释放会话（这会停止其后台作业与子 agent）。某一步失败不会跳过其后的步骤。在此期间应用向 stderr 写入：

- 有工作在运行时写 `dsh: stopping <work> (Ctrl+C to force)`，其中 `<work>` 形如 `1 command, 2 background jobs, 1 subagent`；之后每 2 s 写一次 `dsh: still stopping <work> (Ctrl+C to force)`，写明仍在运行的工作。
- 停止过程超过 `quitGraceMs` 时写 `dsh: gave up waiting after <N>s; <work> may still be running`，`Ctrl+C` 结束等待时写 `dsh: forcing exit; <work> may still be running`；已没有工作在运行时，这两行都省略 `; <work> may still be running`。
- 每个失败的步骤写 `dsh: saving the session failed: <reason>` 或 `dsh: stopping failed: <reason>`。
- 只要会话日志已保存，最后写 `dsh: session <id> saved; resume with: dsh --profile tui --resume <id>`。

`Ctrl+C` 结束等待时退出码为 130，终端关闭时为 129，等待放弃或某一步失败时为 1，其余情况为 0。`quitGraceMs`（默认 10000 ms，至少 1000）限定整个停止过程；超过之后，启动器自身的 dispose 最多再等 5 s，并在进程退出时杀掉仍在运行的命令进程。关闭终端会发送 `SIGHUP`，它运行同样的停止过程；写往已关闭终端的输出被丢弃。命令从自身进程树中脱离出去的进程可能在退出后继续存活；参见[已知限制与延期工作](#known-limitations-and-deferred-work)。

### 配置

TUI 从 `dsh-base` 继承原生工具执行，并忽略 `DSH_TOOLS_MODE`。要选择 PTC，请应用 [PTC overlay](../../../apps/cli/config/examples/ptc.yml)。使用 PTC 根注册表时，`/team-tools` 会指向程序工具 schema，而不会将绑定列为直接工具。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `prompt` | 无 | 终端就绪后提交的首个提示 |
| `resume` | 无 | 要继续的持久化会话 id，而不是新建会话 |
| `toolPreviewLines` | `8` | 在被标记的卡片上按 `Space` 或按 `Ctrl+O` 展开之前，折叠的工具卡片绘制的正文行数；结束后的 `read` 或搜索卡片无论取值都折叠为标题，shell 卡片保留输出的末尾 |
| `contextPreviewLines` | `4` | 在被标记的块上按 `Space` 或按 `Ctrl+O` 展开之前，系统提示词或注入的 `⬡` 上下文块绘制的行数 |
| `focusPreviewLines` | `12` | 停靠的检视面板为聚焦小节显示的行数，其后由折叠标记把剩余部分交给阅读器；对每一种小节都适用 |
| `readerMinColumns` | `60` | 阅读器把被选中的轮次画在轮次列表旁边所需的列数；不足时一次只画一个面板 |
| `codeHighlight` | `true` | 以语法高亮绘制回复中的围栏代码、`read` 与 diff 工具卡片的文件行，以及 `!` / `!!` 草稿、`$ command` 行与终端工具卡片中的 shell 命令，配色主题由终端背景选定 |
| `toastMs` | `2000` | 临时按键提示行以全亮度保持多久后淡出；该行仍在屏幕上时，第二次 `Esc` 停止正在进行的轮次，第二次 `Ctrl+C` 退出 |
| `quitGraceMs` | `10000` | 退出时等待进行中的轮次停止、会话日志保存、会话的后台作业与子 agent 停止的时长，超过后写明可能仍在运行的工作并以退出码 1 退出；随后是启动器自身 5 s 的 dispose。低于 1000 的值会被拒绝 |
| `liveRefreshMs` | `1000` | 重绘周期：推进 `turn` 分段、运行中工具调用与面板中的已用时间，并重新读取已过期的子 agent 列表 |
| `streamFadeSteps` | `12` | 一次淡入或浮出持续多少拍：回复文字与工具卡片的列淡入，推理浮出，时长为 `streamFadeSteps × streamFadeStepMs`，默认约 190 ms |
| `streamFadeStepMs` | `16` | 一帧的时长：淡入或浮出的一拍、仍在变化时的重绘周期，也是逐帧绘制流式文字的周期；总时长为 `streamFadeSteps × streamFadeStepMs` |
| `streamPaceFrames` | `8` | 积压的流式回复文字或工具参数要经过多少帧才全部上屏。思考块结束时，或回复文字或工具调用开始时，仍在队列中的思考立即画出；`0` 与 `reducedMotion` 一样，收到即绘制 |
| `toolRevealFrames` | `6` | 工具卡片出现或其结果落下时，一整行宽的内容流出所用的帧数；较短的行按比例更短，因此每张卡片的流出速度（以每秒列数计）都相同。展开卡片，以及正在流出的行已位于渲染器可重绘范围之上的卡片，都会一次画出所有列；`0` 与 `reducedMotion` 一样，整张卡片一次画出，不带动画 |
| `spinnerMs` | `100` | 每种工作动画一帧持续的毫秒数——工作旋转指示的符号与扫光、运行中的工具卡片、折叠的子 agent 行与进行中的 todo——它们都在这一周期的同一个时钟上一起步进。每种动画都有八帧，因此一个循环持续 `8 × spinnerMs`；小于 80 的值会被拒绝 |
| `reducedMotion` | `false` | 以稳定颜色绘制流式文本、流式推理、工具卡片与应用自身的边框装饰，不做淡入、不做抬亮、没有旋转符号或扫光，也不重复重绘 |
| `mouse` | `false` | 让每枚按键徽标与工具卡片的折叠行都可点击：左键点击徽标即按下它的键，点击折叠行即展开该卡片。鼠标报告会打开；滚轮会打开并滚动全屏阅读器，提示打开时除外，大多数终端在按住 `Shift` 时仍可滚动与选择 |
| `openBrowser` | `true` | 把被标记的授权页面交给本地默认浏览器 |
| `btwTools` | `read`、`read_image`、`glob`、`grep`、`web_search`、`web_fetch`、`session_*` 查询工具、`skill`、MCP 资源读取工具、`ask_user_question` | `/btw` 旁路 agent 可以调用的全局工具；本组合未注册的名称会被跳过 |
| `btwSandboxedTools` | `bash`、`pwsh` | 仅当命令执行器会约束命令时 `/btw` 旁路 agent 才可调用的命令工具；它们在 `read-only` 沙箱模式下运行 |

`prompt`、`resume` 与 `openBrowser` 经启动提供方来自命令行；生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tui-app)是所有可接受字段的完整来源。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

runner 与 `dsh-headless` 一样是核心 API 载体之上的直接驱动器，但会一直运行到用户退出，并通过 pi 编码 agent 的差分终端渲染器 [`@earendil-works/pi-tui`](https://github.com/earendil-works/pi) 绘制。

### 运行流程

runner 等待完整应用就绪（`ctx.get('loader')?.await()`），并在核心注册表之上构建含五个操作的会话宿主：`create` 用传入的选择或共享的 [`agentDefaultModel`](../../core/agent-default-model/README.zh.md) 选择创建一个全新的持久化 Agent，且在未传入种子并在 `DSH_PERMISSION_MODE`、`permissionPresets.configuredDefaultPreset` 均未设置且 `auto` 已注册时于 Agent 发布前把权限设为 `auto`，`resume` 先拿到 Agent 写句柄，再经 `ctx.sessionQuery` 观察实时 Session，使 bind 画出每条持久化事件（包括恢复时的闭合事件），`fork` 通过 `ctx.sessionQuery` 观察源会话已存储的前缀、在所选（默认最后一个）已存储的 `turn/end` 之后直到下一个 `turn/start` 处切割，并创建带 `parentSession` 元数据的 Agent，通过 `parentSource` 共享恰好继承的事件，且只有种子非空时才标记 `isSeeded`，`observe` 打开子 agent 会话而不释放已绑定的会话——常驻的子 agent Agent 被实时读取、释放它什么也不做，其他会话则被恢复，`aside` 创建 `/btw` 旁路 agent：它以 `buildForkSeed` 用已绑定会话观察到的日志作种子（排除仅在冷读取时合成的修复事件），并通过 `parentSource` 共享继承的前缀，记录 `parentSession` 与 `origin: 'subagent'`（种子非空时还记录 `isSeeded`），但不传入父 Agent，也不向父会话追加目录事件，随后在其 setup 中追加 `read-only` 沙箱模式与 `never` 审批策略，并把它的全局工具限制为配置的名称。除常驻会话的 `observe` 外，每个操作都在 Agent 的作用域 setup 中安装模型切换通知，因此 `/model` 通过 `agent.model` 写入持久化选择，下一次请求的路由由 `modelSelection` 投影提供；`resume` 把启动默认作为 AgentOptions 传入，并让投影重放日志中记录的路由。终端应用从 `--resume` 或一次新的 `create` 产生的会话开始，订阅 `session/event`、`agent/assistant-stream` 与 `agent/status`，为绑定的 Agent 以及每个被视图挡在后面的会话应答 `approval/request` 与 `user-questions/request` waterfall，并通过绑定下一个会话、dispose 先前句柄来切换会话；宿主打开下一个会话期间编辑器拒绝输入，等待期间退出会释放随后到达的会话。退出在根绑定上运行 `src/quit.ts` 中的序列：取消任何进行中的轮次、等待完全停稳、flush 根会话、dispose 其句柄，每一步都被隔离，失败不会跳过下一步；该序列与 `quitGraceMs` 以及只在退出期间注册的 `SIGINT` 监听器竞争，之后写出结果行，并请求报告映射出的退出码；runner 作为 effect 注册的 `SIGHUP` 监听器运行同样的退出，并把终端视为已消失。驱动器失败会向 stderr 写入 `dsh: <message>` 并请求以 1 退出。`/resume` 与 `/sessions` 共用持久化会话选择器。编辑器中的 `Shift+Tab` 会派发空参数 `/effort` 以打开当前模型的推理强度选择器，而编辑器中的 `Shift+Left` / `Shift+Right` 使用 pi-tui 的词导航。`/login` 只带着订阅方法（除收集密钥的 `api-key` 登录外的每一种方法）启动 `authorization.begin`。flow 用 `openInBrowser` 标记的 notice 会经 `dsh-native-command` 的凭据擦除辅助进程交给默认浏览器，URL 同时保持打印；当 `openBrowser` 为 false、启动经过 SSH 或宿主没有桌面时抑制该交接，打开器失败则成为 URL 旁的一条通知，而非登录失败。编辑器里提交的非空 `!` 或 `!!` 行经本进程的 `ctx.shell` 运行；`!` 注入一条下一步通知，`!!` 只留在本地。

### 渲染模型

持久事实来自会话日志：`system/message`（非空提示词完整画出；空的绘制则省略）、`user/message`（自己提交的消息只绘制一次，其回显按消息 id 跳过；注入的上下文——instructions、catalogs、snapshots、notices、relays、recalls 以及未声明的形式——以暗色 `⬡` 行完整画出，快照按具名贡献各成一部分；压缩检查点以及工具或模型来源则省略）、`compaction/start`、`compaction/summary`、检查点替换与 `compaction/end`（依据每个事件的 `surfaceOp` 维护的 surface 镜像写明被替换与仍保留的节点，结束标记绘出压缩块或失败的 `/compact` 通知；归属于轮次的 `compaction/start` 会改写运行中的旋转指示标签）、`assistant/attempt`（由嵌入流确定的诊断文本与推理）、`assistant/message`（用已提交文本替换流式块，并把用量折入页脚）、`tool/call` 与 `tool/result`（工具声明 `presentCall` 与 `presentResult` 视图时据此绘制，否则回退到原始参数与原始结果；失败结果记录在日志中的 `error.reason` 成为卡片的最后一行，而替换较早 surface 节点的结果——修剪器在写入 `compaction/prune` 价格之后追加的那种——会被计入一条通知，而不是改写那张卡片）、`llm/retry`（旋转指示标签旁的一条通知）、`approval/asked` 与 `approval/decided`（每一对给出一行结果）、`turn/end` 通知、`workspace/changes`（在 Host 仍保存摘要时，以一行通知给出该轮的文件数与行数）、`session/title`（页眉）、`permission/preset`（页脚），以及所属 `turn/start` 之下的 `todo/write`（todos 页面为本 agent 的某条 todo 报告的轮次；该列表不带逐条标识，因此改写措辞的条目算作新条目；同一次写入还从 `todos` 投影刷新 activity board）。后代会话的 `turn/start`、`assistant/message` 或 `turn/end`，以及绑定父会话的 `subagent/start` / `subagent/end`，会更新该子会话在板上自己的那一行——消息文本块的最后一句话，从不使用推理、工具调用或工具结果，轮次结束后则是停止用语；尚未说过话的子会话只画出标签；绑定会话的 `turn/end` 与 bind 会清空该板。`job/registered` 把运行中的 shell 卡片关联到它的作业，卡片用 `readAt` 拉取其输出，不改变 agent 的读取位置。实时增量来自 `agent/assistant-stream` 的文本、推理、工具调用与用量增量：模型一报出工具名就挂上卡片，工作时的旋转指示跟随该流以及持久的 `tool/call` / `tool/result`，从而标出 `thinking`、`writing` 或正在运行的调用在做什么，并带着已用时间与该次调用的实时 `↑` 发送与 `↓` 接收。日志之外的会话事实来自浏览器读取的同一批服务：`sessionTitle`、`permissionPresets`、供选择器身份、`/deliverables` 与子 agent 详情使用的 `sessionQuery`、供选择器标题使用的实时或缓存 `title` 投影、供页脚、`/status`、`/context`、`/todos` 与 `/outline` 使用的 `sessionProjections`、供 shell 实时尾部使用的 `jobs`、供 `/context` 使用的 `tokenMeter`、供 `@` 补全使用的 `fileReferences` 与 `sessionReferenceResolver`、`attachments`、`skills`、`authorization`、`settings`、`subagents`，以及供 `/plugins` 使用的 Loader 条目。模态提示是进程本地的呈现，从不写入日志。

### 基于 base 的 patch 面

该 patch 叠加在 `dsh-base` 之上：在 base 的 `system-prompt` 行上设置编码 persona 前缀，继承 base 的工具执行器与 PTC 运行时，启用以 Agent Mode（`ptc`）为默认的 agent 预设注册表，并在独立的预设 patch 中声明 `ptc`、标准与聊天模式。它把会话标题模型行设为 `primary`，使标题仍由对话所用模型生成，而不是交给共享辅助模型——后者在配置了 DeepSeek 登录或 API key 时会把会话内容发给 DeepSeek。`ptc` 在进程范围的 TUI 组合上添加 `progress-updates` 与 `@deepseek-ai/dsh-tool-registry-ptc`（暴露 `run_code`，含 Agent Teams 工具，不挂载 Computer Use），标准模式添加 `progress-updates`。聊天模式将 persona、可选的工作目录上下文、latest-reminder、网页工具、压缩与执行器限制限定在该预设的作用域内。该 patch 还挂载由终端应答其问题的模型侧 `ask_user_question` 工具，挂载浏览器所组合的同一批 `@` 引用解析器（`file-reference-local`、`session-reference`）与 `present` 交付物工具，加入 `/outline` 与 `/status` 背后的 `session-turn-outline` 与 `session-stats` 投影行，挂载 `/import-chat` 背后的 `workspace`、`deepseek-chat-import` 与 `tui-chat-import` 行——本组合不挂载 Host、Remote 或 HTTP 服务器，因此导入器的浏览器路由不存在——并挂载启动提供方与 runner。base 的 agent 平面行（bash、文件系统、技能、目标、压缩、子 agent）保持启用，因为标准模式在进程范围内组合其 Agent。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `tui-app` 插件：会话宿主（创建、恢复、fork、观察）、恢复观察，以及退出的接线：`SIGHUP` 与 `SIGINT` 监听器、时间预算、结果行与退出请求 |
| [`src/quit.ts`](src/quit.ts) | 退出序列：运行中工作的清点及其措辞、有序、隔离且有界的停止，以及一份报告映射出的 stderr 行与退出码 |
| [`src/startup.ts`](src/startup.ts) | `tui-app-startup` 提供方：提示位置参数、`--resume`、`--no-open` 与 `--help` |
| [`src/app.ts`](src/app.ts) | 终端应用：布局、按键路由、命令、会话绑定、接缝、日志与流的折叠、编辑器上方的 activity board、停止与退出的装填、退出所停止工作的清点、它挂载的临时提示行、阅读器所依托的终端交接，以及提交时解析的 `!` / `!!` |
| [`src/keys.ts`](src/keys.ts) | 按键模型：各焦点区域、一次按键在每个区域中的含义、它们逐级收缩的按键提示、进入用的按键、`/help` 的各行，以及交接窗口 |
| [`src/sessions.ts`](src/sessions.ts) | `/delete`、`/resume` 与 `/sessions` 共用的持久化会话列表及选择器行；标题来自实时或缓存的 title 投影 |
| [`src/delete-session.ts`](src/delete-session.ts) | 确认删除并在工作区注册表持锁时重新检查会话是否仍可删除 |
| [`src/workspace.ts`](src/workspace.ts) | 终端会话的工作区成员资格：为会话记录目录查找或创建注册表记录，并在创建或恢复会话时附加该会话 |
| [`src/effort.ts`](src/effort.ts) | `/model`、`/effort` 与编辑器 `Shift+Tab` 共用的推理强度名称及选择器行，以及状态栏、`/model` 中当前生效的行与默认模型保存通知所绘制的 `effort <id>` 标签 |
| [`src/permission.ts`](src/permission.ts) | `/permission` 的权限预设名称及选择器行 |
| [`src/preset.ts`](src/preset.ts) | agent 预设名册行，以及 `/preset` 调用注册表在轮次前选择操作的逻辑 |
| [`src/chat-policy.ts`](src/chat-policy.ts) | 聊天预设在执行器上强制仅网页工具的掩码，覆盖继承、自身、后代与之后注册的工具 |
| [`src/search-route.ts`](src/search-route.ts) | `/search` 背后的网页搜索路由及 `web` 与 `web-search-deepseek` 设置写入 |
| [`src/attach.ts`](src/attach.ts) | `/attach`：本地文件经附件存储成为图片或文件块 |
| [`src/export.ts`](src/export.ts) | `/export`：通过导出包的归档辅助函数写出会话日志 ZIP |
| [`src/chat-import.ts`](src/chat-import.ts) | `/import-chat`：打开 DeepSeek 会话导出 ZIP 的本地文件命令，报告工作区导入写入、跳过以及因导入上限而未纳入的内容 |
| [`src/blocks.ts`](src/blocks.ts) | 对话记录组件：用户提示、用户 shell 运行、assistant 回复、工具卡片、系统提示词与注入上下文、通知；可导航的块暴露其各小节并绘制焦点标记条，可折叠的块则承载其折叠行，运行中的 shell 卡片持有三行输出尾部。每个块保留上次画出的行，回复还保留上次 Markdown 解析所着色的代码围栏，并只对最后一个已关闭围栏之后仍打开的尾部重新词法分析，因此已稳定的对话记录每帧只花每块一次键比较，一次流式增量也只为发生变化的那个围栏着色 |
| [`src/context.ts`](src/context.ts) | 把已记录的系统提示词与注入的用户消息投影为对话记录小节 |
| [`src/context-usage.ts`](src/context-usage.ts) | `/context` 报告：把测量的 surface 节点归入各类别与热区、单元格网格与图例，以及带动画的块 |
| [`src/compaction.ts`](src/compaction.ts) | 压缩说明：写明每次压缩替换了什么、什么仍逐字保留的 surface 镜像（`/context` 也读取它），以及其块的标题与小节 |
| [`src/navigation.ts`](src/navigation.ts) | 把对话记录看作各个小节、沿四条轴走遍它们的光标、这些小节归入的各轮次，以及检视面板的标题 |
| [`src/inspector.ts`](src/inspector.ts) | 停靠的检视面板：带模式徽标的边框面板、小节标题、带编号且会折行的各部分选择行、折叠后的各行，及其挂载的组件 |
| [`src/frame.ts`](src/frame.ts) | 纯粹的画框：圆角边框线、反白的模式徽标、正文行，以及某个宽度容纳得下的按键提示级别 |
| [`src/reader.ts`](src/reader.ts) | 作为纯数据的阅读器：其状态、按键变成的各个意图、其几何布局，以及它画出的各行 |
| [`src/reader-screen.ts`](src/reader-screen.ts) | 画在备用屏幕上的阅读器面板：其按键映射，以及它把键盘留在何处 |
| [`src/btw.ts`](src/btw.ts) | `/btw`：以工作会话的完整日志构造旁路 agent 的种子、其只读工具与沙箱限制，以及开场通知 |
| [`src/screen.ts`](src/screen.ts) | 每一帧据以排版与绘制的页边距、在构建一帧与写出该帧之间带若干次结算的主屏幕、每次结算所依据的重绘窗口、整屏重绘降低该窗口后再结算的一帧、每个块的重绘下界、把对话记录挡在终端之外的挂起，以及它从每一写出帧中取出的按键标记 |
| [`src/alt-screen.ts`](src/alt-screen.ts) | 终端的备用屏幕：接管它、在其上按绝对行址绘制已取出按键标记的各行，以及把对话记录自己的屏幕交还 |
| [`src/key-chips.ts`](src/key-chips.ts) | 按键徽标：提示中画成徽标的按键名、每枚徽标按下的字节、可点击徽标携带的零宽标记，以及屏幕为每个被标记按键保留的单元格 |
| [`src/pointer.ts`](src/pointer.ts) | `mouse: true` 时的指针输入：打开与关闭终端的鼠标报告、从中读出的点击、为主屏幕上的点击定位的光标查询，以及一次点击按下的键 |
| [`src/fade.ts`](src/fade.ts) | 流式文本淡入与浮出：基于挂钟的尾部追踪器、块时钟与注册表、淡入亮度级别、浮出混合、对已渲染行中某一段的淡入，以及对已渲染行的重新着色 |
| [`src/pace.ts`](src/pace.ts) | 流式节拍器：助手流与对话记录之间的有序队列，每帧释放积压的一份；以及卡片流出器：其前沿按挂钟以恒定速度越过工具卡片的各列 |
| [`src/motion.ts`](src/motion.ts) | 边框装饰的动效时钟与其调用点所绘的三级抬亮：落键、小节步进与状态栏走查 |
| [`src/spinner.ts`](src/spinner.ts) | 工作动画：活动行按状态区分的盲文动画、每个工具族用于运行中卡片、子 agent 行与进行中 todo 的花朵、绽放与星形动画、实时 Thinking 标题的绽放帧、哪个工具画哪一族、每次调用的直白工作短语、每个指示在某一时刻画出的帧、让同一族的指示彼此错开的相位，以及活动标签所带的扫光 |
| [`src/prompts.ts`](src/prompts.ts) | 审批、提问、选择器与只读详情提示以及模态队列 |
| [`src/toast.ts`](src/toast.ts) | 临时按键提示行：其浮层、其时钟，以及它承载的各条文字 |
| [`src/pinned-prompt.ts`](src/pinned-prompt.ts) | 阅读器在轮次面板滚动后固定在顶部的提示行：符号、合并为一行的提示，以及背景带 |
| [`src/transcript.ts`](src/transcript.ts) | 呈现视图、用量与轮次结束原因的纯文本折叠、`$ command` 的 span、失败理由行、修剪与审批通知，以及每条标记共用的那一套折叠措辞 |
| [`src/json-tree.ts`](src/json-tree.ts) | 把完整的 JSON 对象与数组绘成树行、提供语义 token 范围，并区分 shell 命令与暗色输出 |
| [`src/diff.ts`](src/diff.ts) | diff 卡片的行 diff、hunk 选择，以及卡片加框所依据的新增与删除标记 |
| [`src/style.ts`](src/style.ts) | 调色板：以真彩色或 256 色 SGR 表示的主题色相、用这些色相绘制的语义角色，以及 `/theme` 预览所用的就地改色（含 Markdown 回复所用的标题与链接色、工具名、调用对象与模型的色相、已完成 todo 内容所用的划线角色、提示所铺的背景带与被引导或注入的提示所铺的更深背景带、diff 卡片变更行的绿色与红色填充及符号颜色）、按键徽标是否可点击，以及派生的 pi-tui 主题 |
| [`src/theme.ts`](src/theme.ts) | 主题：各预设及其颜色、用户可改色的角色、每个角色与色相在两种色深下开启的 SGR，以及保存的选择 |
| [`src/theme-prompt.ts`](src/theme-prompt.ts) | `/theme` 选择器：预设列表、角色列表与十六进制输入框，每处改动都立即预览 |
| [`src/highlight.ts`](src/highlight.ts) | 围栏代码、文件行与 shell 命令的语法高亮：某个块可能加载的语法、由背景选定的配色主题，以及一个 token 所用的 SGR |
| [`src/completion.ts`](src/completion.ts) | 编辑器的斜杠命令与 `@` 引用补全 |
| [`src/editor.ts`](src/editor.ts) | 提示编辑器的终端光标、把 `Shift+Left` / `Shift+Right` 映射到 pi-tui 词导航的逻辑，以及 `!` / `!!` 草稿上的语法高亮 |
| [`src/shell-line.ts`](src/shell-line.ts) | 解析 `!` / `!!` 行或实时草稿，并格式化对话记录行与面向模型的通知 |
| [`src/status.ts`](src/status.ts) | 投影接缝的事实，以及 `/status` 报告与分段详情共享的小节；重试通知 |
| [`src/footer.ts`](src/footer.ts) | 状态栏：有序的各分段、每个分段的详情行、未聚焦时由两端向内构建、按优先级丢弃的一行，以及聚焦时的滑动窗口 |
| [`src/live-tail.ts`](src/live-tail.ts) | 把非消费式的作业读取折叠成运行中 shell 卡片的三行尾部，处理跨块的行与丢失的输出 |
| [`src/help.ts`](src/help.ts) | `/help`：命令分组、每条一行的命令列表，以及单条命令页 |
| [`src/subagent-panel.ts`](src/subagent-panel.ts) | 实时子 agent 面板：一次后代列表加上采样到的实时事实构成其各行、未聚焦时的摘要行，以及聚焦时的列表 |
| [`src/team-panel.ts`](src/team-panel.ts) | 团队摘要：一行按终端宽度适配的 teammate、运行中与任务计数，在有 teammate 或共享任务时绘制 |
| [`src/team.ts`](src/team.ts) | `/team`、`/team-tools` 与 `/team-panel`：subagent 目录行、限定工具描述，以及任务板模式 |
| [`src/queue-panel.ts`](src/queue-panel.ts) | follow-ups 列表：待处理行符号、悬挂换行与 enter-steer 图例 |
| [`src/background.ts`](src/background.ts) | `Ctrl+B`：跟踪根调用的 `tools/execute` 包装器，把调用移为 `tool` 作业、识别 shell 调用自己的进程作业，并保持被停止轮次的作业 |
| [`src/jobs-panel.ts`](src/jobs-panel.ts) | 编辑器上方的后台作业行、`/jobs` 的行与详情页，以及作业结束提示行 |
| [`src/activity-board.ts`](src/activity-board.ts) | activity board：todo 状态符号、已完成内容划掉、行数上限、子 agent 行所示的自述，以及每个子 agent 一行的绘制 |
| [`src/catalog.ts`](src/catalog.ts) | `/settings`、`/plugins`、`/subagents`、`/deliverables`、`/changes` 与 `/outline` 的行，`/plugins` 选择器的行与切换，以及 `/plugins` 的管理动作 |
| [`src/plugin-prompt.ts`](src/plugin-prompt.ts) | `/plugins` 选择器：组合包与插件列表、逐行说明与开关切换 |
| [`src/view-banner.ts`](src/view-banner.ts) | 输入框上方标明已打开的子 agent 视图或 `/btw` 旁路 agent 及返回按键的一行 |
| [`src/todos.ts`](src/todos.ts) | todo 状态符号、已完成内容所用的划线样式，以及按条目保存的轮次事实 |
| [`src/screen-page.ts`](src/screen-page.ts) | 全屏页面为同时显示团队室与 todos 页面的唯一宿主所实现的接口，以及每个页面图例都以之结尾的关闭步骤 |
| [`src/work-tree.ts`](src/work-tree.ts) | 以树表示的分工：共享任务及其负责人与负责人的 todo、本 agent 自己的分支、五种状态及其原因，以及从日志读取的任务修订 |
| [`src/todos-page.ts`](src/todos-page.ts) | todos 页面：树栏与详情栏、它们的堆叠布局、按键，以及出现、展开与状态变化的动效 |
| [`cordis.patch.yml`](cordis.patch.yml) | 基于 `dsh-base` 的终端 patch |
| [`presets/ptc.patch.yml`](presets/ptc.patch.yml) | Agent Mode（`ptc`）预设声明：在全局 TUI 组合之上提供进度更新与 `run_code`（含 Agent Teams 工具），不挂载 Computer Use |
| [`presets/standard.patch.yml`](presets/standard.patch.yml) | 在现有全局 TUI 组合之上的标准预设声明 |
| [`presets/chat.patch.yml`](presets/chat.patch.yml) | 聊天预设声明：DeepSeek persona、latest-reminder、网页工具、压缩与仅网页执行器策略 |
| — | 不发布运行时不变量伴随模块；应用只在一个 Agent 上注册监听器，不持有其他观察者可能与之矛盾的可变关系。 |
| [`tests/app.spec.ts`](tests/app.spec.ts) | 基于伪终端的渲染、按键、命令、停止与退出的装填、编辑器上方的 follow-ups 行、activity board 与两个接缝 |
| [`tests/help.spec.ts`](tests/help.spec.ts) | `/help` 的分组、各宽度下的单行截断与单条命令页 |
| [`tests/live-tail.spec.ts`](tests/live-tail.spec.ts) | 跨块、多字节与有损作业读取下的实时尾部 |
| [`tests/background.spec.ts`](tests/background.spec.ts) | 基于真实工具运行时、作业注册表与作业工具的 `Ctrl+B`：旋转指示提示、被移走的结果与卡片、作业行、`/jobs` 输出与 `Ctrl+K`、完成通知、拒绝、失败与轮次停止 |
| [`tests/background-tracking.spec.ts`](tests/background-tracking.spec.ts) | 包装器跟踪哪些调用、哪些作业算作调用自己的作业，以及被移走结果的文本 |
| [`tests/jobs-panel.spec.ts`](tests/jobs-panel.spec.ts) | 作业行、`/jobs` 的行、详情页与作业结束提示行的文本 |
| [`tests/activity-board.spec.ts`](tests/activity-board.spec.ts) | activity board 的状态符号、已完成划掉、行数上限、自述的裁剪与子 agent 行 |
| [`tests/keys.spec.ts`](tests/keys.spec.ts) | 每个区域为一个按键认领什么、按键提示的各级，以及一次按键输入的文字 |
| [`tests/editor.spec.ts`](tests/editor.spec.ts) | 对照 pi-tui 编辑器行为验证终端光标、`Shift+Left` / `Shift+Right` 词导航，以及 `!` / `!!` 草稿着色 |
| [`tests/frame.spec.ts`](tests/frame.spec.ts) | 边框线、徽标、正文行，以及某个宽度容纳得下的按键提示 |
| [`tests/motion.spec.ts`](tests/motion.spec.ts) | 动效时钟的各个级别、它对重绘的要求，以及每一级所绘的抬亮 |
| [`tests/spinner.spec.ts`](tests/spinner.spec.ts) | 各组动画（八个单列帧、盲文只用于活动行、每个工具族的八帧互不相同、两族以及 Thinking 绽放都不共用符号、每个族都混合花朵、绽放与星形，worktree 族改用技术符号）、工具族的映射、活动的映射、按挂钟的帧步进、相位错开，以及扫光的扫过、停顿与调色板禁用时的输出 |
| [`tests/pace.spec.ts`](tests/pace.spec.ts) | 节拍器的每帧份额、按字素切分、到达顺序、flush、按通道 flush 与 clear，以及卡片流出器的恒定速度、尾迹、settle 与 clamp |
| [`tests/stream-pace.spec.ts`](tests/stream-pace.spec.ts) | 按流顺序分批绘制的回复文字与工具参数，思考块结束时画出思考，流结束时与已记录事件前的 flush，reducedMotion，以及在帧节拍上以恒定速度流出的工具卡片 |
| [`tests/view-banner.spec.ts`](tests/view-banner.spec.ts) | 子 agent 视图行的路径、返回目标、宽度，以及在主会话时不绘制 |
| [`tests/toast.spec.ts`](tests/toast.spec.ts) | 临时提示行的方框、其保持、其淡出与其提前结算 |
| [`tests/pinned-prompt.spec.ts`](tests/pinned-prompt.spec.ts) | 阅读器固定的提示行：符号、折叠的空白、省略号，以及背景带 |
| [`tests/reader.spec.ts`](tests/reader.spec.ts) | 阅读器的几何布局、其状态机、其过滤，以及它返回的各行 |
| [`tests/reader-screen.spec.ts`](tests/reader-screen.spec.ts) | 阅读器面板：其按键映射、它铺满的屏幕、其重新锚定与其退出 |
| [`tests/alt-screen.spec.ts`](tests/alt-screen.spec.ts) | 备用屏幕：其成对的切换、其逐行绘制、更短的一帧所清除的行，以及一次绘制保留的按键 |
| [`tests/key-chips.spec.ts`](tests/key-chips.spec.ts) | 每条提示画成徽标的按键、每枚徽标按下且 pi-tui 能读出的字节，以及被标记的一行所保留的单元格 |
| [`tests/pointer.spec.ts`](tests/pointer.spec.ts) | 鼠标报告的打开与关闭、什么算作一次点击、同一时刻仅一个在途的光标查询，以及一次点击按下的键 |
| [`tests/clicks.spec.ts`](tests/clicks.spec.ts) | 在运行中的应用里点击画出的按键：状态栏、已滚动的帧、已布防的停止、阅读器、落在所有徽标之外的点击，以及在光标报告到达前接管终端的阅读器 |
| [`tests/commands.spec.ts`](tests/commands.spec.ts) | 基于脚本化服务的 `/resume` 与 `/sessions` 选择器、附件、队列、技能、登录、导出、引用、`/effort` 与 `Shift+Tab` 共用的选择器、`/permission` 选择器，以及模型列表中的 `Ctrl+S` |
| [`tests/render-gaps-app.spec.ts`](tests/render-gaps-app.spec.ts) | 实时与重放日志都会绘制的已记录事实：压在未改写卡片之上的修剪结果通知、块与块之间的空行、失败理由行、重试通知与审批结果，其中一项使用真实的审批服务 |
| [`tests/shell.spec.ts`](tests/shell.spec.ts) | 提交时解析的 `!` / `!!` 分发、实时草稿解析、下一步 inject、Esc 取消，以及缺少 shell 时的通知 |
| [`tests/effort.spec.ts`](tests/effort.spec.ts) | 共用的推理强度名称、选择器行、当前强度提示与输入参数匹配 |
| [`tests/permission.spec.ts`](tests/permission.spec.ts) | 共用的权限名称、选择器行、当前预设提示与输入参数匹配 |
| [`tests/panels.spec.ts`](tests/panels.spec.ts) | 状态页脚与报告、可导航的子 agent 列表、从 `/todos`、`Ctrl+T` 与状态栏打开的 todos 页面、目录命令、命令提示与审批详情 |
| [`tests/work-tree.spec.ts`](tests/work-tree.spec.ts) | 工作树的状态、原因、子任务的放置位置与任务修订 |
| [`tests/todos-page.spec.ts`](tests/todos-page.spec.ts) | 以文本检验 todos 页面：各种尺寸下的两种布局、详情块、按键与每种动效 |
| [`tests/todos-page-app.spec.ts`](tests/todos-page-app.spec.ts) | 通过应用检验 todos 页面：团队的分工、未运行的 teammate、实时重绘、离开页面的按键、尺寸变化与退出 |
| [`tests/transcript-focus.spec.ts`](tests/transcript-focus.spec.ts) | 走遍对话记录、区域序列、检视面板、实时会话上的阅读器连同它接管与交还的终端，以及重绘窗口内的原地标记条 |
| [`tests/context.spec.ts`](tests/context.spec.ts) | 把系统提示词与注入上下文投影为对话记录小节 |
| [`tests/context-usage.spec.ts`](tests/context-usage.spec.ts) | `/context` 的归类、单元格网格、图例与块动画 |
| [`tests/context-usage-app.spec.ts`](tests/context-usage-app.spec.ts) | 终端中的 `/context`：基于 token 计量器的报告、在淡入节拍上的实时重读、定格，以及缺少计量器的情形 |
| [`tests/compaction.spec.ts`](tests/compaction.spec.ts) | 基于真实会话追加的压缩说明：被替换与保留的节点、多次压缩、失败，以及格式化后的各行 |
| [`tests/compaction-app.spec.ts`](tests/compaction-app.spec.ts) | 终端中的 `/compact`：旋转指示、`Esc`、排队的提示、被拒绝的切换、取代结果的压缩块，以及从重放日志绘出的压缩块 |
| [`tests/command-attachments-app.spec.ts`](tests/command-attachments-app.spec.ts) | 暂存附件与共享命令：`/plan` 与 `/goal` 的顺序和编码字节、拒绝附件的命令、错误、`Esc` 与退出、准入期间新增、被拒绝的清除、提示、切换与视图、图片数量与字节上限，以及 `/permission` 与 `/sandbox` 保留暂存行 |
| [`tests/chat-import.spec.ts`](tests/chat-import.spec.ts) | `/import-chat` 命令：把选定的压缩包导入会话所在工作区并报告被跳过的会话，以及缺少路径、压缩包、目录上下文或工作区与导入失败的情形 |
| [`tests/sessions.spec.ts`](tests/sessions.spec.ts) | 会话选择器列表：最新在前、实时或缓存标题、隐藏子 agent |
| [`tests/index.spec.ts`](tests/index.spec.ts) | 创建、恢复分页、恢复时的模型组装、fork 切割、会话切换、退出流程与失败报告 |
| [`tests/preset-loader.spec.ts`](tests/preset-loader.spec.ts) | 标准与聊天预设的真实 Loader 组合、直接执行拒绝，以及记录预设的恢复与 fork |
| [`tests/quit.spec.ts`](tests/quit.spec.ts) | 退出顺序、时间预算、强制退出、被隔离的步骤失败、进度通知，以及每种结果映射出的输出行与退出码 |
| [`tests/startup.spec.ts`](tests/startup.spec.ts) | 基于真实 Loader 配置树的命令行解析 |
| [`tests/shortcuts.spec.ts`](tests/shortcuts.spec.ts) | 空输入与草稿中的 `?`、任一区域的 `Ctrl+T`、根会话上的 `Ctrl+P`，以及 `Ctrl+L` 重绘 |
| [`tests/subagents.spec.ts`](tests/subagents.spec.ts) | 实时子 agent 面板的各行、走查与列表刷新，以及它与 `/subagents` 打开的子 agent 视图：经 `/parent` 与 `Ctrl+P` 离开，并在会话切换与退出时释放 |
| [`tests/team-panel.spec.ts`](tests/team-panel.spec.ts) | 团队摘要的计数、运行中的名字、宽度适配、隐藏与已删除任务 |
| [`tests/team.spec.ts`](tests/team.spec.ts) | 工具可见性行、目录选择行，以及对可选服务的读取 |
| [`tests/team-app.spec.ts`](tests/team-app.spec.ts) | 终端中的 `/team`、`/team-tools` 与 `/team-panel`：提示、摘要，以及打开 teammate 会话 |
| [`tests/team-main-page.spec.ts`](tests/team-main-page.spec.ts) | 每个 teammate 只出现在一处：可继续后代不进子 agent 面板、`<name> · <role>` 的 board 行、团队行上的运行中名单，以及 teammate 视图标题 |
| [`../../../apps/cli/tests/profiles/tui/tests/keyless-smoke.e2e.ts`](../../../apps/cli/tests/profiles/tui/tests/keyless-smoke.e2e.ts) | 通过真实启动器与免密钥模拟模型运行随附 profile |
| [`../../../apps/cli/tests/profiles/tui/tests/quit-while-busy.e2e.ts`](../../../apps/cli/tests/profiles/tui/tests/quit-while-busy.e2e.ts) | 已发布的配置文件在命令、后台作业、子代理或忽略 `SIGTERM` 的进程仍在运行时退出，以及收到 `SIGHUP` 与 `SIGINT` 时的表现：stderr 输出行及其顺序、退出码，以及没有进程残留 |

### 不变量归属

不发布不变量伴随模块，因为应用的可观察契约（stdout 上的对话记录、退出码、持久化会话）是进程级的，由启动器 e2e 持有；该插件只注册监听器，配置树内没有需要审计的可变关系。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

想深入了解共享核心、同级表层或终端应答的接缝时，阅读这些页面。

- [组合包地图](../README.zh.md)——构建在同一核心上的各表层。
- [dsh-base](../base/README.zh.md)——终端所运行的共享核心。
- [dsh-headless](../headless/README.zh.md)——面向脚本与 CI 的一次性同级表层。
- [dsh-web-app](../web-app/README.zh.md)——面向多会话工作的浏览器同级表层。
- [dsh-user-approval](../../interaction/user-approval/README.zh.md) 与 [dsh-user-questions](../../interaction/user-questions/README.zh.md)——终端应答的两个接缝。
- [dsh-commands](../../interaction/commands/README.zh.md)——`/` 命令背后的注册表。
- [dsh-file-reference](../../context/file-reference/README.zh.md) 与 [dsh-session-reference](../../context/session-reference/README.zh.md)——`@` 提及语法与解析器。
- [dsh-session-log-export](../../session-query/session-log-export/README.zh.md)——`/export` 写出的归档。
- [生成的配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tui-app)——所有可接受的配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 用户键入的 shell 命令

#### 模型看到什么

非空的 `!command` 行在命令结束后注入一条插件通知（`source.kind: plugin`，`plugin: tui-app`，`form: notice`）。下一步领取时会带上此包装；`<command>` 与围栏正文依数据而定。没有输出时使用精确一行 `(no output)` 而不是围栏。取消的运行会再追加一个空行和 `(command cancelled)`。非零退出会再追加一个空行和 `Command exited with code <n>`。`!!command` 与单独的 `!` 不添加通知。

##### 用户 shell 通知前缀

```markdown
The user ran `<command>` in the terminal.
```

#### Token 影响

有条件且保留：每条 `!` 通知留在之后请求的对话历史中；`!!` 与单独的 `!` 不增加任何内容。

#### KV Cache 影响

在可复用的请求前缀之后只做追加式增长。该通知不改变系统提示或工具目录。`/model` 切换像在浏览器中一样开始新的请求序列。

### 后台工具调用

#### 模型看到什么

用户用 `Ctrl+B` 移走的调用会立即得到一个带以下固定文本的错误结果，其中 `<id>` 是该作业的 `tool-<n>` id。之所以需要错误标记，是因为工具运行时会按工具自身的输出 schema 校验每个成功结果。作业结束时，除非模型已经收取了该作业，`dsh-tool-jobs` 会发送它的普通完成通知，`job_output` 则返回该调用的文本结果。因其轮次被停止而停止的作业不发送通知。

##### 被移走调用的结果

```markdown
The user moved this call to the background. It keeps running as job <id>. You are notified when it finishes; read its result with job_output, or stop it with job_kill. Continue with steps that do not depend on it.
```

#### Token 影响

有条件且会保留：固定结果在历史中取代该调用自己的结果，之后再加入完成通知，以及携带该调用结果的 `job_output` 读取。

#### KV Cache 影响

在可复用的请求前缀之后只追加对话内容。移走调用不会改变系统提示或工具目录。

### 旁路 agent

#### 模型看到什么

`/btw` 不改变工作中 agent 的请求。旁路 agent 的请求只声明它被允许的工具，并以工作会话继承来的历史开头，包括分叉为没有已记录结果的工具调用产生的错误结果，以及未结束轮次的收尾事件。随后是一条摘要为 `btw · side agent` 的 `tui-app` 通知，文本固定：上面的对话属于一个仍在运行的工作 agent；回答用户的问题；它的工具是只读的，命令在只读沙箱中运行，每次写入都会被拒绝且无法获批，因此它描述改动而不是尝试改动；不继续工作 agent 的任务，也不给它发消息；以分叉错误结束的继承工具调用可能已在工作会话中完成。用户的问题随后作为普通提示出现，之后的各行都是旁路 agent 会话的普通提示。

#### Token 影响

旁路 agent 的每次请求都携带继承的历史、该通知以及旁路 agent 自己的轮次。旁路 agent 的任何内容都不会进入工作 agent 的请求。

#### KV Cache 影响

旁路 agent 使用工作会话最后记录的 provider 与模型，但它的工具目录是只读子集，因此把工具声明缓存在历史之前的 provider 会在第一次旁路请求时重新计算继承的历史；之后的旁路请求追加在该前缀之后。工作 agent 的请求前缀不变。

### 子 agent 进度叙述

#### 模型看到什么

这个终端创建或恢复的每个进程内子 agent，都会在 `subagent:delegation` 声明之后携带一条运行时上下文条目。顶层 agent 与 `/btw` 旁路 agent 都不携带。

##### 进度说明句

```markdown
Before each tool call, say in one short sentence what you are doing and why it serves the task, so your progress can be followed.
```

#### Token 影响

每个子 agent 的运行时上下文快照中有一句固定文本，每次该快照被再次记录时都会重新计入。父 agent 与旁路 agent 的快照都不携带它。

#### KV Cache 影响

在保留历史之后只做追加式增长：快照在那里首次出现时记录，之后仅在内容变化或压缩移除它时再次记录。这句话在子 agent 的生命周期内从不变化，因此不会改变更早的请求前缀。父 agent 与旁路 agent 不受影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制描述随发行版交付的终端表层；它们不是一般的 CLI 比较，也不是任务积压。

- **同一时间一个会话**——`/resume`、`/sessions`、`/new`、`/clear` 与 `/fork` 在会话间移动终端，但只有绑定的 Agent 流式显示，子 agent 视图也是用一个子会话替换它所来自的会话来绘制；浏览器可并排展示多个会话。
- **团队室只显示绑定会话自己的消息**——两个 teammate 之间的消息只记录在它们自己的会话中，所以 lead 的 `/team-play` 列出 lead↔teammate 的消息，不列 teammate↔teammate 的消息；从团队室打开某个 teammate 可以看到它那一方。
- **todos 页面只读取存活的 teammate**——teammate 的 todo 列表从其存活的 Agent 读取，因此 `/resume` 之后，负责人未在运行的进行中任务显示为 stuck 且没有子任务，直到继续该 teammate；已交付的任务不保留子任务，因为没有任何记录按任务保存负责人的列表；被交还或重新打开的任务只在 lead 的视图中显示为 deferred，因为只有它的日志保存任务修订。
- **审批为一次性**——提示只提供允许一次或拒绝，与审批接缝的词汇一致；没有记忆的授权。
- **仅浏览器的页面留在浏览器**——workspace 与目录选择器、在应用中打开的链接、轨迹账本与逐条消息的点赞/点踩没有终端对应物；`/settings`、`/plugins`、`/subagents`、`/outline` 与共享的 `/feedback` 以文本覆盖其事实，子 agent 的对话记录在子 agent 视图中阅读。
- **会话导入读取本地导出文件**——`/import-chat` 导入已在本机上的 `deepseek_data-*.zip` 文件，从不请求 DeepSeek 导出，因此浏览器“导入 DeepSeek 会话”对话框中的账号来源、文件选择器与进度条在终端没有对应物（[指南](../../../docs/user/guide/deepseek-chat-import.zh.md)）。
- **交付物只列名、不打开**——`/deliverables` 列出交付路径，`/changes` 显示逐行对比；浏览器会预览这些文件。
- **历史由终端回滚区持有**——键盘可以走遍对话记录的每个块与每个部分，工具卡片与上下文块可以折叠，阅读器的 `/` 过滤可以收窄本会话的各轮次；搜索一个轮次的文本以及其他会话的历史，属于浏览器表层。
- **滚走的聚焦块只在检视面板中被标记**——pi-tui 只对它写出的上一帧的最后 `rows` 行做差分重绘，要改动其上方的内容就得清空终端回滚区，因此更靠前的块得不到标记条，检视面板标题写出 `off screen`，其边框转为暗色，在它上面按 `Space` 会打开阅读器而不是重写它；`Ctrl+O` 是唯一仍会重写那些行的按键，在高于终端的对话记录上它会让 pi-tui 整屏重绘。
- **缩过的帧会让视口顶部脱离可及范围**——重绘窗口随迄今写出的最高一帧上升且不会回落，因此在读取模式关闭或旋转指示离开之后，临时提示行改为打印进对话记录；它会随对话记录增长而恢复。阅读器不受影响：它画在终端的另一块屏幕上，那里的每一行都归它所有。
- **阅读器开着时不绘制对话记录**——对话记录的屏幕被挡在终端之外，因此期间跑完的轮次、落地的工具结果与打印的通知，都在阅读器关闭时的同一帧里绘出。阅读器自身仍会随它们到达而显示，因为它在每一次绘制时都重新读取对话记录。
- **阅读器显示的是源文本**——assistant 回复读到的是模型写下的 Markdown，而不是对话记录绘制出的渲染结果，因此表格与标题以源码形式呈现；只有列表项开头的 `-`、`*` 或 `+` 画成 `•`。
- **被修剪的卡片保留完整输出**——卡片、对话走查与阅读器显示的是工具返回的内容；模型实际读到的头部与尾部只在该轮通知中计数，因为改写较早的卡片会清空终端的回滚区。
- **首次读取大型轮次仍需测量**——在绘制该轮次视口前，阅读器会统计每个小节以得出完整滚动范围；后续绘制会复用缓存的行数并只绘制可见小节，但内容变化或尚未测量过的宽度仍需重新测量。
- **启动目录仍然决定终端标题、`/attach`、`/export` 与终端 `/fork` 子会话的 header** —— 只有页脚、`!`、`!!` 与 `/btw` 会跟随 worktree 移动；浏览器 fork 采用源 header 的 cwd，而终端 fork 保留启动目录。
- **沉默的子 agent 只画出标签**——板上的一行显示子会话在 assistant 消息里最后说的话，因此只调用工具而不说话的子会话只显示标签与旋转指示，也绝不会拿模型的推理来顶替。每个子会话的运行时上下文要求它在每次工具调用前说一句话，但模型仍可能跳过。
- **叙述条目排在半个顺序位上**——它位于 `SUBAGENT_DELEGATION` + 0.5，因为实验性 timeline 的 `timeline:maintenance` 上下文占据了其后的整数位；`dsh-system-prompt` 中的一个具名运行时上下文位置可以取代这半个顺序位。
- **面板列出的是本地常驻，而不是整棵树**——子会话在其会话记录常驻于本进程期间加入面板，因此没有本地会话的外部任务永远不会出现；`/subagents` 将该持久任务记录列为不可打开，并与每一个本地后代一同列出。
- **`continuable` 子会话视图直接向其 Agent 提示**——在 `continuable` 子 agent 视图中输入的提示词会像在任何会话中一样送给该子会话的 Agent，未常驻的子会话由该视图恢复；Web 客户端则经由 subagent 运行时的提示路由发送提示词。
- **常驻不等于正在工作**——列表的 `activity: 'running'` 表示该子会话的记录常驻，这正是行内 `resident` 所报告的内容；子会话是否在工作则是它旁边单独的 `running` / `idle`，读自本进程中该子会话的 Agent。
- **溢出行之后的各行不可选中**——面板最多绘制六行，`Up` / `Down` 在其两端会离开面板；被折叠进 `+<n> more` 的子会话通过 `/subagents` 到达，后者遍历完整的后代树。
- **面板的文字按其上次刷新时的宽度构建**——面板绘制期间改变终端大小，其标题按键提示与行文字会保持那次宽度所选的形态，直到下一次列表更新、选择移动或实时重绘重新构建它们。
- **淡入需要终端的应答**——其亮度级别由终端对启动时发出的查询所报告的背景色构建，因此保持沉默、或既不编码真彩色也不编码 256 色的终端只会得到两级的暗淡模式；`NO_COLOR`、被禁用的调色板、`TERM=dumb` 与 `reducedMotion` 会完全关闭每一种淡入与每一种边框抬亮，临时提示行届时在保持结束时直接消失，而不是淡出。
- **点击需要终端配合**——设置 `mouse: true` 后，终端的鼠标报告在整个运行期间都处于打开状态，因此不按住 `Shift` 时，滚轮与普通的点击拖动不再滚动回滚缓冲区或选择文本；主屏幕上的点击依据终端对光标位置查询的应答来定位，因此从不应答的终端会忽略主屏幕上的点击，而阅读器的屏幕不需要应答；终端向回滚动时，回滚缓冲区中的徽标无法点击，因为鼠标报告指的是实时屏幕上的行。
- **终端自身的光标可能闪烁**——编辑器不绘制自己的光标，应用打开终端光标，而 pi-tui 会在其重绘的各行之间移动它；不支持 pi-tui 为一帧包裹的同步输出序列的终端可能显示出这种移动。
- **通过 `dsh` 启动器运行**——以其他方式启动该 profile 会在启动时失败，因为只有启动器能请求进程退出。
- **命令脱离出去的进程可能在退出后存活**——在 macOS 上，以及在没有可用 user-systemd scope 的 Linux 上，退出会停止每个运行中命令的进程组，以及进程树中仍在该命令之下的后代进程，但通过两次 fork 脱离它（被重新挂到 1 号进程下）的进程不被追踪，会继续运行；Linux 原生模式把这类进程保留在该命令的 scope 中。[subprocess-local 的限制](../../subprocess/subprocess-local/README.zh.md#known-limitations-and-deferred-work)说明各平台提供的隔离范围。
- **`/btw` 旁路 agent 靠工具名称与沙箱保持只读**——`btwTools` 只能列出读取类工具，因为旁路 agent 与工作 agent 共享工作区；命令工具可以读取 `read-only` 沙箱模式允许的任何内容，而没有会约束命令的执行器时命令工具会被隐藏。它只继承工作会话已记录的内容：仍在流式输出的回复文本不在其中。它的日志像子 agent 会话一样被存储，并在 `/resume` 与 `/sessions` 中隐藏，Web 没有 `/btw`。
- **被移走的调用仍绑定其轮次并返回文本**——工具运行时把轮次的信号融合进每个调用，因此即便按过 `Ctrl+B`，在派发该调用的轮次上按 `Esc` 仍会停止它；作业结果是字符串，因此调用结果中的其他内容块会被写成 `[image omitted]` 之类；移走调用需要 `ctx.jobs` 与 `dsh-tool-jobs`，base profile 已组合二者。
- **`!` 是一次性的，也不是 TTY**——每一行都是一次新的 `ctx.shell.run`；没有持久 shell，也不能跑交互式程序。Web 编辑器不拦截 `!`。命令行上的可选首条提示始终是用户消息。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

`tests/bench.ts` 持有伪 `Terminal` 与脚本化的会话宿主；用它的 `type()` 输入按键，用 `text()` 读取渲染文字（后者会剥离 CSI、OSC 与 APC 序列），并从 `hostCalls` 与 `opened` 读取切换做了什么。pi-tui 把渲染节流到每 16 ms 一帧，因此测试在读取屏幕前通过 `settle()` 等待。命令读取的服务（`sessionTitle`、`attachments`、`authorization`……）经 bench 的 `before` 钩子以窄桩提供。

</details>
