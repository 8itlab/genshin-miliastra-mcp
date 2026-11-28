# 局内存档 GIL 离线读回

源基线 `FurinyaWorks/genshin-miliastra-mcp@59c576e41632a6bf6781bbca83a676d0da0374ec`。本工具从 GIL 副本读取配置。适用的验收层级是离线声明、库注册和节点定义一致性。官方导入、官方运行、容量测量和跨实例持久性仍待独立实测。

## 调用

在已运行 `npm ci` 的仓库根目录执行。集成的 MCP 工具接收相同参数，见 `scene_inspect_save_config` 和 `scene_validate_save_config`。

```sh
MILIASTRA_ALLOW_LIVE_WRITE=0 node --input-type=module <<'JS'
import {inspectSaveConfig,validateSaveConfig} from './src/scene/save-config.mjs';
const mapPath='knowledge/samples/gil/mhg6ak9g62oy_字典与结构体.gil';
console.log(inspectSaveConfig({mapPath}));
console.log(validateSaveConfig({mapPath,expected:{structures:[],template:null}}));
JS
```

可将 `expected` 替换为以下声明。结构体名称按集合比较，成员按顺序比较。在核验增量版本时，为完整的成员列表填写旧版已读回的 `memberId`，并在对应结构体上填写旧版的 `structId` 和 `internalId`。新增成员的 `memberId` 可省略。三个 ID 均使用同一实验关卡的读回值。当前仍可用这个声明定位缺失的模板或未知的列表上限。

```json
{
  "structures": [{
    "name": "STH_EXP_SAVE_ROW",
    "fields": [
      {"name":"schema","type":"整数","default":0},
      {"name":"token","type":"整数","default":0},
      {"name":"flag","type":"布尔值","default":false},
      {"name":"label","type":"字符串","default":""},
      {"name":"samples","type":"整数列表","default":[0,0],"innerLength":2}
    ]
  }],
  "template": {"name":"STH_EXP_SAVE_V1","enabled":true,"entries":[{"structure":"STH_EXP_SAVE_ROW","outerLength":1}]}
}
```

- `inspectSaveConfig` 核对 GIL 文件种类 `2`，读取地图标识、`f10.f6` 双镜像结构体、配置 ID、内部索引、成员 ID 和类型。默认值当前解码 GUID、整数、布尔值、浮点数、字符串和整数列表的已知载荷形态。其余类型或未识别值标作 `unknown`。整数列表可读回 `encodedDefaultLength`，平台 `innerLength` 仍待实测。
- `libraryRegistered` 表示已观察布局中的 `f6` 库条目是否按配置 ID 注册。无该区或无法读取返回 `null`。`nodeReferences` 给出 `f10.f2` 中结构体 ID 同时匹配角色链接和有类型节点引脚的拼装、拆分和修改定义 ID。
- 模板区没有模板记录时返回 `templateStatus: "absent"`。模板 ID、名称可读时返回 `"observed"`，并通过 `f6` 中类型 `31` 页签的 `4400` 条目核对注册。遇到无法读回的记录、未知布局，或没有模板记录却存在 `4400` 注册时，返回 `"unknown"`，可读记录仍保留在 `templates`。具名模板可只声明 `expected.template.name` 和可选 `templateId`，用于核对身份、名称和注册。具体条目、启用状态和玩家变量仍待取证。
- 对比同一实验关卡连续导出时，查看 `evidence.saveLibrary`。它记录根字段 `f31` 的有无，每个 `f31` 与 `f31.f1` 完整 wire 字段的 SHA-256，以及其直接子字段的编号、线型和次数。`fields: null` 表示对应载荷无法解析为 Protobuf 字段。遇到无法读取或重复的 `f31`，`templateRecordCount` 为 `null`，仍可核对独立可读的结构体证据。指纹变化只表明字节变化。
- `validateSaveConfig` 逐项返回 `verified`、`mismatch` 或 `unknown`。每个声明的结构体还须有库注册和三个各自唯一的结构体节点定义。任何已知不符时总状态为 `mismatch`，其余无法核对的声明为 `unknown`。`verified` 只覆盖调用的 GIL 与声明。`evidence.fileSha256` 是读取时的文件哈希，`officialImport` 与 `persistence` 为 `unknown`。
- 声明校验拒绝未知字段类型、重复结构体名称或 ID、重复成员名称、错误默认值及超过已声明内层长度的默认列表。采用公开的结构体成员数 `50`、模板结构体条目数 `100`、外层长 `200`。参考 [编辑项范围限制](https://act.mihoyo.com/ys/ugc/tutorial/detail/mh74ae9fsg8i)。

## 字节证据

| 来源 | SHA-256 与观察 |
| --- | --- |
| 官方教学 GIL `mhg6ak9g62oy_字典与结构体.gil` | `370f5c3c0d57f363f9172c420981c85976e1ad2b1c7abe596b65a5b0ff3b84e5`。基础结构体 `1077936130` 有 `4100` 类库注册和三种节点定义。无原生存档结构体及模板。 |
| MCP 仓库 48 个教学 `.gil`，16 个测试 `.gil` | 64 个均为 GIL 种类 `2`。其中 43 个有空的 `f31`，21 个没有 `f31`。无填充的模板记录。 |
| Ayaya `ingame_save_structs_bootstrap.gil` | `4c266aee309d6e0b48823e68ca14142fe89ff238bfeed859936764c72fa67289`。`f10` 切片，三个结构体带原生类别 `2`，配置 ID 为 `1077936129`、`1077936130`、`1077936131`，对应的三个角色节点组为 `1610612761–1610612763`、`1610612764–1610612766`、`1610612767–1610612769`。缺完整地图库和模板。固定 Ayaya 源 SHA `189cb6aa6f5a060ce5791bc77412f0073cbcc51f` 的 26 个跟踪 `.gil` 中无填充模板。 |
| Ayaya 兼容性试验副本 | `4bec12b0069fe87ec51eb8ad7bed4d47552f7d105b16de4b0093f72efb3979f1`。见下文。 |
| 7.2 隔离关卡首次官方保存 | `c8617e61acb6b10412e8380c3fa48a5d6a5adc0c36f37bf106f3b5193af53775`。`f31.f1.f1` 为模板 ID `1073741825`，`f31.f1.f2.f501` 为编辑器名称「局内存档」，`f6` 的 `31` 类页签新增同 ID 的 `4400` 注册。面板显示启用、容量 `0/10000` 和未选择结构体的占位行，仍缺同模板的关闭和有效条目对照。 |

社区字节调查将 `f31.f1` 指向模板、`f31.f3` 指向试玩数据。仓库教学样本和隔离关卡分别提供空域和模板身份、注册的对照。模板条目、启用开关、玩家存档变量的原生呈现与更新仍缺少逐项对照。参考 [固定社区调查](https://github.com/hang-ZYM/qianxing-format-docs/blob/da39a25cd33c6e5a612e61e1287b3e30d0d9ac09/手册/10_其他内容域.md)。

## 复跑 Ayaya 兼容性试验

在独立临时目录检出 Ayaya `189cb6aa6f5a060ce5791bc77412f0073cbcc51f`。Ayaya 代码和样本遵循 GPL 项目许可，本仓库实现复用 MIT `wire.mjs` 和独立测试夹具。Ayaya 仅用于单独的兼容性试验。以下 `MCP_REPO`、`AYAYA_REPO`、`PROBE_JSON` 分别为 MCP 检出绝对路径、Ayaya 检出绝对路径，以及 STH 实验 `save-probe.json` 的绝对路径。实验来源为 `FurinyaDev/Slay-the-Heavens-Fork-A@985346b545beba4a65e50c8b36aa6f858bc8b2eb` 的 `experiments/native-persistence-probe/save/`。

```sh
case_dir=$(mktemp -d)
python - "$case_dir" "$PROBE_JSON" <<'PY'
import json
import sys
from pathlib import Path

root, spec = map(Path, sys.argv[1:])
fields = json.loads(spec.read_text(encoding="utf-8"))["v1Fields"]
destination = root / "管理配置" / "结构体定义" / "局内存档结构体" / "NativeSaveProbe.py"
destination.parent.mkdir(parents=True)
payload = {"type": "Struct", "struct_type": "ingame_save", "struct_name": "STH_EXP_SAVE_ROW", "fields": [
    {"field_name": f["name"], "param_type": f["type"], "default_value": {"value": f["default"]}} for f in fields
]}
destination.write_text('STRUCT_ID = "probe-row"\nSTRUCT_TYPE = "ingame_save"\nSTRUCT_PAYLOAD = ' + repr(payload) + '\n', encoding="utf-8")
PY
cd "$AYAYA_REPO"
source_gil="$MCP_REPO/knowledge/samples/gil/mhg6ak9g62oy_字典与结构体.gil"
python -X utf8 private_extensions/run_ugc_file_tools.py project import-ingame-save-structs \
  --dangerous --project-archive "$case_dir" "$source_gil" "$case_dir/first.gil"
```

原 CLI 在产出文件前报 `AttributeError`，因为当前包未导出 `_decoded_field_map_to_dump_json_message`。以下诊断只给独立 Python 进程临时补绑定，继续观察这一版本的归档产物。`first.gil` 是临时诊断文件。

```sh
python -X utf8 - "$case_dir" "$source_gil" <<'PY'
import sys
from pathlib import Path

sys.path[:0] = [str(Path.cwd() / 'private_extensions'), str(Path.cwd())]
from ugc_file_tools import struct_def_writeback
from ugc_file_tools.node_graph_writeback.record_codec import decoded_field_map_to_dump_json_message
from ugc_file_tools.unified_cli.main import main

struct_def_writeback._decoded_field_map_to_dump_json_message = decoded_field_map_to_dump_json_message
case_dir, source_gil = sys.argv[1:]
main(['project', 'import-ingame-save-structs', '--dangerous', '--project-archive', case_dir,
      source_gil, str(Path(case_dir) / 'first.gil')])
PY
sha256sum "$source_gil" "$case_dir/first.gil"
cd "$MCP_REPO"
node --input-type=module - "$case_dir/first.gil" <<'JS'
import {inspectSaveConfig} from './src/scene/save-config.mjs';
const result=inspectSaveConfig({mapPath:process.argv[2]});
console.log(result.structureStatus,result.templateStatus,result.issues,result.evidence);
JS
```

工具报告配置 ID `1077936131` 和镜像内部索引 `13`。通过 `wire.mjs` 单独读取产物，两个结构体镜像各有五个成员，默认值依序为 `0`、`0`、`false`、`""`、`[0,0]`。结构体外层仍写着源基础结构体的索引 `11` 和成员数 `3`，由此触发 `UNSUPPORTED_STRUCTURE_RECORD`。三条新定义 `1610612743`、`1610612744`、`1610612745` 的角色链接及引脚正确指向新 ID。新 ID 没有 `4100` 库条目。根字段 `f21` 也发生了字节级变化，源文件哈希保持不变。`f31` 为空。当前证据不支持通过该链路发布结构体或模板写入工具。

## 容量与升级门禁

`10000` 是官方面板的「数据量」上限。样例中的每种标量、列表、字符串默认值和长度权重仍待真实编辑器对照。不要将 `10000` 视为字节数。配置总量超过上限会阻止试玩或发布，官方文档说明运行中的超长列表在存档时只保留前缀。实测需记录编辑器输入拒绝、同实例读回和跨实例恢复各自发生的截断。参考 [局内存档](https://act.mihoyo.com/ys/ugc/tutorial/detail/mhzcw29qjjma)。

升级优先保留已发布模板、结构和成员身份，按官方允许的方式追加条目或成员。配置验证顶多证明当前文件，既有玩家运行数据的恢复需要独立实测。TASK-53 的正式 Schema 等待同一实验关卡身份的官方导入、容量测量、新玩家首次进场、正常退出后新实例、内外层截断、旧档增量加载、断网与强杀收据。实验代码和异常用例复用上面固定的 STH 探针。

## 回归

```sh
MILIASTRA_ALLOW_LIVE_WRITE=0 node --test tests/native-save-config.test.mjs
```

覆盖官方负对照、独立合成正例、错误 GIL 种类、镜像/计数冲突、重复 ID、缺失注册与节点定义、错误节点引脚、不可解码节点、模板区指纹、未知模板布局、结构体与成员身份冲突、声明违规及源文件字节保全。合成夹具只提供离线格式覆盖。`npm run test:host` 包含同一声明在 MCP 和薄 CLI 上的读回比对。
