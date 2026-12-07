# 多语种扩展包制作与导入规范 v1

## 1. 选择扩展包及导入方式

| `format` | 用途 | 主标识 | 桌面端入口 |
| --- | --- | --- | --- |
| `itpk.course` | 课程清单、场景阅读和课程句组闪卡 | `courseId` | **课程库 → 导入课程 JSON**，选择目录式课程清单或原生端单文件 |
| `itpk.grammar-book` | 分级语法书、章节讲解与联动例句 | `bookId` | **词典 → 词典包与语法书管理 → 导入语法书 JSON** |
| `itpk.dict-pack` | 搜索词头和词形、词条弹窗、词典刷词 | `packId` | **词典 → 词典包与语法书管理 → 导入词典包 JSON** |
| `itpk.wordbook-pack` | 分级或专题词本、按每日额度刷词 | `packId`，书内另用 `id` | 作为 `wordbooks/*.json` 静态资源随发行包部署，应用加载后在**学习本／闪卡**显示 |
| `itpk.phrase-pack` | 分级短语和搭配、语域、双语用例 | `packId`，组和条目用 `id` | 发行资源 `phrases/*.json`，由短语资源接口读取 |

课程、语法书与词典也可从 **设置 → 内容包导入** 选择 JSON，再点「导入内容包」。语法书与词典的 JSON 内容会随登记保存。原生端可将课程模块随 JSON 安装，目录式课程从资源目录读取。词本和短语包走资源加载入口。

五类包统一使用 UTF-8 JSON 和数字 `"schemaVersion": 1`。以对象保存每个包，字符串用双引号，数组保持正确层级。

### 语言、文本与 ID

- `targetLang` 使用带地区的规范 BCP 47 标签，例如 `en-US`、`fr-FR`、`es-ES`、`ja-JP`。本指南的示例使用法语，翻译语言统一为 `nativeLang: "zh-CN"`。同一组资源请写完全一致的语言标签。界面按规范化后的完整标签筛选，`en-US` 和 `en-GB` 对应不同内容集合。
- v1 保留历史字段名。例句的 `it` 填目标语原句，包括英语、法语、西语或日语，`zh` 填中文。词典释义的 `zh` 是字符串数组，课程场景词表的 `zh` 是字符串，词本的 `zh` 可使用两者。
- 包 ID、模块 ID 和语法章节 ID 使用 ASCII 字母、数字、点、下划线和连字符。作为路径一部分的 ID 避免单独的 `.`、`..`，避开 Windows 保留名称及末尾点。标题、词头和例句可用 Unicode。同一课程内保持模块 ID 唯一，同模块内的场景、句组、句子使用稳定的独立 ID。避免不同句组的 ID 只在归一化形式上有区别，例如旧式 `U3.1-g1` 与 `U3.1:1`。
- 已登记的课程、语法书和词典按各自的主 ID 更新登记。修订同一包时保留 ID，避免改动已有模块、句组、句子和语法章节的 ID。发布独立内容时换新 ID，例如 `en_cafe_a1_v1`、`es_cafe_a1_v1`、`ja_cafe_a1_v1`。词本包及其子词本也应保持 ID 唯一与稳定。

[五份 JSON Schema](../schemas/) 定义 v1 发布字段，未知字段会导致 Schema 校验失败。[AI 学习素材包创作提示词](AI_CONTENT_PACK_PROMPT.md) 附 Node.js 校验命令。下文的「必填」基于类型定义、入口校验或资源读取依赖。「可选」表示可以省略。为便于直接加载，示例也填写显示所需的字段。表中 `text` 表示字符串，`text[]` 表示字符串数组，`int` 表示整数。

## 2. 课程包 `itpk.course`

### 课程清单字段

| 字段 | 类型与要求 | 用途 |
| --- | --- | --- |
| `format`、`schemaVersion` | 必填，`"itpk.course"`、数字 `1` | 类型与版本 |
| `courseId`、`title` | 必填，ID、非空 text | 课程登记键与显示名 |
| `targetLang`、`nativeLang` | 必填，非空语言标签 | 学习语种与释义语种 |
| `version` | 必填，非空 text | 内容版本，例如 `"1.0.0"` |
| `subtitle` | 可选，text | 课程卡片副标题 |
| `levelRange` | 可选，text[]，元素为 A1、A2、B1、B2、C1、C2 | 课程等级，可写 `["A1"]` 或 `["A1", "B1"]` |
| `author`、`license` | 可选，text | 作者与内容许可 |
| `defaultAddress` | 可选，text | 默认称呼或语域，例如法语 `vous` |
| `grammarBookId` | 可选，text | 对应语法书的 `bookId`，供语法书视图联动选择 |
| `dictPath` | 可选，text | 目录式课程词典的相对路径。原生端和 Web 端缺省查找 `dict_overlay.json`。 |
| `stats` | 可选，对象。填写时四项均为非负 int | `modules`、`scenes`、`sentences`、`vocab`，供课程卡片展示 |
| `modules` | 目录式可省略，可读课程至少一项。单文件必填。 | 模块目录，字段见下表 |
| `modulesData` | 单文件必填，对象或数组 | 内嵌完整模块，见「原生端单文件导入」 |

| `modules[]` 字段 | 类型与要求 | 用途 |
| --- | --- | --- |
| `id` | 必填，唯一资产 ID | 与模块文件的 `module.key` 完全一致 |
| `order` | 必填，非负 int | 模块排序 |
| `title` | 必填，非空 text | 板块名称 |
| `level` | 可选，text | 模块级别，例如 `"A1-A2"` |
| `dataPath` | 必填，text | 从课程根目录出发，例如 `modules/m01.json` |
| `sentenceCount`、`sceneCount` | 必填，非负 int | 模块的例句数和场景数 |
| `groupCount` | 可选，非负 int | 模块的句组数。建议随模块统计填写，内置课程启动索引会用到。 |

### 模块文件字段

| 层级 | 必填或阅读依赖 | 可选字段 |
| --- | --- | --- |
| 模块根 | `schemaVersion: 1`、`module`（对象，`key` 与清单一致）、`scenes`（对象数组） | `courseId`、`moduleId`（text）。`stats`、`references`、`dict` 见下文。 |
| `module` | `key`。`title` 也必填（text）。 | `no`（number）、`positioning`、`defaultAddress`、`contentVersion`（text），`builtAt`（text 或 null），`audioEngine`（含 text 类型的 `engine`、`model`，或 null），`sources`（`{path, sha256}` 对象数组，两项均为 text） |
| `scenes[]` | `id`、`title`（text），`vocab`、`groups`（对象数组，空词表写 `[]`） | `titleIt`、`intro`（text 或 null），`flags`（含 `priority`、`optional` 两个布尔值） |
| `scenes[].vocab[]` | `term`、`lemma`、`zh`（text） | `article`、`gender`、`tip`（text 或 null），`pos`、`posRaw`（text），`plural`（布尔），`audio`（音频值或 null）。`pos` 可用 `noun`、`verb`、`adj` 帮助显示分组。 |
| `scenes[].groups[]` | `id`、`title`（text），`sentences`（对象数组） | `ordinal`、`tier`（text 或 null），`declaredCount`（非负 int 或 null） |
| `sentences[]` | `id`、`it`、`zh`（text） | `seq`（number），`role`、`roleRaw`、`dir`、`register`、`note`、`q`（text），`address`、`addressRaw`、`tip`（text 或 null），`audio`（音频值或 null），`grammarTags`（text[]），`breakdown`、`grammar_breakdown`（词块数组或 null） |
| 单个拆句词块 | `text`、`note`（text） | 按原句词序逐项写入。两种拆句字段择一，界面优先读 `breakdown`。 |

`role`、`dir` 可记听说角色，`address` 和 `register` 可记称呼或语域，`q` 可保存辅助搜索文本。补充数据结构如下。

| 字段 | 对象结构 |
| --- | --- |
| `stats` | 若填，写非负整数 `scenes`、`groups`、`sentences`。可再填非负整数 `withAudio`、`withBreakdown`、`vocabTables`、`vocabRows`、`vocabAudio`。 |
| `references[]` | `sceneId`（text 或 null）、`title`（text）、`headers`（text[]）、`rows`（text[][]），用于模块参考表 |
| `dict` | 兼容紧凑词典结构。`e` 以词形为键，值为词义对象数组。每项含 `p`（词性），可含 `g`、`ipa`、`fm`、`of`、`fd`、`fe`、`alt`（text）及 `gl`（text[]）。外层可含 `source`、`license`（text）、`coverage`（字符串键对应数值）。发布词典优先使用第 4 节的独立词典包。 |

### 最小可读示例

将以下两份文件保存到同一个课程目录。省略音频时用系统朗读。

`courses/fr_cafe_a1_demo/course.manifest.json`

```json
{
  "format": "itpk.course",
  "schemaVersion": 1,
  "courseId": "fr_cafe_a1_demo",
  "title": "法语咖啡馆入门",
  "targetLang": "fr-FR",
  "nativeLang": "zh-CN",
  "version": "1.0.0",
  "levelRange": ["A1"],
  "grammarBookId": "fr_grammar_a1_demo",
  "modules": [
    {
      "id": "m01",
      "order": 1,
      "title": "咖啡馆",
      "dataPath": "modules/m01.json",
      "sentenceCount": 1,
      "sceneCount": 1,
      "groupCount": 1
    }
  ]
}
```

`courses/fr_cafe_a1_demo/modules/m01.json`

```json
{
  "schemaVersion": 1,
  "module": {"key": "m01", "title": "咖啡馆"},
  "scenes": [
    {
      "id": "cafe",
      "title": "柜台点单",
      "vocab": [{"term": "café", "lemma": "café", "pos": "noun", "zh": "咖啡"}],
      "groups": [
        {
          "id": "cafe-order",
          "title": "点一杯咖啡",
          "sentences": [
            {
              "id": "cafe-001",
              "it": "Un café, s’il vous plaît.",
              "zh": "请来一杯咖啡。",
              "breakdown": [{"text": "Un café", "note": "un 是阳性单数不定冠词。"}],
              "grammarTags": ["fr.a1.articles"]
            }
          ]
        }
      ]
    }
  ]
}
```

### 部署目录式课程

1. 桌面版安装并启动一次后，把示例的整个 `fr_cafe_a1_demo` 目录放在 `%APPDATA%\com.t01.italianstudy\courses\` 下，保留文件名及相对层级。随发行包集成时，可把同样的目录放进发行资源的 `courses/`。两处存在同 ID 时优先读取发行资源。
2. 打开**课程库 → 导入课程 JSON**，选课程目录中的 `course.manifest.json`，将目标学习语言切换为法语，点**进入精读 →**，确认能看到「柜台点单」和例句。
3. 在精读点 **一键迁移到闪卡 → 同步到闪卡 → 前往闪卡**，核对卡组可读取内容。需要章节联动时，按下一节登记语法书，打开相应精读模块建立例句索引，再到章节下方的「经典例句与当前课程实战例句」查看。
4. Web 版将同样的 `courses/fr_cafe_a1_demo/` 放到静态站点资源根目录再登记清单。课内词典可放在 `dict_overlay.json` 或清单的 `dictPath` 指定处。本地文件部署时保留整套相对位置。

### 原生端单文件导入

将清单及模块内容放在同一个 UTF-8 JSON 文件中。从 **课程库 → 导入课程 JSON** 或 **设置 → 内容包导入** 选择文件，切换对应学习语言，再进入精读。

- `modules` 列出全部模块。每项填写 `dataPath`，建议预先填 `modules/<id>.json`。原生安装器会按该规则写入路径。
- `modulesData` 可以是以模块 ID 为键的对象，也可以是模块对象数组。清单 ID、字典键（对象形态）和 `module.key` 完全相同。每个清单模块恰有一份模块数据，模块 ID 忽略大小写后仍须唯一。数组以 `module.key` 配对，与数组顺序无关。
- 原生端把模块和移除 `modulesData` 后的清单写入应用数据目录的 `courses/<courseId>/`，再登记课程。内置 ID `it_daily_b1_v01` 保留。内容相同的文件可重复导入，同 ID 已有不同文件时须使用新 ID。
- 单文件只携带课程 JSON 数据。新课程省略 `dictPath`，需要课程词典时另行导入 `itpk.dict-pack`，声明同一 `courseId`。没有配套录音时省略 `audio` 或设为 `null`，可以使用系统朗读。

~~~json
{
  "format": "itpk.course",
  "schemaVersion": 1,
  "courseId": "fr_cafe_a1_inline",
  "title": "法语咖啡馆入门",
  "targetLang": "fr-FR",
  "nativeLang": "zh-CN",
  "version": "1.0.0",
  "modules": [
    {"id": "m01", "order": 1, "title": "点单", "dataPath": "modules/m01.json",
     "sentenceCount": 1, "sceneCount": 1, "groupCount": 1}
  ],
  "modulesData": {
    "m01": {
      "schemaVersion": 1,
      "module": {"key": "m01", "title": "点单"},
      "scenes": [
        {
          "id": "cafe",
          "title": "柜台点单",
          "vocab": [{"term": "café", "lemma": "café", "zh": "咖啡"}],
          "groups": [{"id": "cafe-order", "title": "点一杯咖啡", "sentences": [
            {"id": "cafe-001", "it": "Un café, s’il vous plaît.", "zh": "请来一杯咖啡。"}
          ]}]
        }
      ]
    }
  }
}
~~~

校验目录式模块文件时，用[课程 Schema](../schemas/course.schema.json) 内的 `#/$defs/moduleData`。

## 3. 语法书 `itpk.grammar-book`

### 字段表

| 字段 | 类型与要求 | 用途 |
| --- | --- | --- |
| `format`、`schemaVersion` | 必填，`"itpk.grammar-book"`、数字 `1` | 类型与版本 |
| `bookId`、`title` | 必填，ID、非空 text | 登记主键与书名 |
| `targetLang`、`nativeLang` | 必填，语言标签 | 语法书语言过滤与释义语种 |
| `packId` | 可选，text | 兼容元数据。登记主键是 `bookId`。 |
| `levels` | 可选，CEFR 等级数组 A1–C2 | 书的覆盖范围 |
| `categories[]` | 可选，`{id, label}`，两项均为 text | 语法分类，章节的 `category` 引用此处 `id` |
| `sourceUrl` | 可选，text | 原始内容出处 URL |
| `chapters` | 必填，对象数组，章节 ID 唯一 | 章节列表 |
| `modules[]` | 可选，兼容数据 | 每项 `id`、`title`、`level`、`markdown`，兼容内置镜像中的章节字段。正文阅读入口使用 `chapters`。 |

| `chapters[]` 字段 | 类型与要求 | 用途 |
| --- | --- | --- |
| `id` | 必填，合法且唯一的 ID | 章节进度、笔记键 |
| `title`、`summary`、`englishBridge` | 可选，text。建议总是填标题。 | 标题、简述及英语对照提示 |
| `order`、`level`、`category` | 可选，number、CEFR 等级、text | 排序、等级、功能分类 |
| `markdown` | 可选，text | Markdown 正文，JSON 字符串里的换行写成 `\n`。 |
| `sections[]` | 可选，对象数组 | `type: "prose"` 配 `text`，`"pitfall"` 配 `title`、`text`，`"table"` 配 `headers`（text[]）及 `rows`（text[][]）。非空时优先渲染结构化正文。 |
| `examples[]`、`courseExamples[]` | 可选，例句对象数组 | 独立编写的例句与课程精选例句 |
| `grammarTags` | 可选，text[] | 匹配课程句子的 `grammarTags`。省略或为空时按章节 ID 查找，跨包推荐复用同一标签字符串。 |
| `references[]` | 可选，`{label, url}`，两项均为 text | 章节引文链接 |

例句对象的 `it`、`zh` 为目标语原文和中文，均用 text。可选 `id`、`source`、`note`（text），`moduleId`、`audioRel`（text 或 null）。内置例句也兼容 `audio` 字符串。`source: "course"` 可标记课程例句。当前外部语法书的内嵌本地音频按当前课程根目录解析，给独立语法书制作示例时可省略音频，或用 HTTPS URL。

### 最小可读示例

保存为 `fr_grammar_a1_demo.json`。导入后在法语语法书里可单独阅读，课程模块建立索引后可用 `fr.a1.articles` 联动上一节的句子。

```json
{
  "format": "itpk.grammar-book",
  "schemaVersion": 1,
  "bookId": "fr_grammar_a1_demo",
  "title": "法语入门语法",
  "targetLang": "fr-FR",
  "nativeLang": "zh-CN",
  "levels": ["A1"],
  "categories": [{"id": "morphology", "label": "词法"}],
  "chapters": [
    {
      "id": "fr.a1.articles",
      "order": 1,
      "level": "A1",
      "category": "morphology",
      "title": "常用不定冠词",
      "markdown": "阳性单数用 **un**，阴性单数用 **une**。",
      "grammarTags": ["fr.a1.articles"],
      "examples": [{"it": "Une table, s’il vous plaît.", "zh": "请给我们安排一张桌子。"}]
    }
  ]
}
```

## 4. 词典包 `itpk.dict-pack`

### 字段表

| 字段 | 类型与要求 | 用途 |
| --- | --- | --- |
| `format`、`schemaVersion` | 必填，`"itpk.dict-pack"`、数字 `1` | 类型与版本 |
| `packId`、`title` | 必填，ID、非空 text | 登记主键与词典名 |
| `targetLang`、`nativeLang` | 可选，语言标签 | 省略时桌面使用 `it-IT`、`zh-CN`。非意语词典显式填写。 |
| `courseId` | 可选，课程 ID | 指定来源课程，精读单词详卡用它筛选对应课程的词典。主词典仍可按目标语言汇总词条。 |
| `license`、`source`、`sourceUrl` | 可选，text | 许可、来源名、来源 URL |
| `entries` | 必填，1–50,000 个词条对象 | 大词库可拆分为多个不同 `packId` 的包。 |

| `entries[]` 字段 | 类型与要求 | 用途 |
| --- | --- | --- |
| `word` | 必填，非空 text | 词头或收录的词形 |
| `lemma`、`formOf`、`alternativeOf` | 可选，text | 原形、所属原形、等价词形，可用于查词和跳转。 |
| `pos`、`gender`、`article`、`ipa` | 可选，text | 词性、性、冠词及国际音标 |
| `zh`、`en` | 可选，text[] | 中文、英文义项 |
| `forms`、`examples` | 可选，text[] | 变位或其他词形，词典附带的文字例句 |
| `note` | 可选，text | 编写者的用法提示 |
| `formDescription`、`formDescriptionEn` | 可选，text | 词形说明及英语对应说明 |
| `audio` | 可选，text | 本地音频相对路径或 HTTP(S) URL，独立词典可省略以使用系统朗读。 |

课程内专属补充词典建议使用同样的标准包结构并指明 `courseId`。词条归一化兼容少量历史字段（如 `p` 对应 `pos`，`gl` 对应 `en`，`audioUrl` 对应 `audio`）。新包按上表编写，可把不同义项写进同一词条的释义数组。

### 最小可查示例

保存为 `fr_cafe_dict_demo.json` 后导入，切到法语，搜索「咖啡」或 `café`。

```json
{
  "format": "itpk.dict-pack",
  "schemaVersion": 1,
  "packId": "fr_cafe_dict_demo",
  "title": "法语咖啡馆词典",
  "targetLang": "fr-FR",
  "nativeLang": "zh-CN",
  "entries": [
    {
      "word": "café",
      "lemma": "café",
      "pos": "名词",
      "article": "un",
      "ipa": "/kafe/",
      "zh": ["咖啡", "咖啡馆"]
    }
  ]
}
```

## 5. 词本包 `itpk.wordbook-pack`

### 字段表

| 层级 | 字段 | 类型与要求 |
| --- | --- | --- |
| 根 | `format`、`schemaVersion` | 必填，`"itpk.wordbook-pack"`、数字 `1` |
| 根 | `packId`、`title` | 必填，非空 text。使用唯一的包 ID。 |
| 根 | `targetLang`、`nativeLang` | 必填，可规范化的语言标签 |
| 根 | `wordbooks` | 必填，词本对象数组 |
| `wordbooks[]` | `id`、`title`、`description` | 必填，非空 ID、非空标题、text 类型的简介。简介可为空字符串。 |
| `wordbooks[]` | `level`、`targetLang` | 必填，A1–C2 和与包一致的语言标签 |
| `wordbooks[]` | `entries` | 必填，词条对象数组 |
| `entries[]` | `word`、`zh` | 必填，非空词头与中文释义，释义可为 text 或 text[] |
| `entries[]` | `lemma`、`pos`、`ipa`、`note` | 键必填，值为 text 或 null |
| `entries[]` | `moduleId`、`sceneId` | 键必填，值为 text 或 null。有关联课程时可填来源模块和场景。 |
| `entries[]` | `audio` | 键必填，音频值或 null。对象形式至少含 text 类型的 `src`。 |

### 最小可加载示例

保存为发行资源目录中的 `wordbooks/fr_default_wordbooks_demo.json`。

```json
{
  "format": "itpk.wordbook-pack",
  "schemaVersion": 1,
  "packId": "fr_default_wordbooks_demo",
  "title": "法语分级词本",
  "targetLang": "fr-FR",
  "nativeLang": "zh-CN",
  "wordbooks": [
    {
      "id": "fr_a1_cafe_demo",
      "level": "A1",
      "title": "A1 咖啡馆用语",
      "description": "点单常用词",
      "targetLang": "fr-FR",
      "entries": [
        {
          "word": "café",
          "lemma": "café",
          "pos": "名词",
          "ipa": "/kafe/",
          "zh": "咖啡",
          "note": null,
          "audio": null,
          "moduleId": null,
          "sceneId": null
        }
      ]
    }
  ]
}
```

桌面打包时，将词本与其他 `wordbooks/*.json` 一起放进发行资源的 `wordbooks/`。重启后切换法语，在 **学习本 → 内置分级词本** 选择「A1 咖啡馆用语」，开启「推送到闪卡」，再点「开始刷卡」。Web 版将文件放进静态资源 `wordbooks/`，并在 `wordbooks/index.json` 列出文件名，例如 `{"packs":["fr_default_wordbooks_demo.json"]}`。索引也支持直接写数组，列表项可写文件名或 `{"path":"文件名.json"}`。

## 6. 短语包 `itpk.phrase-pack`

| 层级 | 必填字段 | 类型与要求 |
| --- | --- | --- |
| 根 | `format`、`schemaVersion`、`packId`、`targetLang`、`nativeLang`、`title`、`groups` | 固定格式和数字 `1`，稳定 ID，语言标签，标题，组对象数组 |
| `groups[]` | `id`、`title`、`level`、`phrases` | 前三项为字符串，组 `level` 可写 `"A1-A2"`，`phrases` 为条目数组 |
| `phrases[]` | `id`、`it`、`zh`、`level`、`register`、`exampleIt`、`exampleZh`、`note` | 全为字符串。条目 `level` 只能是 A1–C2 单级。两组历史字段分别写短语和例句的目标语及中文，`register` 写语域，`note` 写用法提示 |

~~~json
{
  "format": "itpk.phrase-pack",
  "schemaVersion": 1,
  "packId": "fr_cafe_phrases_a1_v1",
  "title": "法语咖啡馆短语",
  "targetLang": "fr-FR",
  "nativeLang": "zh-CN",
  "groups": [{
    "id": "cafe",
    "title": "柜台点单",
    "level": "A1",
    "phrases": [{
      "id": "fr-cafe-001",
      "it": "s’il vous plaît",
      "zh": "请",
      "level": "A1",
      "register": "礼貌／通用",
      "exampleIt": "Un café, s’il vous plaît.",
      "exampleZh": "请来一杯咖啡。",
      "note": "可放在请求句末，也可用来引起对方注意。"
    }]
  }]
}
~~~

将文件放进发行资源的 `phrases/`。Web 静态部署将它放进相同目录，在 `phrases/index.json` 中登记，例如 `{"packs":["fr_cafe_phrases_a1_v1.json"]}`。索引也可写成直接数组，列表项可写文件名或 `{"path":"文件名.json"}`。开发时资源目录为 `assets-built/phrases/`。

## 7. 音频路径与语音回退

1. **课程相对路径**。建议用 `audio/sentences/m01/cafe-001.mp3`、`audio/vocab/m01/cafe.mp3`，将文件放入同一课程根目录。课程清单的 `dataPath` 也使用同样的相对路径规则。分隔符用 `/`，文件名保留实际大小写。避开绝对路径、盘符、空路径段、点段、反斜杠、百分号、冒号、`?`、`#`、控制字符和 Windows 保留文件名。
2. **格式**。桌面音频加载器识别 `.mp3`、`.ogg`、`.m4a`、`.wav`、`.aac`、`.flac`、`.opus`，还会检查真实文件是否位于授权资源目录内。跨设备发布优先选 MP3，并在目标设备试听。
3. **字段**。课程例句和词表以及词本用 `audio`，可填路径字符串或对象，例如 `{"src":"audio/vocab/m01/cafe.mp3","present":true}`。对象还可带 `say`（text）、`voiceName`、`voiceGender`（text 或 null）作为元数据。`present: false` 跳过录音。词典用 `audio` 字符串，语法例句优先读 `audioRel`。
4. **独立资源与远程音频**。词典、词本和语法书里的本地音频需要可定位的课程资源上下文。使用 TTS 时，通用词典可省略 `audio`，词本显式填 `audio: null`。两者都可填写不带账号密码的 HTTPS 音频 URL。远程音频需要联网。
5. **内置旧路径**。默认意语课程的 `audio/v0.1/...` 兼容应用层共享音频目录。新课程使用自己的课程相对路径。音频缺失、路径解析失败或媒体播放失败时，播放器会尝试系统朗读，优先使用相同地区的语音，其次匹配语言前缀。

## 8. 常见校验错误与交付前检查

| 现象或错误 | 处理 |
| --- | --- |
| 无法识别内容包格式、JSON 无效 | 确认 JSON 无注释或尾逗号，`format` 完全匹配，`schemaVersion` 是数字。词本和短语包请走资源加载入口。旧式 `itpk.content-pack` 和备份 JSON 各有独立用途。 |
| `missing or invalid ...`、`invalid ... ID` | 检查主 ID、标题、必填语言、课程 `version` 的类型和空值，检查 ASCII ID 字符及实际包目录名。 |
| 模块 ID、顺序或数量字段不完整 | 从「课程库」导入时会校验模块 `id` 唯一，检查标题、非负整数 `order`／`sceneCount`／`sentenceCount`，以及已填写的 `groupCount`。核对清单统计与实际例句。 |
| 课程已显示，精读提示「无法读取该模块」 | 检查资源根、课程目录名、`course.manifest.json`、`dataPath` 和文件是否配套。`module.key` 要等于清单模块 ID，模块根有 `schemaVersion: 1` 和 `scenes` 数组。 |
| `duplicate chapter ID` 或语法书无正文 | 章节 ID 全书唯一，正文写入 `chapters` 下的 `markdown` 或 `sections`。重新登记前保持已有章节 ID。 |
| 词典提示词数或词条错误 | 检查 `entries` 为 1–50,000 项，每项有非空字符串 `word`。核对释义数组与语言筛选。 |
| 词本没出现或词数为零 | 检查资源根、Web 索引与 `targetLang`，每本的 `targetLang` 要与包一致。可为 null 的字段缺少键时，补上显式 `null`。确认至少有一本词本，并为每本提供实际条目。 |
| 语法章未显示课程例句 | 在同一目标语言下打开课的精读模块建立索引，核对句子标签与章节标签。关联失败时先看语法书自身的 `examples` 是否正常。 |
| 音频回退到系统朗读或无声 | 检查相对路径、实际文件、可播放格式和目标语音。词本或词典如引用本地音频，再检查所能定位的课程是否正确。 |
| 导入后该视图仍为空 | 将「目标学习语言」切换为包的完整标签，如 `fr-FR`。检查主 ID 是否冲突，以及词本所在的实际加载根。 |

交付前先用一条真实例句、一个词条和一章语法验证读取链路，再扩充内容。用新 ID 试装，确认精读、中文查词、词本刷词、语法标签联动和有声／无声两种路径。样例来自同一法语语境，制作其他语种时应同步调整目标语言、稳定 ID、内容文本和音频文件。实际字段可对照 [内置课程清单](../assets-built/courses/it_daily_b1_v01/course.manifest.json)、[课程模块](../assets-built/courses/it_daily_b1_v01/modules/m03.json)、[课程词典](../assets-built/courses/it_daily_b1_v01/dict_overlay.json)、[内置语法书](../assets-built/grammar/it_grammar_a1_b2_v1.json)、[内置分级词本](../assets-built/wordbooks/it_default_wordbooks_v1.json)及[内置短语包](../assets-built/phrases/it_phrases_a1_b1_v1.json)。

## 边界与限制说明

- 单文件模块安装由原生端提供。Web 版仍需放置目录式课程的模块文件。词本和短语包使用资源加载器。当前前端暂无短语学习视图，也未提供这两类素材的图形导入入口。
- 原生端分别采用第一个含 `.json` 文件的 `wordbooks/` 和 `phrases/` 目录，发行资源优先于应用数据目录。新增包应与同类内置包放在同一发行资源根。原生加载器逐一读取该目录的 `.json` 文件，保持文件有效。
- Schema 不检查跨文件路径存在性、ID 字段的跨项配对、统计值或引用完整性。发包前还应在应用中核对精读、查词、词本和语法标签联动。语法数据可写 C1/C2，当前专用等级筛选为 A1–B2。
