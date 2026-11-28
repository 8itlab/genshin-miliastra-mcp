# 原生存档与成就接入合同

本页用于独立实验关卡的证据交接，并记录 TASK-53、TASK-45 的项目接入条件。工具链已能在兼容的国服 `CNRELWin7.2.0` 副本复用官方注册的单槽、单整数存档模板，挂载玩家图并编译调用方的存档读写与普通成就节点。历史官方导入、运行和玩家端观察仍按原候选记录。任意结构或成员的新建与迁移、容量计量公式和跨实例存档恢复仍待取证。[局内存档离线读回](../native-save-config.zh-CN.md) · [成就配置](achievement-configuration.zh-CN.md)

## 离线工具与输入合同

从可信工作区运行 `node scripts/dev/mcp_cli.mjs call <工具名> <参数.json>`，或用相同参数调用 MCP。离线保持 `MILIASTRA_ALLOW_LIVE_WRITE=0`。配置更新、见证复制和原生构图请求传 `testCopyConfirmed: true`，并以本次输入的 SHA-256 和 GIL 内嵌关卡 ID 固定身份。读取 `scene_inspect_save_config` 的 `mapId`、`evidence.fileSha256` 与 `scene_inspect_achievements` 的 `levelIdentity`、`sourceSha256`。改过 GIL 或经官方编辑器保存后，重新读回当前文件。

| 入口 | 用途及边界 |
| --- | --- |
| `scene_inspect_save_config`、`scene_validate_save_config` | 用 `mapPath` 读回文件，校验传 `expected`。可读字段用于核对结构、成员、真实注册、模板和槽。声明匹配、结构配置上限和容量是三个独立结果。 |
| `scene_apply_save_config`、`scene_compare_native_save_upgrade` | 国服 7.2 的更新传 `mapPath`、`mapping: {sourceSha256, levelIdentity}` 和 `template` 内的现有 `templateId`，按需附 `enabled` 或 `entry: {structId, outerLength}`。支持开关、未指派槽的首次绑定、已见长度 `1` 和 `2` 间调整。升级比较接收 `previous`、`candidate` 各自的 `{mapPath, sourceSha256}` 和共用内嵌 `levelIdentity`。缩短有已知风险，已见 `1` 扩至 `2` 的旧档表现仍未知。 |
| `scene_create_native_save` | 从兼容的未注册国服 7.2 目标出发。`target`、`donor`、`witness` 各传 `{mapPath, sourceSha256, levelIdentity}`。`donor` 另传 `templateId`、`structId`，`witness` 另传 `graphId`。传 `member`、`playerGraph: {name, code}`，可选 `button: {name, key, position}`。工具复用已注册模板，分配并挂载服务器玩家图，编译成功并读回后发布一个副本。 |
| `scene_copy_native_save_registration` → `scene_add_graph` → `scene_build_native_save_graph` | 分步操作。注册复制使用同一组目标、供体和配置 ID。空图用 `attachToPrefab: "player"` 挂载。构图传当前 `mapPath`、`sourceSha256`、目标内嵌 `levelIdentity`、空槽 `graphId`、见证 `witnessMapPath`、`witnessSha256`、`witnessGraphId`、`code`、`binding: {templateId, structId, member}` 和 `protocol: "native-save-v1"`。跨关卡时显式传对应的 `witnessLevelIdentity`，并通过注册及关联引用核对。 |
| `scene_copy_native_save_graph` | 同一关卡内复用官方玩家图的完整原始载荷。传 `mapPath`、`witnessMapPath`、`sourceSha256`、`witnessSha256`、共用内嵌 `levelIdentity` 和共用 `graphId`。图槽、名称、玩家挂载、注册和其余关卡上下文须匹配。 |
| `scene_inspect_achievements`、`scene_apply_achievements`、`scene_copy_issued_achievements` | 先读回已有普通成就真实序号。国服 7.1 和 7.2 支持修改已有普通名称和计数门槛，7.2 也支持描述。复制官方已登记条目限国服 7.2 同关卡的受控前后见证。序号自动分配、开关、稀有度写入及极致配置仍待取证。 |
| `write_graphs`、`scene_build_native_save_graph`、`scene_create_native_save` 的可选 `achievementBindings` | 绑定限国服 7.2 的已有普通序号。普通图使用 `write_graphs`。同图含原生存档节点时使用原生构图入口。只有实际编译产物与 GIL 读回的成就针脚通过匹配才发布。 |

`achievementBindings` 使用 `{sourceSha256, levelIdentity, configVersion, serials: [{key, serial}]}`。一键创建绑定原始 `target`，分步构图绑定已挂载空图的当前文件。`configVersion` 是调用方维护的业务配置版本，例如 `native-achievement-probe-v1`。GIL 文件版本、关卡 ID 和 SHA-256 各自独立。`serial` 取目标 GIL 已登记值，声明仅包含本次使用的键。源码在服务器事件回调中把 `achievementSerial('业务键')` 作为查询、设置或增量计数方法的第二个参数。`scene_apply_achievements` 返回的 `mapping` 可用于对应输出文件，构图回执的 `achievementBindings` 则绑定本次输出哈希。发生改名、排序、删除重建或官方另存时，按当前配置核对业务键与真实序号，再确定 `configVersion` 和文件身份。[请求参数和源码](../native-save-config.zh-CN.md#在原生存档图中绑定普通成就) · [普通成就映射](achievement-configuration.zh-CN.md#在节点图中绑定普通成就)

## 按同一候选记录证据

| 阶段 | 最少记录 |
| --- | --- |
| 源码验证 | MCP 源提交、依赖锁定、实际命令和退出结果。教学样本、合成样本与当前官方实验样本分别标记。 |
| 候选与离线读回 | 源与产物的 SHA-256、内嵌关卡 ID、客户端版本、单项变更、产物再读回、源文件前后哈希。记录改动字段、保留的未知字段、存档结构体/成员 ID 与库/节点引用、各成就键与真实序号映射。成就映射须跟随产物哈希。 |
| 官方导入 | 在独立实验关卡导入指定哈希的候选，记录编辑器版本、实际账号权益、导入结果和导入后存档的哈希。分别记录本机存档登记 ID 与 GIL 内嵌关卡 ID。 |
| 官方首次保存 | 记录同一本机存档首次保存后的 GIL 哈希、内嵌关卡 ID 和字段读回。若编辑器改写内嵌 ID，用新哈希和新内嵌 ID 重建成就序号绑定。 |
| 官方重开 | 重开刚保存的同一关卡并读回独立记录。核对关卡身份、结构与模板、启用的玩家变量、成就设置和探针绑定。 |
| 官方运行 | 在当轮已确认的关卡身份启动，保留服务器节点图、客户端脚本日志和平台结算。记录实例标识、参加测试的同一玩家、起始状态、真实写入及查询、结束方式和结果。试玩临时数据自行标记来源。 |
| 上线后玩家端成就 | 记录上线版本的来源、同一玩家两局的操作顺序、玩家页的获得记录与战绩。玩家页状态和实例内首次节点查询各自留证。 |
| 跨实例与升级 | 正常离场后进入确实重建的实例，先读后写。记录前后实例身份、退出方式、同一玩家及关卡和首次读回。断网重连、退关重进和进程回收分别复现。增量升级须在保留关卡和原有配置身份的实验入口，证明旧记录的数据和新增项默认值。 |

每阶段按实际证据填写，权限、菜单或有效环境未确认时对应结论保留 `unknown`。共享材料只保留复核所需的脱敏记录。编辑与运行沿用现有实验探针及官方说明。[固定实验源](https://github.com/FurinyaDev/Slay-the-Heavens-Fork-A/tree/985346b545beba4a65e50c8b36aa6f858bc8b2eb/experiments/native-persistence-probe) · [局内存档](https://act.mihoyo.com/ys/ugc/tutorial/detail/mhzcw29qjjma) · [成就](https://act.mihoyo.com/ys/ugc/tutorial/detail/mh65jrr2yj3i)

## 国服 7.2 实验样本

官方导入后的 SHA-256 为 `4fbb0a2ff75591cbdb76e3bae7dbe41a1bb3879d5c3ff3ba01c7cf6539d33ea5`。本机登记 ID 是 `1073742009`，当时内嵌关卡 ID 仍为 `1073741972`，`f31` 为空。用户在同一实验关卡启用空模板并首次保存，SHA-256 为 `c8617e61acb6b10412e8380c3fa48a5d6a5adc0c36f37bf106f3b5193af53775`，内嵌关卡 ID 此时为 `1073742009`。读回模板 ID `1073741825`、名称「局内存档」及对应的 `4400` 注册。

同一关卡随后关闭同一个空模板并保存，SHA-256 为 `0710fd0eed3f2e330c5093d3185a9192237be91e460f0056d940877515e64c2a`。根层只有 `f31` 和 `f46` 发生变化。`f31` 内，开启状态保存为 `f31.f1.f2.f1` 的 varint `1`，关闭时该字段省略。模板 ID、名称、占位条目和库注册保持一致。`f46` 的五条记录中只有首条发生变化。随后新增结构体时，`f31` 逐字节相同，`f46` 首条同样变化。当前证据无法确定 `f46` 的作用，副本更新原样保留其字节。副本能否经官方导入后保持更改，仍需用该副本实测。

离线工具 `scene_apply_save_config` 只更新国服 7.2 已观察的单模板、唯一注册和单槽布局。声明绑定源 SHA-256、内嵌关卡 ID 与模板 ID。它支持开关、把未指派槽绑定到同关卡已注册且默认值为 `0` 的单整数结构体，以及在见证的长度 `1`、`2` 间调整现有绑定。六个副本操作的 `f31` 都与目标状态的官方快照逐字节一致，源文件及其余根字段保留。重放同一声明复用相同产物，后续更新使用返回的产物哈希。[工具调用](../native-save-config.zh-CN.md)

随后创建一份带整数 `token=0` 的原生结构体，官方保存 SHA-256 为 `52670e81ea70ee62bf2e13d9d4b5639f38a793c2e522ec8674f0ae441998a5a6`。结构体配置 ID 为 `1077936129`，`f6` 的 `33` 类页签用 `4600` 将其注册。`f10` 的 `20000` 上下文各含一个匹配该 ID 的拼装、拆分和修改定义。其他上下文还有三对拼装、拆分定义。这份存档的 `f31` 仍是关闭的空模板，结构体注册与模板指派分别取证。

把该结构体指派到唯一槽、外层长度设为 `1` 后，关闭态 SHA-256 为 `ba68cedca8594d7cf82c79a6464d043ab457d1e2f4479d5af603fbd65decb042`，面板数据量为 `42/10000`。指派更改 `f31.f1.f2.f2.f2` 的引用子消息，写入结构体 ID `1077936129`。随后仅打开开关的 SHA-256 为 `79bcaed3d5f122d39d85affe63fe970424b1a8361716d6df9adc64cc006d479e`，槽引用保持逐字节一致。再把外层长度从 `1` 改为 `2`，SHA-256 为 `f22380868803fd4b0fa1bea54ec73f0956dff8210aba9adf01dfc301ebefb6fa`。`f31` 中仅 `f31.f1.f2.f2.f3` 从 varint `1` 变为 `2`，绑定和开关保持原样。

以上三步都只有根 `f31` 和 `f46` 变化，`f35` 及其他根字段逐字节保持原样。已绑定槽的增量更新须沿用同一关卡、模板与结构体身份。玩家变量的可用性和容量公式仍待独立核对。

成就域 `f25.f3` 在导入、首次保存和关闭模板后的快照中逐字节一致，保留既有普通成就序号 `2`、实验名称及计数门槛 `2`。GIL 读回工具自身仍返回 `officialImport: "unknown"`，导入、保存和运行结论分别来自编辑器与日志证据。

同一实验关卡后来在编辑器开启成就。动作前后的 SHA-256 分别为 `f22380868803fd4b0fa1bea54ec73f0956dff8210aba9adf01dfc301ebefb6fa` 和 `c23cd19933110113ca9b61cca2a28d56b629a2bcc5e1920c0f27c5ad7652bf3a`。成就域只增加 `f5=1`、`f6=1`，旧 `f2=1` 和序号 `2` 的记录原样保留。根 `f21`、`f46` 也同步变化，语义仍待确认。总开关与房间结算各自的编码需要独立对照。

在开启状态下通过编辑器新增一条普通成就，保存 SHA-256 为 `9b6558ccd08be01211df4e6780de56d788911be3f1b5f77b876b09def401a678`。成就域只追加 `f4` 条目，序号 `3`、名称「默认成就」、门槛 `10`。编辑器显示该条目为耀金，GIL 中的稀有度码省略。序号 `2` 保持原样。接入使用当前快照中官方登记的实际序号和 SHA-256。序号分配、删除重建及稀有度码缺失的一般规则仍待取证。

只编辑序号 `3` 的描述后，官方保存 SHA-256 为 `aaf0a0913da7ef140c668864b85ec70e7763e4101de054ce3b618a4e80d92185`。该条记录只增加 `f25.f3.f4[1].f4` 的 UTF-8 字符串 `EXP desc`。序号 `2`、序号 `3` 的其余字段和成就域开关原样。国服 7.2 的两份样本副本分别设置和清空描述，整个 `f25` 与各自的目标官方状态逐字节一致。官方允许的完整字符范围、长度及更新副本的导入和运行仍待验。

## MODE 整图的官方导入与首次保存

国服 7.2 的 MODE 候选以上一份编辑描述后保存的官方快照为源，保留其中已注册的成就、模板和结构体记录，只改关卡标题和编译后的玩家图。通过官方编辑器导入为独立本机存档，再显式保存同一存档。

| 快照 | SHA-256 | 本机登记 ID | GIL 内嵌关卡 ID |
| --- | --- | --- | --- |
| 离线候选 | `b9e2f75d4e33e8b3e4afb0f2ceb37a3b691bec7dacadc7e6e5376355155fcb4a` | 未登记 | `1073742009` |
| 官方导入后 | `18735f3ebda837830905542712239526834b89ca5b3734197fe872ab238ead6e` | `1073742010` | `1073742009` |
| 官方首次保存后 | `31df2b4bc2b73f5e9693a595aca20646f7bb5ceeca1c4b2aed9c1436c74996a8` | `1073742010` | `1073742010` |

三份快照的完整成就域 `f25.f3` 逐字节一致。序号 `2`「EXP 成就验证」的计数门槛为 `2`，序号 `3`「默认成就」的门槛为 `10`、描述为 `EXP desc`。模板记录 `f31.f1`、结构体镜像 `f10.f6`、关联节点定义 `f10.f2` 和 `f6` 的模板及结构体注册也逐字节一致。模板 `1073741825` 保持启用，唯一槽仍绑定结构体 `1077936129`，外层长度为 `2`。

导入后，玩家图的归一化节点指纹与候选相同。首次保存改变了完整节点指纹，重排节点与引脚并更新部分引脚和上下文元数据。三份快照仍有相同的图 ID `1073741825`、52 个节点、67 条连线、四个 MODE 标记和九个启用绑定。以节点序号及引脚类型和索引对齐，连接记录与保留引脚的显式参数值一致。图的拓扑及 MODE 标记可将这次导入和旧图区分开。

此次证据覆盖已注册记录随整图的导入和首次保存。单独重放成就记录或移植模板、结构体的官方验证，空白关卡中新序号的分配，以及 MODE 候选重开、运行和跨实例恢复，仍需分别取证。[成就配置](achievement-configuration.zh-CN.md#官方运行与待验) · [局内存档字节证据](../native-save-config.zh-CN.md#字节证据)

## 同图存档与普通成就的一键离线候选

2026-11-29 用已合并的 `scene_create_native_save` 和 `scene_build_native_save_graph` 两条入口得到同一份 GIL 字节。下表记录接入所需的参数和历史验证证据。精确复跑需要留存的完整可信调用方源码、官方供体 GIL 和官方节点图见证 GIL，三个输入文件均须匹配表中哈希。具备这些输入后，为本地 GIL 填写实际 `mapPath`，准备 `native-achievement-args.json`，在工具仓库根目录调用。[PR #21](https://github.com/FurinyaWorks/genshin-miliastra-mcp/pull/21) · [一键请求结构](../native-save-config.zh-CN.md#从未注册副本构建原生存档)

```powershell
$env:MILIASTRA_ALLOW_LIVE_WRITE = '0'
node scripts/dev/mcp_cli.mjs call scene_create_native_save native-achievement-args.json
```

| 输入角色 | GIL 内嵌关卡 ID | SHA-256 | 该角色的其他参数 |
| --- | --- | --- | --- |
| `target` | `1073742706` | `c33a11a52a8cdc3878cf4ad89edfdfb6b1f2fd4a0ac502fda83308df9f3359b7` | 仓库样本 `tests/fixtures/editor-2026-11-18-terrain-sample.gil`，原生存档尚未注册，已有普通成就序号 `2`，门槛 `10`。 |
| `donor` | `1073742009` | `f22380868803fd4b0fa1bea54ec73f0956dff8210aba9adf01dfc301ebefb6fa` | `templateId: 1073741825`、`structId: 1077936129`，单槽外长度 `2`。 |
| `witness` | `1073742010` | `3691f7d0228f0bafa4ca7e5712d734d5b3b2d8c7ef3a373d317fb8aff1e96052` | `graphId: 1073741825`，官方保存的原生读写、列表及结构体节点。 |

本次声明的 `member` 是 `token`，`playerGraph.name` 是 `_GSTS_NativeCreateTimerProbe`，`button` 是 `{"name":"WriteNative101","key":7,"position":[0,-180]}`。`achievementBindings` 固定原始目标哈希与关卡 ID，`configVersion` 为 `native-achievement-probe-v1`，映射 `native.probe.achievement` → `2`。源码用 `__MCP_GRAPH_ID__` 和 `__MCP_GRAPH_NAME__` 声明图身份，用 `__MCP_NATIVE_SAVE_READ__`、`__MCP_NATIVE_SAVE_WRITE__` 读写。入场启动一次 1.5 秒的延迟并读存档。按钮事件写入 `token=101`，同图查询成就、绝对设置 `9`、增量 `1`，再通过另一个 1.5 秒定时器延迟读回。两个读路径均先检查列表非空。写后路径读取 `101` 时进入结算分支。以上为编译及 GIL 接线证据。

输出 SHA-256 为 `a95f65b6871f589593fbff833a7029d017726f96aeb90ddbe58c966e21d42ec1`，图 SHA-256 为 `54dcc1a7043c378d14687054414afdbc5c5ec757da4267b09def97097f7b58dd`。服务器图 `1073741826` 挂载在玩家模板 `1086324737`，共 48 个节点、62 条连线。按钮控件及触发组索引同为 `1073741847`。成就节点 `644`、`645`、`646` 的整数序号针脚均为 `2`，且目标完整 `f25` 逐字节保留。一键回执的 `achievementBindingVerification.sourceSha256` 固定原始目标，`stagedSourceSha256` 为内部分配并挂载空图后的 `6cf50c7def9e25c9c9ccca958211d896cde0c85c4817ed38e0e479370125a73d`。分步构图以此中间文件为输入，最终两条入口的 `achievementBindings.sourceSha256` 都对应产物。

该候选的 `capacity.status` 是 `measured-profile`，`observedUsage` 为 `84`，`documentedLimit` 为 `10000`。`capacity.evidence.sourceSha256` 固定上表供体的归档读取证据，候选自身的 `capacity.evidence.inputPanel` 为 `unknown`。只有输入文件逐字节等于归档 GIL 时，`inputPanel` 才是 `observed`。已有读数 `0`、`42`、`84` 只对应归档配置。该候选官方导入、重开、运行、平台结算、成就启用及跨实例恢复仍为 `unknown`。上节 MODE 的导入输入为 `b9e2f75…`，首次保存后为 `31df2b4…`，对应 52 节点、67 连线的历史候选。[容量报告范围](../native-save-config.zh-CN.md#已归档的面板容量读数)

## 官方客户端手动试玩

2026-11-28 用户在本机登记及内嵌 ID 均为 `1073742009` 的实验关卡手动试玩。测试围绕已有普通成就序号 `2`，计数门槛 `2`。官方调试日志的实际打印按图 ID `1073741825` 与运行标记 `EXP_PERSIST_A6F294` 归因，并和存档中同 ID 的 `_GSTS_EXP_Achievement` 图核对。用户确认正常退出后才看到日志文件。

| 测试 | 日志 SHA-256 | 观察到的事件 |
| --- | --- | --- |
| A | `a9f0881d7a9a5fdec799914f4513470955e4725308cc0811bf32fc5189f3df56` | 第 1 秒创建，第 10 秒查询未完成，第 11、12 秒各进入一次绝对设置 `1` 的分支，第 27 秒查询仍未完成，第 42 秒进入绝对设置 `2` 的分支，第 44 秒查询已完成，第 46 秒进入结算分支并打印调用前标记。其后同一日志标签记录第 0 秒再次创建，未见查询。 |
| B | `5d35606ad4b672a426a0ef7e766f257d9c13e47e3351ddf2286ca674441ad596` | 不同日志标签。第 0 秒创建，第 4 秒首次查询未完成，第 6 秒的四条查询也未完成。用户报告本次只做查询后退出，归因记录中没有设置打印。 |
| C | `d5a47ee74ce471c136eae573c4198be3441c90081c824244c3c50c5d788af9ed` | 用户选择「重新挑战」。同一日志标签内，第 104、105 秒两次派发绝对设置 `2`，第 107 秒进入结算分支。随后时钟归零并再次创建，第 3 秒首次查询未完成，第 4 秒的四条查询也未完成。重开前没有完成态查询，重开后没有设置打印。 |

A 采集时，本机存档 SHA-256 仍等于采集基线 `8f1c680c16fe55a812e516814a7e931f3a2e4ca59b0fa0bd525fb3e767e65aad`。B、C 采集时本机文件已偏离基线。随后读回的存档 SHA-256 为 `eac1eaa111d84f9c64ae3df9556fff226ba6f252cfd19de7f050355a711d665e`。相对编辑描述后保存的快照，根 `f6`、`f31`、`f46` 发生变化，成就域、探针图与模板记录逐字节保持原样。`f31.f3` 有两项名为「玩家1临时数据」「玩家1临时成就数据」的定义。日志无法确定各次启动所用的模式、预设、官方实例 ID 或 B、C 实际加载的完整 GIL 哈希。

A 证实官方客户端内的成就设置分支与完成态查询可用。结算打印位于 `settleStage` 调用之前，这次操作的平台结算回执和返回编辑器状态仍待验。B 记录退出后再进入的首查未完成。C 记录「重新挑战」后的首查未完成，重开前是否达到完成态仍待确认。

## 已上线测试小版本的玩家页

用户确认该测试小版本已提审上线。同一玩家首局按 `4`、`6` 解锁并退出，第二局重新进入后只按 `1` 查询，再退出。2026-11-28 的玩家端截图 SHA-256 为 `08ef9510db40c93ade5ffad7f6266c8fb00084c92f1b9cd70b0270da5aa6a28a`。关卡详情页显示金色「EXP 成就验证」及同日的获得记录，并显示「默认成就」的描述 `EXP desc`。历史战绩显示 `20:25`「胜利」、`20:26`「未完成」，均为页面显示时间。「未完成」是第二局战绩。

玩家报告和截图共同证实，同一玩家在该已上线测试小版本的第二局退出后，普通成就及获得记录仍在官方玩家页可见。正式第二局的节点查询返回和上传版本的确切 GIL 哈希仍未知。原生局内存档的跨实例恢复、旧档升级及极致成就仍待验。原图保留在本地，公开记录只保留哈希和匿名观察。[成就配置与验证范围](achievement-configuration.zh-CN.md#官方运行与待验)

## 《杀戮原塔2》后续接入条件

- **TASK-53 持久恢复。** 先确认账号实际权益与官方恢复条件。项目候选使用自己的模板及结构体注册证据，并在同一候选验证首次默认值、正常退出后重建、断线、退关、进程回收和旧档增量加载。容量单独记录面板数据量、首次超限拒绝，及超长列表在临场和跨实例读回各保留哪些元素。正式接入需 Owner 另行授权，并在同一候选验证 Run 身份、牌 UID 与升级、遗物计数和随机状态。Boss 历史、跨局留卡、Neow 上局条件和胜利资格按原任务单列。同实例中断恢复由 TASK-76.1 与 TASK-38 承接。
- **TASK-45 原生成就。** 先确认账号实际成就权限，并由 Owner 逐项批准 46 个候选的条件、名称和图标。正式接入使用项目候选经官方编辑器注册的实际序号。导入后若首次保存更新关卡身份，按新的内嵌 ID、文件哈希和当前序号重建绑定。记录重排、删除重建后的绑定行为。运行证据覆盖触发与查询、重复绝对设置、官方结算、新实例首次读取和重复通知。全部成就在正常可重复游玩中可达，并经官方客户端领取极致成就，才满足该项验收。

同一玩家完成两局验证。第一局在新实例入场时先读 `token` 和成就状态，再触发写入与查询，经官方结果页确认正常结算后离开。第二局进入可证实已重建的实例，首读 `token` 和成就状态，记录结果后退出，全程保持只读。为每局留存实际加载的文件哈希或已发布版本、关卡身份、可核对的实例标识和客户端日志。把同实例短暂掉线重连、退出再进入、进程回收分别记录，项目升级另核对原有身份、已写值和新增项默认值。成就节点返回和上线后玩家页获得记录分别留证。候选静态读回、成就设置分支的打印、结算调用前打印和新实例创建日志分别覆盖各自的步骤。

两项任务在所引的项目基线中已归档为 `Blocked`，各五项验收仍开放。此次工具链在实验副本上的证据独立于正式产品范围、真实账号权益和任务状态。[归档任务及交接基线](https://github.com/FurinyaWorks/Slay-the-Heavens/tree/e7046acc760f5739e068a75eb73a582533a3b2c1/backlog/archive/tasks) · [项目交接](https://github.com/FurinyaWorks/Slay-the-Heavens/blob/e7046acc760f5739e068a75eb73a582533a3b2c1/docs/HANDOFF.md)
