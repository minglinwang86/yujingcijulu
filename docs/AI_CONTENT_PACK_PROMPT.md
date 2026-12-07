# AI 学习素材包创作提示词

把下方提示词和所需的 [JSON Schema](../schemas/) 一起交给 Claude、GPT、Gemini 或其他 AI。字段的完整定义和安装步骤见 [多语种扩展包制作与导入规范 v1](PACK_AUTHORING_GUIDE.md)。

## 可复制的提示词

~~~text
请为「语境词句录」创作符合随附 Draft 2020-12 JSON Schema 的 v1 学习素材。

目标语言及地区 = fr-FR（可改为 es-ES、ja-JP、en-US 等）
中文释义语言 = zh-CN
学习等级 = A1
主题 = 咖啡馆点单
包 ID 前缀 = fr_cafe_a1
输出包 = 课程、词典、语法书、词本、短语包（可删减）
课程交付 = 原生端单文件（可改为目录式）
数量 = 1 模块、2 场景、每场景 2 句组、每组 3 句；12 个词条、2 个语法章节、1 个含 12 词的词本、2 组各 4 条短语
录音 = 无实际录音，使用系统朗读

每个包输出一份 UTF-8 JSON。如果能写文件，返回文件名和 JSON 文件。如果只能聊天输出，为每个文件分别提供文件名和一个完整 JSON 代码块。JSON 内使用双引号、数字和 JSON 原生布尔值，禁止注释、尾逗号、占位符和 Schema 未声明的字段。

根对象都写数字 schemaVersion = 1、非空 title、目标语及中文的语言标签。每个包使用其固定 format 和主 ID 字段。所有主 ID 与模块 ID 用 ASCII 字母、数字、下划线、点或连字符，避免保留文件名及末尾点。已有版本继续使用原有 ID，原生单文件课程变更后发布时使用新 courseId。同一安装集合的 targetLang 完全一致。
历史字段 it、titleIt、exampleIt 填目标语，zh、exampleZh 填简体中文，法语或日语也沿用这些字段名。CEFR 单级仅 A1、A2、B1、B2、C1、C2。只在模块目录或短语组的字符串 level 中用 A1-A2 这样的范围。
为指定地区编写自然、难度相符的原文。译文传达真实对话意图。标明礼貌程度、语域或使用场景。语法用短规则、常见误用和例句解释。词典按词义列出中文，词本只收录能独立复习的词。保留真实来源与许可，未知出处省略相应可选字段。

课程以 modules 列出全部模块。每项填写 id、order、title、dataPath、sentenceCount、sceneCount 和 groupCount。dataPath 写 modules/<id>.json。将模块依序组织为 scenes[].groups[].sentences[]。每个场景带 vocab，允许空词表。单文件将每个完整模块放入 modulesData 对象，对象键、modules[].id 和 module.key 完全一致，一一对应。每个模块都写 schemaVersion、module.key、module.title 和 scenes。省略 dictPath。目录式则省略 modulesData，另存 course.manifest.json 和 modules/<id>.json。
用同一 grammarTags 字符串关联课程例句与语法章节，并将课程的 grammarBookId 填成语法书 bookId。词典需要关联课程时填写相同的 courseId。词本引用同组课程素材时才填写 moduleId 与 sceneId。
无录音时，课程省略 audio 或使用 null，词本写 audio: null，词典和语法例句省略音频字段。独立 JSON 不能携带本地录音，禁用虚构 URL、假文件路径和 Base64 音频。
输出前逐项检查随附 Schema、下文速查表和自检清单。可以运行工具时，用 Ajv Draft 2020-12 校验并修复，报告实际结果。只能生成文本时，说明已做字段自检。
~~~

## 字段速查

所有根对象必填 `format`、数字 `schemaVersion: 1`、`title` 和对应的主 ID。`targetLang`、`nativeLang` 对新语种包都要填写。词典 Schema 兼容省略语言的旧意中词典。

| 包类型与 Schema | 主 ID、容器和条目 |
| --- | --- |
| [`itpk.course`](../schemas/course.schema.json) | `courseId` 和文本 `version`。可读课程写 `modules[]`，单文件另写 `modulesData`。模块必须含 `schemaVersion: 1`、`module: {key, title}` 和 `scenes[]`。场景必填 `id/title/vocab/groups`，词表项必填 `term/lemma/zh`，组必填 `id/title/sentences`，句子必填 `id/it/zh`。课程 `zh` 是字符串。 |
| [`itpk.dict-pack`](../schemas/dict-pack.schema.json) | `packId`、`entries[]` 含 1–50,000 条。词条 `word` 必填，`lemma/pos/ipa/note/audio` 若填为字符串，`zh/en/forms/examples` 若填为字符串数组。新包为词条填写 `zh`。 |
| [`itpk.grammar-book`](../schemas/grammar-book.schema.json) | `bookId`、`chapters[]`。每章必须有唯一 `id`，新包填写 `title/level` 和 `markdown` 或非空 `sections`。`type` 为 `prose` 时配 `text`，`pitfall` 时配 `title/text`，`table` 时配字符串数组 `headers` 和二维字符串数组 `rows`。例句必填 `it/zh`。 |
| [`itpk.wordbook-pack`](../schemas/wordbook-pack.schema.json) | `packId`、`wordbooks[]`。每本必填 `id/level/title/description/targetLang/entries`。每词必填 `word/lemma/pos/ipa/zh/note/audio/moduleId/sceneId`。`zh` 为字符串或字符串数组。没有数据时，`lemma/pos/ipa/note/audio/moduleId/sceneId` 仍保留键并填 `null`。 |
| [`itpk.phrase-pack`](../schemas/phrase-pack.schema.json) | `packId`、`groups[]`。每组必填 `id/title/level/phrases`。每条短语必填 `id/it/zh/level/register/exampleIt/exampleZh/note`，全部为字符串，条目等级为单级。 |

## 交付前自检

- [ ] 每个文件可单独解析，包头、根 ID 和所有必填字段符合对应 Schema。按级别字段区分单级与范围，按包类型区分 `zh` 的字符串和数组。
- [ ] 内容对应目标地区、CEFR 难度及语域。`it` 和 `exampleIt` 保留目标语言原文，释义和翻译为中文。
- [ ] 课程模块清单、内嵌键或文件、`module.key` 一一配对，实际统计与清单一致。场景、组、句和章各用稳定 ID，避免大小写归一化后的冲突。
- [ ] 语法标签、词典课程 ID、词本模块和场景引用都指向实际对象。没有录音的条目按对应包格式省略音频或保留显式 `null`。
- [ ] 原生课程和独立词典、语法书可用界面导入。词本和短语包放入各自的静态资源目录。部署方式与示例一致。
- [ ] Ajv 通过后，用典型场景核查精读、查词、闪卡和语法联动。

## Node.js 校验

使用 Node 24。在仓库根目录运行以下 PowerShell 命令。将末尾参数换成待验文件路径，可一次传入多个文件。验证工具安装在临时目录。对于独立模块，用 `module:路径` 指定参数。

~~~powershell
$validator = Join-Path ([IO.Path]::GetTempPath()) 'study-app-rel0-validator'
npm install --prefix $validator --cache (Join-Path $validator 'cache') --no-audit --no-fund ajv@8.17.1
$env:NODE_PATH = Join-Path $validator 'node_modules'
$check = @'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Ajv2020 = require('ajv/dist/2020');
const ajv = new Ajv2020({strict: true, allErrors: true});
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const validators = new Map();
for (const name of ['course', 'dict-pack', 'grammar-book', 'wordbook-pack', 'phrase-pack']) {
  const schema = read('schemas/' + name + '.schema.json');
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert(ajv.validateSchema(schema), ajv.errorsText());
  validators.set('itpk.' + name, ajv.compile(schema));
  if (name === 'course') {
    validators.set('module', ajv.compile({$defs: schema.$defs, $ref: '#/$defs/moduleData'}));
  }
  console.log('SCHEMA OK', name);
}
for (const arg of process.argv.slice(1)) {
  const moduleFile = arg.startsWith('module:');
  const file = moduleFile ? arg.slice(7) : arg;
  const data = read(file);
  const validate = validators.get(moduleFile ? 'module' : data.format);
  assert(validate, 'Unknown content format in ' + file);
  assert(validate(data), file + ': ' + JSON.stringify(validate.errors));
  console.log('PACK OK', file);
}
'@
node -e $check ./fr_cafe_a1.json ./fr_cafe_dict.json ./fr_grammar.json ./fr_wordbooks.json ./fr_phrases.json
~~~
