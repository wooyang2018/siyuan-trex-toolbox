# 嵌入 Excalidraw 矢量图

适用场景：用户希望由 Agent 在思源文档中新画一张可继续编辑的 Excalidraw 矢量图（「画一只红苹果」「画一个登录流程图」等）。本文档假设用户已安装思源「嵌入式系列 - Excalidraw」插件（`siyuan-embed-excalidraw`，作者 Yuxin Zhao）。

核心机制：Excalidraw 的场景数据被无损编码进 SVG `<metadata>` 注释。一张看起来普通的 SVG，既能被任意阅读器渲染，又能被 Excalidraw 重新打开继续编辑。导出或分享后，图像本身仍可独立查看。

## 识别规则

插件依靠文件名前缀和元数据两道闸来识别可编辑的 Excalidraw 图：

1. 文件名必须匹配正则 `^assets/(?:.+/)?excalidraw-.+\.svg$`。`assets/` 下任意层级里、文件名以 `excalidraw-` 开头、扩展名 `svg` 才会显示编辑按钮。
2. 文件内容必须包含 `application/vnd.excalidraw+json` 的 payload。

只满足前者会出现编辑按钮但报错；只满足后者插件根本不识别。`scripts/excalidraw_compose.py` 自动满足条件 2；条件 1 由 `--output` 的文件名负责，basename 不以 `excalidraw-` 开头时脚本会输出 `[warn]`。

插件也支持 `.png`（PNG 通过 `tEXt` chunk 携带场景），本技能的脚本只输出 SVG。SVG 体积可控、可以直接核对，也是插件作者 default.json 使用的格式。

## SVG 嵌入格式

SVG 把场景数据放在根 `<svg>` 下的 `<metadata>` 元素里，用 3 段 HTML 注释包裹：

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="..." width="..." height="...">
  <metadata><!-- payload-type:application/vnd.excalidraw+json --><!-- payload-version:2 --><!-- payload-start -->BASE64_OF_OUTER_JSON<!-- payload-end --></metadata>
  <!-- 真正的图形元素：<rect>、<ellipse>、<text> 等 -->
</svg>
```

`payload-start` 和 `payload-end` 之间那串 base64 解码后是一个 outer JSON：

```json
{"version":"1","encoding":"bstring","compressed":true,"encoded":"<bstring>"}
```

`encoded` 字段是 zlib 压缩后的字节按 latin-1 一对一还原成字符串，不是普通 base64。把它再用 latin-1 还原成字节、`zlib.decompress`、按 utf-8 解码，才能拿到真正的 Excalidraw scene JSON：

```json
{
  "type": "excalidraw",
  "version": 2,
  "source": "https://excalidraw.com",
  "elements": [],
  "appState": { "viewBackgroundColor": "#ffffff", "gridSize": null, "gridStep": 5, "gridModeEnabled": false },
  "files": {}
}
```

要点：

- `<metadata>` 内部三段注释挤在一行最稳。多行也能工作，但少数解析器用单行正则匹配 `<!-- payload-start -->(.*?)<!-- payload-end -->`。
- `payload-version` 当前固定 `"2"`。
- `<svg>` 里的图形元素只给非思源场景预览。思源里点编辑时，Excalidraw 从 metadata 反序列化重建场景，不读 SVG body。
- `siyuan-embed-excalidraw` 的 MIME 校验只判断整张 SVG 文件 base64 后是否包含字面串 `application/vnd.excalidraw+json`，所以 payload-type 注释不能省。

以上格式由 `scripts/excalidraw_compose.py` 自动满足。写在这里是给排查和升级脚本的人看的，不要手拼。

## 创建写入工作流

先把 elements 写成 JSON，再用脚本封装成可编辑 SVG，然后交给已连接的 MCP。

1. 写 elements JSON。
2. 运行 `scripts/excalidraw_compose.py`，得到带 metadata 和几何预览的 SVG。
3. 征得同意后，用 MCP `asset` 上传。`files` 填思源所在机器上的路径，不要填只存在于 Agent 机器上的临时路径。
4. 用 MCP `block` 把 `![说明](assets/...)` 追加到目标文档。路径用上传返回的资源路径，写成 `assets/...`，不要加前导斜杠。

先把 elements JSON 写进一个文件（用编辑器或文件写入工具，例如 `red-apple.scene.json`）：

```json
[
  {"type":"ellipse","x":120,"y":160,"width":200,"height":200,
   "strokeColor":"#c92a2a","backgroundColor":"#fa5252","fillStyle":"solid","strokeWidth":3},
  {"type":"rectangle","x":210,"y":120,"width":12,"height":50,
   "strokeColor":"#5c3a21","backgroundColor":"#8b5a2b","fillStyle":"solid","strokeWidth":2,"angle":0.15},
  {"type":"ellipse","x":225,"y":110,"width":80,"height":40,
   "strokeColor":"#2f9e44","backgroundColor":"#69db7c","fillStyle":"solid","strokeWidth":2,"angle":-0.4},
  {"type":"text","x":160,"y":380,"width":140,"height":30,
   "text":"red apple","fontSize":24,"strokeColor":"#212529"}
]
```

再运行脚本。`<SKILL_DIR>` 是本技能目录；输出路径必须是思源所在机器能读到的位置，因为下一步上传时 `asset` 读的是那台机器上的文件。

```powershell
# Windows
python <SKILL_DIR>\scripts\excalidraw_compose.py --scene-json .\red-apple.scene.json --output .\excalidraw-red-apple.svg
```

```bash
# macOS / Linux
python3 <SKILL_DIR>/scripts/excalidraw_compose.py --scene-json ./red-apple.scene.json --output ./excalidraw-red-apple.svg
```

脚本会补齐 `id`、`seed`、`version` 等字段。自检反向 inflate 通过才退出 0。stdout 形如：

```json
{"output":"<绝对路径>/excalidraw-red-apple.svg","size":2678,"elements":4,"viewBackgroundColor":"#ffffff","selfcheck_ok":true}
```

上传前告诉用户：「准备上传思源机器上的 `<路径>`，是否继续？」大于 10 MB 的文件要单独说明体积。思源会给文件名加哈希后缀，`excalidraw-` 前缀仍保留。文档里的图片地址必须用上传结果里的路径，例如 `![红苹果](assets/excalidraw-red-apple-<时间>-<hash>.svg)`。

### 脚本输入约定

输入 JSON 接受两种形式。

完整 scene 对象，用于自定义背景色等：

```json
{
  "type": "excalidraw",
  "version": 2,
  "source": "https://excalidraw.com",
  "appState": { "viewBackgroundColor": "#fff8e7" },
  "files": {},
  "elements": []
}
```

直接给 elements 数组，背景用默认白底：

```json
[
  {"type":"rectangle","x":50,"y":50,"width":120,"height":80, "strokeColor":"#1971c2","backgroundColor":"#a5d8ff","fillStyle":"solid"}
]
```

每个 element 至少要有 `type`、`x`、`y`、`width`、`height`。`text` 还要有 `text`。`line`、`arrow`、`freedraw` 可以加 `points`。`id`、`seed`、`version`、`versionNonce`、`groupIds`、`frameId`、`boundElements`、`roundness`、`isDeleted`、`locked`、`link`、`updated`、`strokeStyle`、`roughness`、`opacity`、`angle` 由脚本补齐。

| type | 用途 | 额外必需字段 |
| --- | --- | --- |
| `rectangle` | 矩形 | — |
| `diamond` | 菱形 | — |
| `ellipse` | 椭圆或圆 | — |
| `line` | 直线或折线 | `points` 可选，默认起止两点 |
| `arrow` | 箭头 | `points` 可选；`endArrowhead` 默认 `arrow` |
| `freedraw` | 手绘曲线 | `points` |
| `text` | 文本 | `text` |

颜色用十六进制 `#rrggbb`。`fillStyle` 可选 `hachure`、`cross-hatch`、`solid`。脚本生成的预览把前两种也按实心画，思源里点编辑后 Excalidraw 会按真实风格重绘。`angle` 的单位是弧度。

### 自检

脚本生成 SVG 后会立刻反向解出 scene：

- `selfcheck_ok=true`：scene 类型正确、元素数量与输入一致，退出码 0。
- `selfcheck_ok=false`：payload 解不出来，退出码 1。不要继续上传。

stderr 出现 `[warn] basename ... does not start with 'excalidraw-'` 时，改文件名重跑。否则插件不识别。

### 编辑闭环

上传后，用户在思源点图右上角「编辑 Excalidraw」进入编辑器。思源里看到的是 Excalidraw 的手绘风格，比脚本预览多一层抖动，这是 Excalidraw 自己的渲染。用户保存后，插件覆盖同一张 SVG，文件名仍以 `excalidraw-` 开头。

要改已上传的图：重新写 JSON、生成新 SVG、征得同意后再上传。思源会换一个带新哈希的文件名。再用 MCP `block` 把旧图块那一行改成新的 `![](assets/...)`。这一行只有图片语法。

### 禁止事项

- 不要手拼 `<metadata>` 和 base64 payload。`encoded` 不是普通 base64，而是 zlib 再按 latin-1 还原成字符串。手拼容易变成空 elements：MIME 校验通过，点编辑后画布空白。必须走脚本。
- 不要改用 Node 或 Excalidraw 包。这套流程只用 Python 标准库。
- 不要改脚本里的 `_encode_payload` 顺序：`json → utf-8 → zlib → latin-1 → 塞进 outer.encoded → outer json → latin-1 → base64`。换一步编码，思源里打开就会报错。

## 暗黑模式

插件内置一条 CSS：`html[data-theme-mode="dark"] img[src^="assets/"][src*="/excalidraw-"]` 会加上 `filter: invert(93%) hue-rotate(180deg)`。文件名包含 `excalidraw-` 时，暗色主题会自动反色。脚本默认白底浅色，反色后在暗色主题下变成深底。如果专门画了深底图，反色后会变成浅底。去掉 `excalidraw-` 前缀会同时失去编辑能力。

## 常见错误

| 现象 | 原因 | 修复 |
| --- | --- | --- |
| 图像右上角没有编辑按钮 | 文件名不含 `excalidraw-` | 检查 `--output` 的 basename；文档里用上传返回的路径 |
| 有编辑按钮，点击报「非 Excalidraw 图像」 | 缺少 `application/vnd.excalidraw+json` | 脚本必带此 payload。出现说明 SVG 被改写过，重新跑脚本 |
| 有编辑按钮，画布空白或报错 | payload 通过了 MIME 校验，但 `encoded` 不是合法压缩数据 | 走脚本重生成。`selfcheck_ok=false` 时不要上传 |
| 文档里图片显示不出 | 路径写成了 `/assets/...`，或没用上传返回的文件名 | 用返回路径，形如 `assets/<新文件名>` |
| 暗色主题颜色反了 | 所有 `excalidraw-` 图都会被反色 | 保持脚本默认白底，不要为暗色主题画深底 |

## 参考

- 插件仓库：<https://github.com/YuxinZhaozyx/siyuan-embed-excalidraw>
- Excalidraw：<https://github.com/excalidraw/excalidraw>
