# 原生成就配置的离线证据

固定基线 `FurinyaWorks/genshin-miliastra-mcp@59c576e41632a6bf6781bbca83a676d0da0374ec`，初始解码与更新实现 `c186ca1f86244ca5014c1134265b1a3c5014f9b5`，`miliastra-mcp@0.1.0`、`genshin-ts@0.2.2`。离线回归使用 `MILIASTRA_ALLOW_LIVE_WRITE=0`，更新目标为工具工作区下的副本。CN 7.2 同关卡对照采自 Windows 官方编辑器。

## 样本与字段

固定基线包含 48 份官方教学 GIL。14 份缺少外围系统域，14 份存在成就域但无普通条目，20 份包含一个相同的默认普通条目。16 份仓库自有 CN 7.1 编辑器 GIL 也包含该条目。官方指南的设置界面和单项编辑界面显示普通成就「默认成就」、序号 2、耀金、计数 10 及极致成就名「默认极致成就」。这组条目显示值和两个独立来源的 GIL 字段一致。[官方指南](https://act.mihoyo.com/ys/ugc/tutorial/detail/mh65jrr2yj3i) · [设置界面](https://act-webstatic.mihoyo.com/ugc-tutorial/knowledge/cn/zh-cn/mh65jrr2yj3i/2b7cccdb-2865-4386-8630-eac736b78d04.png) · [单项编辑界面](https://act-webstatic.mihoyo.com/ugc-tutorial/knowledge/cn/zh-cn/mh65jrr2yj3i/646ba58e-6932-42cb-ad4b-cd513e367ebc.png)

| 写入前字段路径 | 读回语义 | 样本值 |
| --- | --- | --- |
| `f25.f3` | 成就域 | 周边系统内的消息 |
| `f25.f3.f2` | 待定位 | 初始总开关关闭和单独开启后的样本均为 `1` |
| `f25.f3.f3` | 极致成就显示名 | `默认极致成就` |
| `f25.f3.f4[]` | 普通成就条目 | 一条 |
| `f25.f3.f4[].f1` | 普通成就序号 | `2` |
| `f25.f3.f4[].f2` | 普通成就名称 | `默认成就` |
| `f25.f3.f4[].f3` | 普通成就稀有度码 | `1` 对应耀金。CN 7.2 的已见新建条目省略该码，界面同样显示耀金。 |
| `f25.f3.f4[].f4` | CN 7.2 普通成就描述 | UTF-8 文本 `EXP desc`，新建时空白并省略该字段。 |
| `f25.f3.f4[].f6` | 普通成就计数门槛 | `10` |
| `f25.f3.f5` | CN 7.2 成就总开关 `enabled` | 已确证布局中省略表示关闭，单个 varint `1` 表示开启。 |
| `f25.f3.f6` | CN 7.2 房间结算开关 `allowRoomSettlement` | 已确证布局中省略表示关闭，单个 varint `1` 表示开启。 |

[社区格式资料](https://github.com/hang-ZYM/qianxing-format-docs/blob/da39a25cd33c6e5a612e61e1287b3e30d0d9ac09/%E6%89%8B%E5%86%8C/10_%E5%85%B6%E4%BB%96%E5%86%85%E5%AE%B9%E5%9F%9F.md)只为 `f25.f3` 提供定位线索。Ayaya `189cb6aa6f5a060ce5791bc77412f0073cbcc51f` 的外围系统 UI 使用本地项目字段，其本地测试使用自定义变量模拟成就。`miliastra-ugc@e41e6b9f053fbcc078458b4927c867a04e60cc9f` 将外围系统作为不透明数据处理。`dsh-miliastra@8fc64252694d111f917562952a106cce56b6b36d`、`ugc-tool@ec71022c4695a68a1ea45e3ff4337bfd799b8bdc`、`UGC-File-Generate-Utils@fba7c267a3752d3f0108b30020c46868d56acdd5` 未找到可复用的原生成就配置编解码。实现复用本仓库的 wire 读写及来源计算，借用的外部代码和新增第三方依赖均为零。

| 独立可重跑的仓库文件 | SHA-256 |
| --- | --- |
| 官方教学 `knowledge/samples/gil/mh3id60oxiqw_信号.gil` | `6334e0fdcefd9dc321f9e046e5a5689b44dc1e8f10b70cb0fd918168886a443b` |
| 官方无成就域 `knowledge/samples/gil/mh055pi9lit0_特效.gil` | `4be7e7b35e5e518c009a8696c315188a15ebccd6c2aeb946b83386fdff6086d4` |
| 7.1 编辑器 `tests/fixtures/editor-2026-10-13-camera.gil` | `855599eaa07fda762d5ff34667f3a1de1f7308be6209bc5d125ce3ad36c64a5e` |
| 7.2 编辑器 `tests/fixtures/editor-2026-11-18-terrain-sample.gil` | `c33a11a52a8cdc3878cf4ad89edfdfb6b1f2fd4a0ac502fda83308df9f3359b7` |

7.2 编辑器样本的关卡身份是 `1073742706`，已有普通成就序号 `2`。另对本地编辑器 125 份存档作只读扫描（92 份 `CNRELWin7.2.0`、33 份 `CNRELWin7.1.0`），全部成就域的原始字节一致，域 SHA-256 `a7f3dd23684d16e00ef69961b5544b31720213e6077638a442c7d4db64a40f6d`。这些默认域只提供表中字段的当前版本证据。仓库样本可以独立执行下述回归。

## CN 7.2 官方编辑器对照

隔离实验关卡的官方本地 ID `1073742009`。预制文件经过官方客户端导入和首次保存后，普通成就序号 `2`、名称 `EXP 成就验证` 和计数 `2` 逐字节保持，成就域 SHA-256 `638a31c312604dda5ed74273315d1042a4686669299146849a24170f3796ef2a`。首次保存时内嵌 `f1` 从预制 ID `1073741972` 更新为官方本地 ID。下一次离线更新应读回新文件的哈希和内嵌 ID，再核对该文件中的原生序号。

| 同关卡官方保存 | 文件 SHA-256 | 成就域变化 |
| --- | --- | --- |
| 总开关关闭，房间结算界面开启 | `f22380868803fd4b0fa1bea54ec73f0956dff8210aba9adf01dfc301ebefb6fa` | `f25.f3.f2=1`，域内无 `f5`、`f6`。 |
| 单独开启总开关 | `c23cd19933110113ca9b61cca2a28d56b629a2bcc5e1920c0f27c5ad7652bf3a` | `f2` 保持，增加 `f5=1` 与 `f6=1`。此对照只能确认两字段同时变化。 |
| 单独新增普通成就 | `9b6558ccd08be01211df4e6780de56d788911be3f1b5f77b876b09def401a678` | 新增一项 `f4`，序号 `3`、名称 `默认成就`、计数 `10`、稀有度字段缺省。序号 `2` 和域设置字节保持。 |
| 单独修改序号 `3` 的描述 | `aaf0a0913da7ef140c668864b85ec70e7763e4101de054ce3b618a4e80d92185` | 仅此条目的 `f4` 增加字符串 `EXP desc`。序号 `2`、同项其它属性和域设置字节保持。 |

同一官方客户端的受控开关操作修正了先前按跨样本截图推断的 `f2` 语义。总开关样本同时变化了根域 `f21`、`f46`，新增普通成就样本同时变化了根域 `f46`。这些根域的用途待判定。开关相关字节原样保留，读回以 `null` 表示未确证的状态。新增记录确认了此处的真实平台序号，可按现有映射绑定该记录。该新建条目的稀有度原始码返回 `null`，仅对已见的 CN 7.2 普通条目布局读回默认耀金。

### 两个开关的独立官方对照

以下 `CNRELWin7.2.0` 快照的内嵌关卡 ID 均为 `1073742015`。每组在同一官方本地存档分别记录开关界面与快速保存后的 GIL。

| 对照 | 前件 SHA-256 | 后件 SHA-256 | 成就域变化 |
| --- | --- | --- | --- |
| 总开关从关闭改为开启，房间结算保持关闭 | `adfb1600aaea0739128e5c0c6596b9f96ffb150dcd132c380c08892bc8d3b61e` | `65049fb2f0e77222a1128b3a1e023cac9950e29438e82992cd97cf2f1e6e6529` | 只追加 varint `f5=1`。 |
| 房间结算从关闭改为开启，总开关保持开启 | `3b25e39d6bf412f40031fa908800f26ac53b5d4f4654c9f42bb074b4482c2631` | `05a379785d980be1933a740c022d600531f04600996b1fa43cbed14585413d26` | 只追加 varint `f6=1`。 |

两组原有成就域字段逐字节保持。除根字段 `f25` 外，总开关对照还变更了根字段 `f21`、`f46`，房间结算对照还变更了根字段 `f6`、`f31`、`f46`。这些伴随变化的用途和开关写入条件仍待验证。

### 单条重放的官方导入、首保存和重开

2026-11-29（UTC），将同关卡见证生成的序号 `3` 重放副本导入 `CNRELWin7.2.0` 客户端，官方建立独立本机存档 `1073742014`。随后用编辑器快速保存，退出再打开同一存档，面板显示成就已开启，普通成就序号为 `2` 和 `3`。

| 阶段 | GIL 内嵌关卡 ID | 文件 SHA-256 |
| --- | --- | --- |
| 离线重放副本 | `1073742009` | `66c38e3b25e3a9a9f8023f3d64fcab706e75aef5919d394ea36baadeb6f7b645` |
| 官方导入 | `1073742009` | `99d8ee475a77d7ba4febc4a4972ed9a1d2d1b293deb8338ee406f6b8ead7961d` |
| 官方首保存及重开 | `1073742014` | `0d41cdddeb8bd6c1e1a0f73220676c4c64a17c9e80ec61af07039370ef0f4498` |

导入和首保存的 `scene_compare_achievement_roundtrip` 回执都报告 `byte-identical`，普通条目的新增、移除和字节变动均为空。三个阶段的 `f25.f3` 字段 SHA-256 均为 `fe42c1e5fb76bc471f690f199d334f6de6d0900c9849ca437129cf701335084e`。首保存与重开的文件逐字节相同。此对照验收了同源关卡重放条目在官方编辑器中的保留，单条重放副本的运行与结算仍待验证。

### 同一存档内的普通成就新增、删除和重建

在同一个已重开的官方存档中修改普通成就，每一步快速保存后独立读回。以下文件的内嵌关卡 ID 均为 `1073742014`。

| 官方保存 | 普通序号 | 文件 SHA-256 |
| --- | --- | --- |
| 新增 `4`、`5` | `2, 3, 4, 5` | `e00c63489b6310ae8ff11e2bc2b074041b5fd38827a9528fc2ea3caf3d98f07d` |
| 新增 `6`，面板显示 `5/5` | `2, 3, 4, 5, 6` | `4acb44c434dee29fb738e7d99b378f757c686986e4c417674143b98a2dab1b76` |
| 删除 `6` | `2, 3, 4, 5` | `509ddcdb80d35d44e359d0d58b72e4d41db4b1a820f8bb85f4d870f79e933e38` |
| 重建，官方再次分配 `6` | `2, 3, 4, 5, 6` | `4c3b5807a7e9c6f899627ac3f3023da246a5953c092219c738be45c2e2e2b165` |

新增 `4`、`5`、`6` 的名称依次为 `默认成就_1`、`默认成就_2`、`默认成就_3`，计数门槛均为 `10`，稀有度码与描述均省略。每次保存只改变根字段 `f25` 和 `f46`，成就域内只改变普通条目 `f4[]`，共同条目逐字节保持。删除 `6` 后的完整成就域与首次含 `2, 3, 4, 5` 的存档逐字节相同，重建后又与删除前含 `2, 3, 4, 5, 6` 的存档逐字节相同。

`f46` 在这些快照中有五条记录，每条含两个 varint。首保存和首次新增时出现新首条，前四条旧记录后移。之后的新增、删除和重建各只替换首条。字段含义仍待验证。此例观察到删除最高序号后重建会复用该序号。删除中间序号、空列表首次分配和跨关卡分配仍待验证。删除或重建后须用当前文件哈希和实际序号重新核对成就节点的绑定。

## 模块接入与验证

`inspectAchievements({mapPath})` 要求明确的 `.gil` 路径。返回输入 SHA-256、样本中可读的编辑器标识、GIL `f1` 内嵌关卡身份、普通条目、极致名称和未知字段路径。缺域返回 `configuration: null`。两个开关在 CN 7.2 的已见非空布局中可读，该布局包含唯一的 `f2=1`、非空极致名称及普通成就列表。字段缺省返回 `false`，单个 varint `1` 返回 `true`。重复、其它值或 wire 类型异常时对应开关返回 `null`。其它版本和未确证布局的开关仍返回 `null`。极致序号和图片仍返回 `null`。普通描述在 CN 7.2 可读，字段省略时返回 `null`。报告等级为 `offline-gil`，读回契约版本为 `2`。外层容器种类必须为 2。

`applyAchievements(args, workspace)` 接受 `achievementApplySchema` 校验过的声明式更新。它要求明确确认隔离副本，核对 GIL 内嵌关卡身份和源 SHA-256，且声明中的每个键都通过源 GIL 中的已有序号绑定。业务配置库持有映射和 `configVersion`，模块返回绑定在产物 SHA-256 上的后继映射。`CNRELWin7.1.0` 和 `CNRELWin7.2.0` 支持离线更新已有普通记录的名称和计数门槛。输出副本可以作为下一次增量更新的输入，须同时使用后继映射。名称最多 20 个 UTF-16 码元、门槛 1 至 10 是当前离线试验边界，客户端实际值域仍待测。

`CNRELWin7.2.0` 的定义还可提供 `description`，最多 20 个 UTF-16 码元。空字符串采用官方新建空白描述样本观察到的省略状态，官方界面里主动清空的独立样本仍待采集。将真实序号 `3` 从空描述更新为 `EXP desc` 时，离线产物的成就域和上表官方结果逐字节一致，域外数据保持输入原样。用后继映射重放时无改动，写空描述后读回 `null`，并恢复此例的输入 SHA-256。

空普通成就表里的序号绑定请求返回 `ACHIEVEMENT_BINDING_REQUIRED`，缺少成就域或编辑器版本未经验证时返回 `ACHIEVEMENT_LAYOUT_UNSUPPORTED`。自动新建和序号分配仍待官方编辑器前后样本验证。极致名称可离线读取，写入仍待逐项变更样本。普通条目更新保存原有开关字节，两个开关的写入仍待验证。其它稀有度、极致序号及图片的格式仍为 `unknown`。

### 对比候选与保存读回

先用 `scene_inspect_achievements` 读取两份 GIL 各自的 `sourceSha256` 和 `levelIdentity`。将实际值填入 `roundtrip-args.json`，路径须在 MCP 工作区或已配置的存档根目录内。官方另存后内嵌 ID 变化时，`readback` 使用实际读到的新 ID。

```json
{
  "candidate": {"mapPath": "<候选.gil>", "sourceSha256": "<候选 SHA-256>", "levelIdentity": "<候选内嵌 ID>"},
  "readback": {"mapPath": "<读回.gil>", "sourceSha256": "<读回 SHA-256>", "levelIdentity": "<读回内嵌 ID>"}
}
```

```sh
node scripts/dev/mcp_cli.mjs call scene_compare_achievement_roundtrip roundtrip-args.json
```

`status` 报告 `byte-identical`、`changed` 或 `domain-absent`。两侧 `domainSha256` 分别对应含字段头的 `f25.f3` 原始字节，包含未知字段和顺序。缺失的一侧哈希为 `null`。`ordinary.added`、`ordinary.removed` 和 `ordinary.changed` 按序号列出新增、移除和原始记录字节变化。仅域的字段顺序变化也会得到 `changed`。`levelIdentityChanged` 记录两个内嵌 ID 是否不同。该调用只读取两份文件，官方导入和成就启用由独立证据验证。

### 同关卡复用已登记的普通成就

`scene_copy_issued_achievements` 接受 `mapPath`、`sourceSha256`、`levelIdentity`、`witnessBefore`、`witnessAfter`、`serials` 和 `testCopyConfirmed: true`，可选 `outputName`。两个见证都使用 `{mapPath, sha256}`，三个文件都必须带同一 `levelIdentity` 和关卡标题。见证来源由调用方提供，回执的 `witnessOrigin` 为 `caller-supplied`。工具核对三个 SHA-256 及存档内可见的变化。

当前使用国服 `CNRELWin7.2.0` 的非空普通成就列表。见证后件须比前件仅追加一条默认普通记录，原生序号取自该记录，门槛为 `10`，稀有度和描述省略。名称接受「默认成就」。带后缀的名称要求前件已连续占用「默认成就」和此前的编号，且目标中没有其它序号占用该名称。除成就域和 `f46`，其余见证根字段须原样保持。`f46` 有五条观察到的记录，只有首条的值发生变化。`serials` 填该一个序号。目标须保留同一见证的非普通成就域、原有共同记录及其顺序、`f21` 和前后件任一完整 `f46`。目标中的其它记录、外围、图和存档模板逐字节保持。

输出写入隔离工作区，`copied`、`identical` 分别列出本次复制及已有相同原始字节的序号。读回校验在副本发布前完成，回执包含输入和输出哈希、两个见证哈希及完整可读成就配置。相同输入重复执行返回同一产物。将旧产物用作新目标时，指定独立的 `outputName`，输出须与三个输入分别为不同文件。缺域、空的见证列表、内容不同的共同序号、未知 `f21` 或 `f46` 和不符的新增形态均拒绝。自动分配、跨关卡复用、新建空白成就域和副本官方运行仍待验证。

独立实验关卡 `1073742009` 的受控 `0001` 到 `0002` 见证中，序号 `3` 的副本 SHA-256 为 `66c38e3b25e3a9a9f8023f3d64fcab706e75aef5919d394ea36baadeb6f7b645`，成就域与官方后件相同，输出的其它根字段与目标前件相同。相同输入和已存在该记录的目标均通过幂等验证。之后把序号 `3` 的描述改为 `EXP desc` 的真实保存作为目标时返回 `ISSUED_ACHIEVEMENT_SERIAL_CONFLICT`。

关卡 `1073742014` 删除并重建序号 `6` 的官方快照也已通过实际 CLI 重放。产物 SHA-256 为 `086398101f3fe373f57220f4e561756bc57ce505b785b578f6e189d69d31ef37`。成就域与重建后官方快照相同，域外各根字段保持删除后目标的原字节。该产物的官方导入仍待验证。

### 在节点图中绑定普通成就

`write_graphs` 接受可选的顶层 `achievementBindings`。它把业务键绑定到 `CNRELWin7.2.0` GIL 上已登记的普通成就序号。使用 `scene_inspect_achievements` 获取当前 `sourceSha256`、`levelIdentity` 和普通成就序号，或复用 `scene_apply_achievements` 的 `mapping` 回执。声明本批次实际使用的键即可。新增图槽或改过 GIL 后，先重新读回，再绑定当前输入哈希。

把下面的字段与原有 `mapPath`、`graphs` 一起提交。

```json
{
  "achievementBindings": {
    "sourceSha256": "<输入 GIL SHA-256>",
    "levelIdentity": "1073742009",
    "configVersion": "probe-v1",
    "serials": [{"key": "probe.first", "serial": 2}, {"key": "probe.second", "serial": 3}]
  }
}
```

在完整 Genshin-TS 源码中，将 `achievementSerial('业务键')` 直接放在三个普通成就方法的第二个参数位置。图须通过 `genshin-ts/runtime/core` 导入的 `g.server(...)` 声明，并在 `.on(...)` 或 `.onSignal(...)` 的内联回调里使用其第二个参数调用节点。支持导入别名、链式注册、`const` 图变量和嵌套回调捕获同一参数。编译前会把这个占位替换为已登记的整数。

```ts
import { g } from 'genshin-ts/runtime/core';

g.server({ id: 1073741825, name: '_GSTS_EXP_Achievement' })
  .on('whenUiControlGroupIsTriggered', (event, f) => {
    const player = event.eventSourceEntity;
    f.setAchievementProgressTally(player, achievementSerial('probe.first'), 2n);
    f.changeAchievementProgressTally(player, achievementSerial('probe.second'), 1n);
    if (f.queryIfAchievementIsCompleted(player, achievementSerial('probe.first'))) {
      f.printString('First achievement complete');
    }
  });
```

启用绑定后，工具检查每个成就节点的业务键及编译后的整数序号针脚。未知键、未使用的声明、未登记序号、直接整数、运行时序号或重复图 ID 均会拒绝。整个图批次通过检查后才会写出副本。下一批使用同一组键时，可以直接传入回执里的 `mapPath` 和更新哈希后的 `achievementBindings`。若下一批使用其中一部分键，将 `serials` 缩减到实际使用的键。`achievementBindingVerification` 保留本次输入和输出哈希以及逐图节点证据。省略 `achievementBindings` 时，普通 Genshin-TS 调用沿用现有行为。回执只覆盖静态 GIL 读回，官方导入与运行仍待独立实测。

```sh
MILIASTRA_ALLOW_LIVE_WRITE=0 node scripts/dev/mcp_cli.mjs call write_graphs args.json
```

```sh
npm ci
npm run build:core
MILIASTRA_ALLOW_LIVE_WRITE=0 node --test tests/scene-achievements.test.mjs tests/issued-achievement-transfer.test.mjs
MILIASTRA_ALLOW_LIVE_WRITE=0 node --test tests/host/native-achievements.test.mjs tests/host/mcp-cli.test.mjs
MILIASTRA_ALLOW_LIVE_WRITE=0 npm run test:core
MILIASTRA_ALLOW_LIVE_WRITE=0 npm test
MILIASTRA_ALLOW_LIVE_WRITE=0 npm run test:input-offline
```

```js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyAchievements, inspectAchievements} from './src/scene/achievements.mjs';

const mapPath = 'tests/fixtures/editor-2026-10-13-camera.gil';
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'achievement-probe-'));
const {sourceSha256, levelIdentity} = inspectAchievements({mapPath});
const args = {
  mapPath,
  testCopyConfirmed: true,
  mapping: {
    sourceSha256,
    levelIdentity,
    configVersion: 'probe-v1',
    serials: [{key: 'probe.first', serial: 2}],
  },
  definitions: [{key: 'probe.first', name: 'EXP 成就验证', threshold: 2}],
};
const output = applyAchievements(args, workspace);
const reused = applyAchievements({...args, mapPath: output.mapPath, mapping: output.mapping}, workspace);
console.log(output.mapPath, output.outputSha256, output.changes, reused.changes);
```

运行 `bc22c307-6ef9-42ec-901c-a5a24ab12a7f` 的输出 SHA-256 为 `ac454f23181dffb6a9c08837206d3336f1f1bc734a80153be76cbfdae9df6a57`。复跑同一产物得到同 SHA-256 和空变更。`scripts/dev/savediff.mjs` 对照只显示序号 2 的名称和门槛字段改变。定向回归覆盖了未知字段逐字节保留、无域、错误容器种类、重复序号、批量、错误 SHA/身份、非法参数、既有输出冲突、重定向输出路径和原件不变。另有并发同参重放和发布后进程退出回归，均复用同字节产物、清理同工作区暂存链接，拒绝工作区外的硬链接。回执 `static-readback-verified` 限定于离线的真实编辑器样本副本读回。

## 官方运行与待验

国服 7.2 的 MODE 整图携带官方编辑器已注册的普通成就序号 `2` 和 `3`，成功导入为独立本机存档，并经首次保存保留完整的 `f25.f3`，包括序号 `3` 的描述 `EXP desc`。首次保存更新了内嵌关卡 ID，后续成就绑定使用新 ID 和当前文件哈希。空白关卡的新序号分配仍待独立验证。[三份快照与玩家图读回](native-persistence-integration.zh-CN.md#mode-整图的官方导入与首次保存)

旧实验的原生触发、查询和重复绝对设置探针已在固定源 `985346b545beba4a65e50c8b36aa6f858bc8b2eb` 上保全。`run-probe.mjs offline` 重新编译并读回 39 个节点、52 条连线，GIL SHA-256 `13d75d79c55d49a3be4b1b46f25a11feb3303b0a44c16f221a03f35f3780ddd1`。该结果使用合成序号，客户端导入和运行均待验。[旧实验和官方取证步骤](https://github.com/FurinyaDev/Slay-the-Heavens-Fork-A/blob/985346b545beba4a65e50c8b36aa6f858bc8b2eb/experiments/native-persistence-probe/achievements/README.md)

同一独立实验关卡中的官方客户端手动试玩，已在真实序号 `2` 上观察到查询未完成、两次绝对设置 `1`、查询仍未完成、设置到门槛 `2` 后查询已完成，以及进入结算分支。退出再进入及「重新挑战」两项对照的首次查询均未完成。后两次采集时本机存档哈希已偏离基线，「重新挑战」前也没有完成态查询记录。这组日志的启动模式、所用预设和结算结果仍待确认。[试验事件与快照证据](native-persistence-integration.zh-CN.md#官方客户端手动试玩)

在用户确认已上线的测试小版本中，同一玩家首局解锁「EXP 成就验证」，第二局重进只按 `1` 查询后退出。第二局退出后，玩家页仍显示已获普通成就及获得记录。正式第二局的节点查询返回及上传 GIL 的确切哈希仍未知。[已上线小版本的玩家页证据](native-persistence-integration.zh-CN.md#已上线测试小版本的玩家页)

需要当前授权且独立的官方实验关卡。保存前后文件匹配同一关卡并逐项变更，记录权限与编辑器版本、注册后的序号、新建和删除重建行为、名称/描述/稀有度/计数、两开关、极致图标和校验规则。导入候选后保存重开，核对实际序号、配置、探针绑定和实际设置/查询。再按实验矩阵核对正式实例首次节点查询、重复绝对设置、结算和成就记录。极致成就应使用至少五个普通成就、有效名称和图片的独立用例。原生存档跨实例恢复与极致成就仍待独立验收。[官方成就说明](https://act.mihoyo.com/ys/ugc/tutorial/detail/mh65jrr2yj3i) · [执行节点](https://act.mihoyo.com/ys/ugc/tutorial/detail/mhw66orrrfkm) · [查询节点](https://act.mihoyo.com/ys/ugc/tutorial/detail/mhwbqlrw655q)
