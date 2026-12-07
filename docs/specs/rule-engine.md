# 规则引擎内核与内置规则（工单 #1）+ 行为链接入（工单 #25）+ Delete/SelectKey 触发接入（工单 #9）+ 函数替换体预注册（工单 #17）+ compose 去重核验（工单 #6）

规则引擎纯逻辑内核（三触发类建模、Input 类执行）与内置规则数据全量移植。事实源模块：`src/rules/rule-engine.ts`（内核）、`src/rules/default-rules.ts`（数据）与 `src/rules/function-table.ts`（#17 预注册函数表）；测试矩阵：`test/rule-engine-core.test.ts`（机制）、`test/rules-matrix.test.ts`（内置规则）与 `test/function-table.test.ts`（函数表）。#25 行为链接入：`src/ruleBehaviorPipeline.ts`（onInput 触发管线）、`src/ruleBehaviorIntercept.ts`（功能族注册）——作用域判定自 #5 起走 `src/syntaxTreeQuery.ts` 树版查询（原 `ruleScopeFallback.ts` 降级版已删）；测试：`test/ruleBehaviorPipeline.test.ts`、`test/ruleBehaviorIntercept.test.ts`。#9 Delete/SelectKey 触发接入：管线函数与族注册落在上述同两模块（`planDeleteRuleModification` / `planSelectKeyRuleModification` + `06-delete-rules` / `07-selectkey-rules` 族），页面接线在 `src/page-editor.ts` 的 #9 增量块。

## 验收口径

- 内置规则的触发、不触发和边界由匹配矩阵与管线用例覆盖，含捕获组引用与 flags 独立矩阵。
- 函数替换体端到端（#17）：引用形态装载 → 查表注入 → `process` 命中（含捕获组消费：函数表函数消费 leftMatches/rightMatches/selectionText/key 参数矩阵）；未知 ref / 签名失配 / 遗留字符串函数体拒绝装载并上报。
- `npm run compile`（三产物构建 + `tsc --noEmit`）通过。
- 内核零平台依赖：`src/rules/` 下 import 语句扫描断言钉住（仅允许模块内相对 type 导入），禁止 `obsidian` / vsidian SDK / `vscode` / `@codemirror` / vendor 类型 / DOM。
- 动态代码禁令（#17）：src 下禁 `new Function` / `eval` 调用（scaffold 契约扫描钉住，注释行豁免）。

## 上游对照

上游 easy-typing-obsidian v6.0.9（MIT，Yaozhuwa），按内容锚点逐条对照：

| 上游锚点 | 移植落点 | 语义 |
| --- | --- | --- |
| `rule_engine.ts` 枚举 `RuleType` / `RuleTriggerMode` / `RuleScope` | 同名导出 | 字符串枚举值原样（`input`/`delete`/`selectKey` 等），兼容 #14 JSON 序列化 |
| `SimpleRule` / `ConvertRule` / `TxContext` / `ApplyResult` | 同名导出 | 字段与可选性原样；replacement 的函数体字符串形态改为引用对象（偏差 3） |
| `parseOptions` 旗标解析 | `RuleEngine.parseOptions` | d/s/T/r/F/a/t/f/c 语义原样 |
| `normalizeRule`（含 `new Function` 编译函数体） | 同名静态方法 | 匹配面归一原样；函数替换体改为查表注入（偏差 3，`resolveFunctionReplacement`） |
| `getCachedRegex`（左正则尾锚 `(?![\s\S])`、右正则起始匹配、编译缓存含 null 哨兵） | 私有方法 | 原样；缓存失效时机（updateRule 改 match/type/flags）原样 |
| `expandVariables`（`[[n]]` 左组回退右组、`[[Rn]]` 右组、`${SEL}`/`${KEY}`） | 私有方法 | 原样 |
| `process` 主循环（优先级升序、同优先级注册序、enabled/类型/触发模式/作用域/语言门控、首个命中返回） | 公开方法 | 原样 |
| `notifyFunctionError`（5 秒节流） | 私有方法 | 原样，上报通道见偏差 1 |
| `default_rules.ts` `DEFAULT_BUILTIN_RULES` | 同名导出 | 20 条数据逐字段原样（含 `builtin-conv-hw2fw` 默认关）；10 条 F 旗标规则的替换体改为引用形态（偏差 3） |

**四处刻意偏差**（其余逐行对照，不自行 redesign）：

1. **`Notice` 剥离**：上游三处 Obsidian Notice（替换函数解析失败 / 非法正则 / 运行时异常节流上报）改为构造选项 `RuleEngineOptions.reportError(ruleId, message)` 注入回调；`normalizeRule` 增加可选参数承载同一通道。#25 宿主接入时映射到 i18n 通知。
2. **`TabstopSpec` 就地定义**：上游从 `tabstop.ts` 导入（该文件含 CM6 依赖），本模块只保留纯数据形状 `{number, from, to}`。
3. **函数替换体预注册化**（#17，vsidian#405 平台定案）：上游把 F 旗标规则的函数体字符串经 `new Function` 动态编译；本内核删除该路径——附加组件页面 CSP 不放行 unsafe-eval，动态构造必被拦截。`SimpleRule.replacement` 扩展引用对象 `{kind:'function', ref}`，装载时查 `src/rules/function-table.ts` 注入真函数；未知 ref / 签名与规则类型不符 / 遗留字符串函数体 / 引用对象缺 F 旗标一律拒绝装载并 reportError（死替换体兜底）。用户自定义函数体由「规则组件化 fork」承接（ADR-0003）；`RuleEngineOptions.functionTable` 为测试注入面。
4. **Tabstop 语法解析延后到 #14 落地**（已随 #14 恢复）：`parseTabstops`（`$n` / `${n:default}` 形式、默认值内嵌套 `${SEL}`/`${KEY}` 展开、number 升序排序、花括号深度配平）与 `applyReplacement` 尾段（newText 去标记、`cursor` 落 `tabstops[0].from`）逐行对照上游 `rule_engine.ts` L449-509/L645-655。分组导航的执行归 #15；#1 矩阵中 `$0` 相关断言已随 #14 同步更新（字面标记 → 解析后形态）。

## 函数替换体预注册（#17）

决策与备选评估见 [ADR-0003](../adr/0003-function-replacement-preregistered-table.md)；本节为实施形状与规则语法基础（#19 专题文档的扩展锚点）。

### 数据形态

- **字符串字面量**（无 F 旗标）：`replacement: '文本 [[1]] $0'`——模板语义，经 expandVariables（`[[n]]`/`[[Rn]]`/`${SEL}`/`${KEY}`）与 parseTabstops（`$n`/`${n:default}`）后处理，与上游一致。
- **函数引用**（F 旗标配对）：`replacement: {kind:'function', ref:'convFormula'}`，`options` 含 `F`——函数本体是函数表内的真函数（不随规则 JSON 存储与编辑）。上游函数体字符串形态不再是合法装载形态（装载期拒绝 + 通知）。
- **签名配对**：Input/Delete 类规则引用 `text` 签名函数，参数为 `leftMatches`、`rightMatches` 与文档、选区、输入上下文 `context`。SelectKey 类引用 `selectKey` 签名，参数为 `selectionText` 和 `key`。返回 `undefined` 跳过；返回字符串时走与字面量相同的后处理链。

### 内置函数表（ref ↔ 上游规则映射）

| ref | 签名 | 上游规则 id | 语义 |
| --- | --- | --- | --- |
| `autopairInput` | text | ~~builtin-autopair-input~~（#56 清退；函数面保留供用户规则引用） | 键入全角开符号补全配对（$0 落配对间） |
| `autopairJump` | text | builtin-autopair-jump | 右侧恰为配对端时吃掉重复右符 |
| `autopairDelete` | text | builtin-autopair-delete | 删除开符号且右侧为配对端 → 连带删除 |
| `cjkQuoteKey` | text | 本组件 `builtin-cjk-quote-key` | 单次中文引号键输入：左侧无待闭合引号时右引号补对、已有闭引号时跳过 |
| `convFormula` | text | builtin-conv-formula | ￥/$ 组合转行内或块级公式 |
| `convHw2fw` | text | builtin-conv-hw2fw | CJK 后半角标点转全角（默认关） |
| `convLinestart` | text | builtin-conv-linestart | 行首 》 转引用、行首 、 转斜杠 |
| `fw2hwDouble` | text | builtin-fw2hw-double | 连续两个相同全角标点转半角 |
| `selWrapCjkBrackets` | selectKey | ~~builtin-sel-wrap-cjk-brackets~~（#56 清退；函数面保留供用户规则引用） | 选中后键入《（配对括号包裹 |
| `selWrapQuotes` | selectKey | builtin-sel-wrap-quotes | 选中后键入全角引号配对包裹 |
| `selWrapSymbols` | selectKey | builtin-sel-wrap-symbols | 选中后键入【¥￥包裹 []/$$ |

函数语义与上游函数体逐条对照（参数签名、捕获组消费、返回串标记、undefined 跳过）；仅两处无害收紧：上游对映射表缺键直接下标触发 TypeError 走运行时异常路径，本表显式返回 undefined（触发正则保证键在场，实际不可达）。

### 自定义函数路径（组件化 fork）

需要函数表之外的自定义变换函数时：fork 本组件（或做成小组件 VSIX）→ 把真函数加入 `src/rules/function-table.ts` 并登记 ref（保持 ref 唯一、签名与消费规则类型配对）→ 规则 JSON 按 ref 引用。函数经同一构建桥打包在场，天然满足 CSP。规则管理 UI 的函数提示文案即此引导。

## 平台映射

- **作用域判定可注入**（核心设计决策）：上游 `detectRuleScope` 经 `syntaxTree` 判行类型；vsidian live 编辑器的 `experimental.cm6.language.syntaxTree` 恒为未解析空树（vsidian#406 已知边界）。内核因此不做任何语法树判定——`TxContext.scopeHint` / `scopeLanguage` 由调用方注入：#25 行为链接入时传文本正则降级版判定，**#5 起已换传树版**（`syntaxTreeQuery.detectScopeViaQuery`，经管线 options.scopeQuery 注入；查询缺席且非 All 规则在场 → 不接管）。**内核零改动承诺兑现**——换传只动注入缝，引擎侧无任何变更。
- **`TxContext` 对齐行为链驱动面**（#25 消费）：`docText` ↔ `snapshot.text`（LF 坐标，已含本次输入）、`selection` ↔ 光标区间、`changeType` ↔ `userEvent`（`input.type` / `input.type.compose` / `delete.*` 白名单；Tab 触发模式对应 `changeType: 'tab'`）、`key` ↔ SelectKey 触发键。`replaced` 字段（被替换选区）不进内核——SelectKey 的包裹目标在 #9 管线里转成 `selection` + `key` 传入。
- **`ApplyResult` 对齐行为链计划**：`matchRange` + `newText` → `changes`（`{offset, length, text}`）；`cursor` / `tabstops` → `selection`（#14 已落地 tabstop 语法解析，#15 把 tabstop 组转多光标选区）。
- **规则 JSON 持久化**（#14 消费）：`SimpleRule` 即序列化形态，`loadFromFiles` 为装载入口，`ctx.storage` 读写 `builtin-rules.json` / `user-rules.json`。函数引用对象随 JSON 序列化（`sanitizeSimpleRule` 收口见 [rules-storage.md](rules-storage.md)）。

## 已知边界

- **规则计数**：票面「22 条」为计数口径偏差——上游 v6.0.9 `default_rules.ts` 实测 **20 条**（id 集与六语言包 `builtinRuleDescriptions` 键集一致，`grep -c "id: 'builtin-"` 实证）。按全量口径移植 20 条，测试矩阵同步覆盖 20 条。
- **`$0`/`$1` 占位符解析已随 #14 恢复**（#1 时暂缓的边界）：`applyReplacement` 尾段恢复上游 `parseTabstops` 语义——newText 去标记、`tabstops` 填充文档绝对坐标（`matchRange.from + 已产出文本长度`）、`cursor` 落最小编号占位符起点（无占位符时取替换区间起点 + 文本长度）。矩阵中 `$0` 相关断言已同步更新。分组导航的执行（Tab/Shift-Tab 跳转、`$0` 收尾语义）归 #15。
- **上游数据怪癖原样保留**（不擅自放宽）：`builtin-autopair-input` 触发类 `[（《「『“”‘’《]` 不含 `【`（替换表却含 `【` 的映射）；`builtin-conv-linestart` 的 `、` 分支替换体无尾随空格（`[[1]]/$0`）；`builtin-quote-convert` 连续 `>` 的归一形态为 `>> $0`（贪婪回溯后 `[[1]]` 只含首个 `>`）。
- **正则引擎差异**：未发现——内置规则用到的 lookbehind（chrome62+ / node9+）、反向引用、`\u` 范围类在 chrome114（页面产物下界）与 node18（宿主 / vitest）均一致支持。后续 #14 用户规则引入任意正则时如有差异，在测试注释记录。
- **函数替换体不再有动态代码路径**（#17 落地，取代 #1 时代的 `new Function` 边界）：预注册表是函数替换体的唯一装载形态，vitest 与真实 webview 行为一致（都是查表注入，无环境分支）。#25 报告的「6 条 Input 函数体规则 CSP 静默降级」场景已根治；动态代码禁令由 scaffold 扫描钉住（src 禁 `new Function`/`eval` 调用）。遗留字符串函数体（F 旗标 + 字符串，#17 前序列化数据或上游导入）装载期拒绝并通知，存储侧原样保留（数据不丢）。
- **description 字段 i18n**（#19 已落地）：`default-rules.ts` 存储中文描述；规则管理页列表预览优先查 `src/i18n/` 的 `builtinRuleDescriptions`，存储数据不随语言改写。
- **用户正则无回溯防护（审查 C-P2-1，上游同款继承）**：引擎对用户规则的正则源直接 `new RegExp` 编译执行，无超时/步数防护——灾难回溯正则（嵌套量词作用于重叠字符集，如 `(a+)+b` 对长串 `aaaa...a`）在病态输入下可长时间占住匹配（输入路径在页面主线程，表现为输入卡顿）。上游 easy-typing 同款行为；JS 正则引擎无中断机制，工程化防护（RE2 方言、worker 化匹配）超出移植范围。用户侧缓解：docs/guides/custom-rules.md「匹配条件」节的正则书写提醒。
- **引擎内 console 直写不经统一日志门控（审查 C-P3-3，#19 已备案）**：`rule-engine.ts` 的 4 处 `console.error`（函数替换体解析失败 / F 旗标失配 / 无效正则 / 运行时异常）与 2 处 `ctx.debug` 命中日志是上游同款直写形态，未接 `src/logging.ts` 的 debugLog 统一门控——#19 备案口径：此类输出属 debug/诊断面非用户可见文字（不进 i18n 字典）；`src/rules/` 纯领域模块不引装配层依赖，保留直写形态。

## #25 行为链接入（onInput 驱动规则引擎）

「执行面无需补 API」结论的落地层：`behaviors.onInput` 拿 `inputText` + 快照 → #1 内核匹配（Input 类）→ `{changes, selection}` 计划，提交与撤销记账全部走平台管线。

### 行为族注册粒度（分族依据与默认链序）

上游 10 条 Input 类规则合并为 **5 个功能族**注册（`src/ruleBehaviorIntercept.ts` 的 `RULE_FAMILY_SEEDS`）：

| localId（默认链序） | 族 | 规则（上游优先级） |
| --- | --- | --- |
| `01-punct-collapse` | 全角标点连击转半角 | `builtin-fw2hw-double`（3） |
| `02-autopair` | 括号引号自动配对 | `builtin-autopair-jump`（5）、`builtin-cjk-quote-key`（10，默认开）；通用补全由平台承接（#56） |
| `03-symbol-convert` | 符号组合转换 | `builtin-conv-backtick`、`builtin-conv-codeblock`、`builtin-conv-formula`、`builtin-conv-linestart`（均 10） |
| `04-punct-expand` | CJK 后半角转全角 | `builtin-conv-hw2fw`（15，数据态默认关） |
| `05-quote` | 引用标记转换 | `builtin-quote-convert`、`builtin-quote-space`（均 50） |

**分族依据**：其一，**开关粒度**——平台行为冲突管理以行为为粒度逐项开关与调序，族即「内置规则逐条开关」的插件侧承载形态（票面约定：插件侧不另建规则开关）；其二，**触发域**——同族规则服务同一输入域（如 autopair 族同管配对跳过与补全——补全内置项已随 #56 清退，族以跳过与用户规则续任），族内次序由引擎优先级排序保证；其三，**链序保真**——localId 数值前缀按上游优先级分层编码，平台默认有效序（完整键字典序）逐层复刻上游 Input 规则的全局优先级序（3 < 5,10 < 10 < 15 < 50，契约测试钉住单调性）。01/04 拆为两族而非合并为一个「标点转换」族，原因是 hw2fw(15) 在上游序中位于 conv(10) 之后、fw2hw(3) 之前，单一族位无法同时保真两层，且两者默认态相反（一开一关）。

**跨族首命中语义**：上游 `process` 单次调用即全局首命中；平台行为链是「按有效序每行为各试、计划逐个提交」。五族共用独占组 `input-rules` 承载首命中语义——平台按有效序首个**返回计划**者占用组、其后同组跳过（vsidian addonBehaviors runtime 语义），等价于「一条输入至多一条规则生效」。计划提交被拒（stale-snapshot 等）不释放组占用：该输入无后备规则，与上游命中即派发的单发语义一致（罕见路径偏差）。

### 撤销边界核对（joinPrevious 适用性，20 条全量）

**结论：20 条内置规则一律 `atomic`，无一适用 `joinPrevious`。**判定依据（平台源码核实）：

- 并组目标须为**同链前序 SDK 原子修饰**：webview 侧 SDK 修饰事务不并入用户输入段（「不同撤回单位」），宿主协调器 `gateSubmit` 要求撤销栈顶为附加组件条目——**用户键入是外来条目，永不可并组**（vsidian `addonHistoryCoordinator.ts` + T07 浏览器实测：joinPrevious 并入的是同链 dash-fill 原子修饰，键入本身单独成撤回步）。
- 本链首命中即止（独占组）：任何规则命中时，同链内不存在前序 SDK 原子修饰——声明 joinPrevious 必然被 `history-boundary` 拒绝且**计划被丢弃**（功能性失败，非仅撤回粒度差异）。
- 逐条核对表：10 条 Input 规则均直接由用户键入触发（无前序修饰）；6 条 Delete 与 4 条 SelectKey 规则同为单发直接修饰（#9 接入时同口径，届时若有链式多修饰设计再核对）。

**与上游撤回体验的固有差异**：上游依赖 CM6 时间窗分组，键入 `（` + 自动补全 `（）` 一次 Ctrl+Z 整体回退；平台模型下为两步（先撤修饰、再撤键入）。此为平台撤销管线结构性边界，非本票可修复项，#21 人工验证时按两步口径核对。

### 多选区语义（#47 B 方向：per-range 评估）

- **平台侧**（vsidian `liveInstance.applyAddonEdit`，锚定 56e03882）：计划 `selection` 双形态——单对象按 `EditorSelection.single` 应用（旧形态，既有组件零迁移）；数组经 `EditorSelection.create(ranges)` 多选区回设（#498：随文本事务同笔生效，mainIndex 恒 0，空数组拒绝）。不携带 `selection` 则既有选区经变更映射保留。
- **快照限制**：`AddonEditorSnapshot.selections` 不携带主选区标记（mainIndex），平台按升序提供——本管线按序处理，回设数组首元素即主选区（与平台 mainIndex 恒 0 对齐）。
- **管线结论**（`planInputRuleModification`，#47 B 方向裁决落地）：对**每个塌缩 range 分别**构造 TxContext 跑引擎（作用域、保护区逐 range 判定），逐 range 独立命中/不命中。合成计划：`changes` 每命中 range 一条（快照坐标、升序，同基准多条语义）；`selection` 按快照选区数取形态——单选区 → 单对象（等价 #25 时代行为），多选区 → 数组逐 range 回设：命中 range 为引擎 cursor（本 change 替换后形态）加前方 changes 长度差平移，未命中与非塌缩 range 为快照选区经全部 changes 映射。全部 range 未命中 → null（多光标原样保留，链照常）。
- **上游对照**：上游为单选区设计（`asSingle().main`），per-range 语义不再追随（B2 声明修订，见人工清单 A5/B2 节）。
- **边界**：两类放弃修饰的防御——①紧邻光标的 change 区间重叠（后 range 的 matchRange 与前 change 重叠，ChangeSet 不允许重叠区间）；②吞并（matchRange 严格覆盖其他 range 的光标/选区——CM6 选区不重叠只约束 ranges 彼此、不约束 change 区间，长回退规则可吞前方光标，映射夹取会产生乱序 selection，端点接触不触发）；被放弃的 range 按未命中处理（光标经映射保留）。任一选区坐标越界或乱序（快照自相矛盾的防御态）整体不接管；非塌缩 range 不评估（包裹归 #9 SelectKey，选区保留）。tabstop 组按 range 平移拼接（同号并组即多光标同步编辑单元，`tabstopGroup` 既有语义），显式 range 归属标记不需要——归属编码在平移后坐标中。
- **Delete/SelectKey 管线不演进**：多选区门（`selections.length !== 1` → null）保留——`AddonReplacedRange` 为多区间最小包围 + 按序拼接语义，按 range 重建事务前状态需平台把 replaced 按 range 分组（新平台需求，如需覆盖另开票，不捆绑 #52）。
- **#21 验证点**：真实 webview 多光标连续 IME 键入 `。`（两个光标各击全角句号），第二次起每处光标随输入前进（依赖 vsidian#495 错位补偿）、`。。`→`.` 各自转换、多光标存续；以及单光标场景行为无回归。

### compose 事务与 #6/#26 挂接面

- **本票直接消费**：`userEvent='input.type.compose'`（IME 定稿，#399）与 `input.type` 同路径进管线（引擎对两者不区分——`changeType` 仅用于 Tab 触发模式判定）。上游对 compose 定稿与普通输入同样共用 `tryProcessInput`。
- **#6（compose 去重）定稿结论**：核验平台实现（vsidian `liveInstance.ts` @ origin/main）后确认 IME 定稿不会双发——插件侧**不设**显式去重，理由、防御性测试与 IME 验证口径见下文「#6 compose 去重核验」节。`userEvent` 原样保留在管线入口（`RuleInputPipelineContext`）的设计保留：纯函数形态（无跨调用状态）正是「无需去重」的前提，也为未来万一需要包裹保留零侵入缝。
- **#26（格式化管线）挂接点**：中英空格等自动格式化归上游 `Formater`（非规则引擎），本票集成测试钉住「中文后键入半角字母规则面零命中」基线；#26 经同一 `RuleInputPipelineContext` 形状另注册行为族消费，管线入口不改。
- **#9（Delete/SelectKey）挂接点**：`pipelineConsumesUserEvent` 只放行 `input.type` / `input.type.compose`；delete.* 事件与选区替换形态（replaced 非空）在本链返回 null。#9 已随独立管线函数接入（见下节），复用 `applyResultToPlan` 与作用域判定（#5 起为树版 `detectScopeViaQuery`，经 options.scopeQuery 注入），SelectKey 的包裹目标从 `AddonInputContext.replaced` 读回后组 TxContext（`key` + `selection`）。

### 设置门控（总门核对结论）

**上游规则触发路径无全局总开关**——`settings_types.ts` 全字段核对：规则启停仅有 per-rule `enabled` + 规则管理器（`deletedBuiltinRuleIds`，归 #14 storage 族）；`tryProcessInput` 对 `triggerCvtRule` 无设置门。#3 生效面 23 键中无 `ruleTriggerEnabled` 类键，**插件侧不设总门**：整链关闭 = 平台行为管理逐族关闭（或停用组件）。管线对设置面的唯一消费是 `debug`（引擎 `ctx.debug` 日志门，`SETTINGS_TOPIC.get` 拉取 + `behaviors.onChanged` 刷新（3s 节流窗——C-R4-2））。

### reportError 接线与函数替换体规则的装载处置（#17 更新）

- **通道**：引擎构造注入的 `reportError(ruleId, message)` → 页面侧适配器（全局 5 秒窗节流，`createRuleErrorReporter`）→ `RULE_ERROR_TOPIC`（`easyTyping.ruleError.notify`，常量落 `settings/store.ts` 共享区）→ 宿主 `vscode.window.showWarningMessage`，文案走字典（`ruleError.notify` 模板，`{id}`/`{message}` 占位替换）。上游三处 Obsidian Notice 的等价通道；引擎对运行时异常已按规则 5 秒节流，适配器全局窗防御装载期批量上报。
- **函数替换体规则（F 旗标，#17 起预注册形态）**：内置 10 条函数规则经函数表装载，真实 webview 与 vitest 行为一致。装载期触发上报的形态：未知 ref（含 fork 表外数据）、签名与规则类型失配、遗留字符串函数体（#17 前序列化数据或上游规则 JSON 导入）、引用对象缺 F 旗标——均为死替换体兜底（该条不命中）+ 一次性上报，同批其他规则不受影响。#25 时代「CSP 下 6 条 Input 函数体规则编译失败静默降级」的场景已随 `new Function` 路径删除根治（决策见 ADR-0003）。
- **#21 验证点（#17 后更新）**：真实 webview 键入 `。。` → 预期转换 `.`（fw2hw 经函数表工作，不再有 CSP 降级）；`>` 行首转换照常。另可导入一条 `{"trigger":"x","replacement":"return 1;","options":"F"}` 形态的遗留规则，核对装载期警告通知与该条不命中。

### 已知边界（#25 增）

- **代码等上下文不驱动**：平台行为链门控先行排除 frontmatter、围栏/缩进代码与行内代码（`inCodeContext`）、表格格区与 IME 中间态——上游 20 条内置规则作用域全为 `All`，平台侧这些情境规则不生效。普通正文中的行内公式不属于该代码上下文，仍可驱动 Formula 用户规则（[人工清单 A72](../manual-verification.md#a72-非-all-用户规则的作用域判定坐标37)）。平台门控保持既有行为，不放宽。
- **作用域判定已换传树版**（#5；原 `ruleScopeFallback.ts` 文本降级版已删）：判定走 `syntaxTreeQuery.detectScopeViaQuery`（平台位置查询 + 链接区段排除 + 块语言提取，见 [syntax-line-types.md](syntax-line-types.md)）。降级版的货币 `$100` 误判等近似边界随之消除；20 条内置规则全 All 作用域，真实判定仅影响 #14 用户规则与 #9——非 All 规则在场而查询缺席（语法面缺席/反查失败）时管线不接管（不 fallback 正则）。
- **用户自定义正则区块跳过顺延**：上游 `triggerCvtRule` 的 `UserDefinedRegSwitch × UserRulesRespectUserDefinedRegexBlocks` 跳过检查依赖 `splitTextWithLinkAndUserDefined`（core.ts ~100 行，未移植）且默认配置下不生效（`userRulesRespectUserDefinedRegexBlocks` 默认 false），归 #14 随用户规则移植。
- **`$0` 字面标记**：#1 已知边界延续——替换体占位符保留为字面文本（如 `（$0）`），#14 解析落地后恢复上游语义，届时矩阵与管线断言同步更新。
- **中英空格**：规则面零命中基线（集成测试钉住），转换本体归 #26 格式化管线消费。

### 用户规则归族与动态重建（审查 B-F1 / C-P1-2 修复落档）

**问题**：#25 交付时族引擎静态构造（仅出厂 `DEFAULT_BUILTIN_RULES` 过滤），`PageRulesClient` 装载的引擎无 process 消费方——用户规则、内置停用（`toggleRuleEnabled`）、外部重载对编辑行为零影响，revision 轮询白付。

**修复形态**（`src/ruleBehaviorIntercept.ts` + `src/page-editor.ts` 接线）：

- **动态规则源**：`createRuleSnapshotSource()`（可写端 `update` / 只读面 `snapshot + onUpdate`）；page-editor 把它接到 `PageRulesClient` 的 `onReload`——装载/重载成功即喂快照，两个注册函数（#25 五族与 #9 两族）经 `onUpdate` 同步重建族引擎（`rebuildEngines`）。装载前 / 通道失败（快照从未 update）回落出厂数据，存储不可用时编辑行为不失效。
- **归族设计：用户规则按触发类并入现有对应族**（`resolveRuleFamilies` 三参数形态，族种子显式声明 `userRuleType`）：Input 类用户规则并入**全部五个 Input 族**（每族一份实例）、Delete 类并入 `06-delete-rules`、SelectKey 类并入 `07-selectkey-rules`。理由：
  1. **全局首命中语义保真**——上游是单一引擎全量规则按 priority 全局排序；行为链是族序（字典序）+ 族内引擎排序的合成。族序已按内置优先级分层编码（3 < 5,10 < 10 < 15 < 50），用户规则并入对应触发类的**每个**族后参与族内 priority 竞争：如 priority 1 的用户规则在 01 族内排内置 fw2hw(3) 之前，链首族即命中并占用独占组——与上游全局序等价；上游默认用户规则 priority 100（`normalizeRule` 缺省值）在任一族内都排内置之后，同样等价。若另建独立用户族（如 `09-user-rules` 排在链尾），priority < 内置层的用户规则会被链序错堵——故弃。
  2. **代价可接受**——同一条用户规则在多个族引擎各有一份实例：reportError 重复上报由全局 5 秒节流窗（`RULE_ERROR_NOTIFY_WINDOW_MS`）收敛；匹配开销为每输入事务多族各试一次（族链本来就要逐族驱动，用户规则量级为自定义、通常个位到几十条）。
  3. **族开关语义**——平台行为冲突管理的族开关管「内置功能族」（含并入住的用户规则副本）；用户规则自身的逐条启停在规则管理页（#16，写 `enabled`）与 `toggleRuleEnabled` 通道，经快照重载生效。两层开关正交。
- **装载过滤语义核对结论**：`enabled=false` 的规则**不**在装载侧过滤（保留在族引擎内，`process` 的 `!rule.enabled` 门控跳过）；被删内置规则天然不在快照 `builtin` 数组（`deleteBuiltinRule` 从文件移除），`deletedBuiltinRuleIds` 仅约束升级补种，行为族消费 `builtin + user` 即正确形状。
- **已知边界**：T 触发模式（`options` 含 `T`）的用户 Input 规则在 onInput 驱动面永不命中（引擎对 Auto 模式规则要求 `changeType !== 'tab'`、对 Tab 模式要求 `changeType === 'tab'`，而行为链 userEvent 恒为 `input.*`/`delete.*`）——Tab 触发链路无平台承载面，属既有边界（内置无 T 规则），待平台键位面扩展再接。

### 作用域计算优化：All 短路（审查 C-P1-1 修复落档；memo 已随 #5 删除）

**问题（C-P1-1 时的形态）**：同一输入事务被行为链逐族驱动（5 Input 族 + Delete/SelectKey 族 + autoformat），各管线对同一 `(text, pos)` 各调一次 `detectScopeFromText`——全文 O(L) 逐字符扫描重复至多 6 次；且内置 20 条规则作用域全 All 时该计算不影响命中。当时的两层去重 = All 短路 + `(text, pos)` 事务级 memo。

**现状（#5 树版换传后）**：

1. **All 短路（保留）**：`RuleEngine.allRulesUnscoped()`（惰性缓存，规则集变化失效）为真——族内全部规则作用域含 All（内置 20 条全 All）——时管线直接传 `scopeHint: All`，跳过查询。行为等价依据（引擎 `process` 源码核对）：作用域过滤条件 `ctx.scopeHint !== All && !rule.scope.includes(All) && !rule.scope.includes(scopeHint)` 对含 All 规则恒短路；语言过滤仅在 `scopeHint === Code` 且 `rule.scope.includes(Code)` 时才查——传 All 后两道门都自然放行，与真实判定结果一致（测试钉住等价性）。autoformat **不适用**短路：它真实消费 scope 值（要求 Text 才格式化）。
2. **事务级 memo（已删除）**：原 `detectScopeFromTextMemoized` 单槽缓存随 `ruleScopeFallback.ts` 降级实现一并删除——查询版判定 µs 级，无重复扫描成本可言，保留缓存只会增加陈旧风险（#5 切片 B 决策）。

## #9 Delete/SelectKey 触发接入（delete.* 联动删除 + 选区替换包裹）

剩余两类触发的执行内核接入：`planDeleteRuleModification`（Delete 类）与 `planSelectKeyRuleModification`（SelectKey 类）落在 `src/ruleBehaviorPipeline.ts`，族注册（`06-delete-rules` / `07-selectkey-rules`）与接线落在 `src/ruleBehaviorIntercept.ts` 与 `src/page-editor.ts` 的 #9 增量块。上游对照 `cm_extensions.ts` 的 delete.backward 分支（L327-369）与 Selection Replace 分支（L61-110）。

### 触发面与门控

- **Delete**：`pipelineConsumesDeleteEvent` 白名单五类 `delete.backward / forward / selection / cut / line`（与平台 `liveInstance.ts` 的 `ADDON_BEHAVIOR_DELETE_USER_EVENTS` 同集；`delete.dedent` 属缩进命令族不纳入）+ `inputText === ''`（平台契约：delete 事务净插入为空串）+ `replaced` 非空区间。
- **SelectKey**：`userEvent === 'input.type' ∥ 'input.type.compose'` 双形态 + `replaced` 非空（键入/IME 定稿替换选区；compose 替换侧自平台 #593 起经组合期净变更推导携带——#64 对齐上游 Selection Replace 分支双形态门，纯塌缩/迟入组合 replaced 仍 null 天然不进，测试钉住）。上游的 `fromB+1===toB` 单字符门（——/…… 例外）**不设**：引擎 triggerKeys 经 `parseSelectKeyRuleTriggerKeys` 逐字符解析、恒单字符，多字符键必然不中任何规则——与上游门控结果等价，少一道任意性更强的门。
- **多选区一律不进**（两管线同门）：多区间时平台 replaced 是**最小包围 + 按区间顺序拼接**（`AddonReplacedRange` 契约），事务前重建无法精确还原；且单条计划的 changes 无法忠实表达多区间替换。以「快照选区数 = 1」为代理判定（多区间删除/替换后残留多光标），返回 null 落原生。Input 管线已演进 per-range 评估（#47 B 方向，见「多选区语义」节），两管线维持此门——按 range 重建事务前状态需平台把 replaced 按 range 分组，属新平台需求另票跟踪。

### 事务前重建与坐标换算（核心设计）

平台 snapshot 是**事务后**状态（已含本次输入/删除），而引擎需要上游的 startState（事务前文档 + 事务前光标）：

- **Delete 重建**：事务前文档 = `snapshot.text` 在 `replaced.from` 处拼回 `replaced.text`（单区间精确）。虚拟光标按事件映射——`backward → replaced.to`（上游 toA 同口径：左正则尾锚可命中刚删的字符）、`forward → replaced.from`（Delete 键删光标右侧的镜像）、`selection / cut / line → replaced.to`（上游只实现 backward，这三类按 backward 口径统一近似；`delete.line` 的空块场景按此口径验证）。引擎产出（matchRange/cursor/tabstops）为事务前坐标，经 `preOffsetToSnapshot`（≤from 不变、≥to 平移被删长度、区间内钳 from，单调）换算回快照坐标落计划。**换算后空操作**（length 0 且空文本——如 cut 已删尽整对）返回 null：原生删除即终态，不提交无意义计划。
- **SelectKey 重建**：事务前文档 = `snapshot.text` 把 `replaced.text` 拼回键入文本之前（`slice(0, from) + replaced.text + slice(from + inputText.length)`）。TxContext 带 `key`（inputText）+ `selection`（replaced 区间），`${SEL}` 展开读事务前选中文本。计划替换快照中键入文本占据区 `[from, from + inputText.length)`；引擎 cursor/tabstops 以 `matchRange.from`（= `replaced.from`）为基点、与计划基点一致——**直接透传，无需换算**（推导：newText 落计划后占据 `[from, from + newText.length)`，引擎坐标 = from + 产出内偏移）。
- **作用域判定的坐标口径（原评审 R2-A1 错位，#37 修复：快照坐标换算）**：`resolveScopeForEngine` 的判定发生在**平台实时（事务后）文档的换算位置**上——三条管线统一传 `ctx.snapshot.text` + 快照坐标：Input 传快照光标本值（快照即实时文档，本无换算）；Delete 传虚拟光标经 `preOffsetToSnapshot` 换算的值（五类 delete 事件统一落在 `replaced.from`）；SelectKey 传 `replaced.from`（p ≤ from 恒等的换算不动点，两文档前缀逐字节相同）。查询坐标与判定文档（快照文本）自洽，`detectScopeViaQuery` 三输入同坐标系；越界 pos 从此不再发出（换算输出 ≤ 实时长度恒成立），「越界 pos 的平台查询行为 vendored 类型未声明」的未知数随之从关键路径移除。**修复前形态**：两管线传事务前重建文档与事务前坐标，而查询打实时文档——删除大段时 pos 可越实时文档长度，判定环境随错位漂移（误判 Code/Text 双向翻转、SelectKey 链接排除用错行文本），仅非 All 用户规则在场时触发（All 短路跳过查询；内置 20 条全 All，默认配置零影响）。**与事务前实况仍可能分叉的既定口径**：删除区两侧环境不同的极端形态下，实时文档换算位置的环境与事务前光标实况可以不同（如删除大段恰使换算点落入与被删文本不同的行类型）——这是平台查询面只在实时文档上执行的既定口径而非错位，上游树版判定基于事务前 startState 与此同属实现近似，语义差异仅出现在非 All 用户规则的极端形态。**修复方向选择依据（快照坐标反向换算，而非以事务前快照构造判定文档后映射回）**：平台 experimental.syntax 位置查询只在实时文档上执行，无任意文档查询 API——方向二要判定事务前文档只能自建正则判定，违背 #5 切片 B「不 fallback 正则」既定决策（见上文「All 短路与事务级 memo」节），复活即翻案，故弃。顺带收益：三管线统一传 `ctx.snapshot.text` 后 `docOfText` 单槽缓存（评审 R2-B4）同引用全命中——修复前 Delete/SelectKey 每次以重建 `docText` 挤掉缓存并多付一次全文 split。

### Input 管线的 replaced 门（#25 行为修正）

Input 管线（`planInputRuleWithTabstops`）新增 `replaced !== null → return null`：上游输入路径要求 `changedStr.length < 1`（updateListener 门，cm_extensions.ts L547-549），选区替换事务只由 transactionFilter 的 SelectKey 分支处理，命中与否都不再落入 Input 规则。#25 只复刻了 notSelected 条件（快照塌缩光标）、漏了 changedStr 条件——选区替换后快照光标同样塌缩，autopair 类会基于残缺上下文命中并占用独占组，既堵住 SelectKey 又丢失被替换内容。本门为该缺口的管线层修正，#25 五族注册的 onInput 适配器相应透传 `ctx.replaced`（族定义与链序零改动）。

### 族设计与独占组结论

- **两族**：`06-delete-rules`（autopair-delete 10 + 五条 del-* 30，同管联动删除）与 `07-selectkey-rules`（三条 sel-wrap-* 40，同管选中包裹——cjk-brackets 已随 #56 清退，平台选区包裹兜底）。分族依据同 #25 三条（开关粒度 / 触发域 / 链序保真——localId 数值前缀延续上游优先级分层编码：30 < 40 排在 01-05 之后）。
- **独占组：与 #25 五族共用 `input-rules`**。核对平台语义（vsidian `webview/addonBehaviors.ts` driveInput）：按有效序逐行为调用，**返回 null 不占用组**、首个返回计划者占用组、其后同组跳过。三类触发面互斥（Input 族对 delete.* 走 userEvent 门返回 null、对选区替换形态走 replaced 门返回 null；Delete 族对 input.* 全 null；SelectKey 族对纯插入返回 null——replaced null 含 compose 纯塌缩/迟入，compose 定稿替换选区（replaced 非空，#64 双形态门）放行）——同组在结构上保住「一条输入至多一条规则生效」的上游全局首命中语义，且不会出现「Delete 事务被 Input 首命中堵住」（Input 族对 delete.* 恒 null）。若拆独立组则该不变量只剩各管线自觉门控，无平台层保障——故取同组。
- **撤销**：Delete/SelectKey 规则同为用户输入直接触发的单发修饰，无同链前序 SDK 原子修饰可并组——延续 #25 全量核对结论，一律 `atomic`（联动删除与选中包裹各自成独立撤回步）。撤销单步还原的验收由注册声明（测试断言 `history: 'atomic'`）+ #21 真实撤销验证承载（真实撤销管线归平台）。
- **tabstop 暂存**：SelectKey 包裹计划携带 `${0:${SEL}}` 的 `$0` 组（覆盖选中文本）。#9 注册函数返回独立暂存槽与 `consumePendingTabstops`（与 #25 槽互不干扰——独占组保证一次输入至多一族命中），page-editor 以独立 docChanged 监听消费、喂 `tabstopNav.activateTabstops`（读即消费，同 #15×#25 口径）。

### 已知边界（#9 增）

- **多区间近似**：快照选区数 = 1 是「单一删除/替换区间」的代理判定——理论上单光标事务也可含多变更区间（CM6 命令罕见形态），此时重建不精确。可观测面内无更可靠信号，接受该近似。
- **`delete.selection / cut / line` 光标近似**：虚拟光标统一取区间右端（backward 口径）；上游未实现这三类，无法对照。联动删除规则面向「删空对的一端」场景，选区/整行删除下命中与否均由引擎左右正则自然裁定。
- **IME 定稿 SelectKey 可达性（#64 起）**：compose 定稿替换选区（组合起点有选区）时 SelectKey 包裹照常触发——平台 #593 携带替换侧、#595 保证 IME 定稿以干净形态单驱动且内置选区包裹让位（行为链先、内置兜底：组件停用/未命中时平台全角包裹兜底）。纯塌缩组合与迟入组合（compositionupdate 兜底）replaced 为 null 不触发——本就无选区可包裹。IME 定稿携带非空 replaced（选区替换形态）时，Input 规则族与自动格式化按纯插入门跳过（与键入路径同口径、形态分流互斥；上游 compose-end 双路径不复刻——处置与边界见 [auto-format.md](auto-format.md)「平台映射」与人工清单 B27）。
- **CSP 函数体规则边界延续**：#25 的 #405 处置对 #9 同样适用——`autopair-delete` 与三条 sel-wrap 函数体规则（sF 旗标）在真实 webview 装载期编译失败降级；vitest 环境全量验证（本票矩阵即此形态）。`builtin-sel-wrap-backtick`（'s' 旗标，字符串替换体）不受影响——真实页面选中包裹仅 `·` 键可用，#17 预注册函数表落地后消除。#21 按此口径核对。

## #6 compose 去重核验与 IME 验证口径

本票原始定位（实验 cm6 入口自建 compose 感知管线）随 vsidian#399 在稳定行为链实现定稿驱动而作废，行为链接入已由 #25 承载（`pipelineConsumesUserEvent` 直接消费 `input.type.compose`，净定稿文本经 `inputText` 直达引擎）。本票收口剩余三点：同一定稿只触发一次的去重核对（票面 open question）、浏览器 IME 端到端验证口径（交付口径文档，真实执行归 #21）、实验 cm6 依赖清单核对。

### 去重核对结论：平台保证单发，插件侧不设防线

事实源：vsidian `src/webview/liveInstance.ts` @ origin/main（2026-10-09 核对）。「同一 IME 定稿同时产生 `input.type.compose` 与普通 `input.type` 两个驱动」的窗口**不存在**，依据三面：

- **两条驱动路径物理分离**：普通键入驱动走事务路径（`maybeDriveAddonBehaviors`，updateListener 逐事务调用），IME 定稿驱动走 `compositionend` DOM 钩子补发（`maybeDriveAddonBehaviorsForComposeCommit`）——无共享入口，不存在同一路径双发。
- **事务路径双重门**：`userEvent.includes('.compose')` 显式排除在前；组合期门控（`composing` / `blankComposition` 在场）在后。Chromium 实证（平台 #399，CDP）：定稿事务（`insertCompositionText`）**先于** `compositionend` 派发、恒处于组合期门控窗口内——即便定稿事务的 userEvent 标记异常缺失，组合期门控也兜住。两道门至少一道拦截。
- **补发路径单次 + 端到端实证**：每次 `compositionend` 至多补发一次（净定稿文本 `event.data`，微任务派发）。平台 `test/browser/addonT07Behaviors.mjs` 场景 4 以真实 CDP IME 流（`Input.imeSetComposition` + `Input.insertText`）断言「定稿驱动计数恰好 +1、inputText 为定稿文本」。

`compositionend` 之后的普通 `input.type` 事务（定稿后按键、个别 IME 提交后的修正输入）是**独立键入**，本应各自驱动规则——不属同一定稿的双发，插件不拦截。

**插件侧不设显式去重**（如最近定稿文本 + 时间窗比对）：管线为纯函数、无跨调用状态，「无需去重」正是该设计的前提；引入比对状态面反而制造新的失真源。防御性钉住以测试承载（`test/ruleBehaviorPipeline.test.ts`「工单 #6」节，3 例）：

- **单次驱动内三管线对 compose 按 replaced 形态分流互斥（#64 起）**：Delete 管线白名单不含 compose（即便异常携带删除侧 replaced 形态）；SelectKey 管线认双形态——compose 携带非空 replaced 时可进（Input 管线的 replaced 门同时挡住纯插入路径），replaced null 时仅 Input 管线可命中。独占组 `input-rules`「一条输入至多一族生效」的结构前提不变。
- **异常双发下的行为安全**：第一次命中产计划后，修饰事务在链首次 `applyEdits` 的 await 求值时**同步 dispatch**（平台时序保证，早于任何后续驱动微任务）——万一同一定稿又以普通 `input.type` 到达，第二次以演进后文档进管线不再命中（测试以 fw2hw-double 钉住：`。。` 命中转 `.` 后，重复驱动返回 null），无双重转换。

### 浏览器 IME 端到端验证口径（#21 人工验证落点）

插件仓无浏览器测试设施，本票交付操作口径（对齐 vsidian CDP `Input.imeSetComposition` 模式——真实驱动 compositionstart..compositionend），真实执行归 #21：

1. **宿主准备**：VSIX 安装态（或 F5 dev 宿主）打开 Markdown 文档，Vsidian 与 easy-typing 组件均启用，Live 模式焦点在正文（非表格网格、非代码块）。
2. **候选期零误触**：CDP `Input.imeSetComposition`（如 `{ text: '，', selectionStart: 1, selectionEnd: 1 }`）→ 停顿观察：文档无任何规则修饰（无标点转换、无配对展开）——组合中间态不是行为输入。
3. **拼音定稿不误触普通词**：`Input.imeSetComposition`（候选串）→ `Input.insertText`（定稿文本，如 `你好`）→ 定稿照常上屏、无修饰（普通中文词不命中 20 条内置规则）。
4. **定稿标点转换（核心验收）**：仿平台 addonT07 场景 4 的组合流驱动连续定稿两个全角句号 → 预期 `。。` 转为 `.`（fw2hw-double 经 compose 路径命中，与普通键入同结果）；候选期中（`imeSetComposition` 后、`insertText` 前）核对零修饰。
5. **取消路径**：`imeSetComposition` 后以 CDP `Input.dispatchKeyEvent`（Esc）取消组合 → 无驱动、无修饰、无残留。
6. **每步后核对两件事**：文本面（转换/配对正确且只发生一次——「只触发一次」的观察口径）；撤销面（一次 Ctrl+Z 回退修饰、再撤回退定稿输入）。

CDP 用法注意（平台 `embedLiveCloseout.mjs` 实证注释）：`imeSetComposition` 的文本以已提交形态落 DOM（无真实 preedit 渲染）——组合流不要在 `imeSetComposition` 之后再对同一文本 `insertText`（会双份）；「候选期 → 定稿」两段式以「`imeSetComposition` 停顿 → `insertText` 定稿」表达。

### 实验 cm6 依赖清单核对结论

`package.json` `vsidianAddon.experimental` 现声明两项，均为其他票所需，**无本票（IME 自建管线）残留**：

- `cm6: ^1.1.0`——消费者：#7 Tabout keymap、#8 BetterBackspace、#15 tabstop 导航、#12 粘贴 domEventHandlers、#18 折叠回车 keymap 与视图跟踪扩展（`src/page-editor.ts` 统一取 `sdk.experimental.cm6`）。
- `headingFold: ^1.0.0`——消费者：#18 foldEnter（折叠判定经 `sdk.experimental.headingFold.folds()`）。

本票 IME 语义全部经稳定行为链（`sdk.behaviors.register` 的 onInput 消费 `input.type.compose`）：不经 cm6、不注册 composition 钩子、不自建 updateListener 管线——清单无本票增项，亦无需移除项。

## 内置规则清退（#56）

平台 vsidian 的符号能力（#123 补全/越过、#124 选区包裹、#595 IME 定稿单驱动与内置让位、#597 键入路径归一「原始输入 → 行为链 → 内置兜底」）落地后，与组件内置规则重叠的部分清退——**重叠不再产生双处理**（行为链先、内置兜底的让位仲裁），清退动机是控制入口唯一与维护面收敛。逐项对照与裁决（2026-10-19 用户裁决）：

| 内置规则 | 平台覆盖与差异 | 判定 |
| --- | --- | --- |
| `builtin-sel-wrap-cjk-brackets`（《（→全角对包裹） | 选区包裹注册表覆盖，输出全同（呈现略异：平台保持原文选中，组件走 tabstop 组） | **清退**（完全重复，平台兜底同语义） |
| `builtin-autopair-input`（全角开符补对） | 平台补全覆盖更广（含 `【`、英文符号、Markdown 触发符）且更保守（#151 右邻正文形态抑制）；组件无抑制、且 `”`/`’` 闭引号键入也补对（上游独有） | **清退**（收敛平台口径；”’ 补对损失记 B28，用户规则引用 `autopairInput` 函数面仍可用） |
| `builtin-sel-wrap-quotes`（引号包裹） | 开引号 `“`/`‘` 平台覆盖（输出同）；闭引号 `”`/`’` 包裹组件独有（平台只认 open 字符） | **收窄**触发至闭引号 `”’`（开引号让位平台兜底） |
| `builtin-autopair-jump`（键右侧符跳过） | 平台越过**只认自动补出的对**（autoclosePairs 来源标记）；组件认任意相邻对（手打/粘贴） | **保留**（语义域不同，无第二控制入口） |
| `builtin-autopair-delete`（删开符连删） | 平台空对删除同样**只认自动来源** | **保留**（同上） |
| `builtin-sel-wrap-symbols`（【→[]、¥→$$） | 符号转换语义；`【` 的平台兜底是全角对 `【】`（输出不同），`¥`/`￥` 平台无 | **保留** |
| `builtin-sel-wrap-backtick`（·→``） | 平台无 `·` 注册 | **保留** |
| Tabout 的 frontmatter `$`/`<>` | 平台 Tab 越界不覆盖该区域 | **保留**（票面既定） |

### 退役机制（旧安装与用户数据保护）

`DEFAULT_BUILTIN_RULES` 删除两条（20 → 18）只是清退的一半——`RuleStore.init()` 对已存在的 `builtin-rules.json` 只补新不删旧，退役口径须覆盖装载/重载/恢复全路径：

- **回收判定**（`stripRetiredBuiltins`，单一事实源在 `default-rules.ts`）：磁盘条目 id 命中退役快照（`RETIRED_BUILTIN_RULES`，清退时点出厂定义的冻结对照）且内容一致（剔除 `enabled` 的递归键序归一比对——开关是运行态不是内容）→ 回收；**内容已被用户改写的副本保留**（不静默丢失修改，作为仍可用的规则继续装载与编辑）。init 与外部文件重载同入口（watcher 重跑 init），退役副本经外部同步写回不再复活。
- **恢复路径**：`restoreBuiltinRule` 对退役 id 返回 false（出厂清单已无该条）；`resetAllBuiltinRules` 写出厂清单，天然不含退役 id。
- **用户域零影响**（票面红线）：退役判定只作用于 builtin 文件的装载路径——与退役内置项同 id、同触发式、同函数引用的用户规则照常装载与执行；函数表本体（`autopairInput` / `selWrapCjkBrackets` 等）不随规则退役。契约由 `test/rule-retirement.test.ts` 钉住。
- **族种子同步**：`02-autopair` 移除 `builtin-autopair-input`（jump 续任，引用 autopairInput 的用户规则仍归本族）、`07-selectkey-rules` 移除 `builtin-sel-wrap-cjk-brackets`（三条 sel-wrap-* 续任）。
- **改写副本执行归属**（R1 修复）：族种子删除退役 id 后 `resolveRuleFamilies` 按 `seed.ruleIds` 过滤——改写副本会「保留在存储却退出执行链」。`RETIRED_RULE_FAMILY_BY_ID`（`rule-family-ids.ts`，退役 id → 原属族）让改写副本继续装载执行；规则页灰态判定（`coveringBehaviorLocalIds`）同口径归原属族。新装磁盘无退役 id，映射不引入任何条目。
- **出厂定义演化迁移**（R1 修复，quotes 收窄的旧安装一致性）：init 只补缺失 id，旧安装既有 quotes 条目不会自动收窄（旧装触发面比新装宽）。`SUPERSEDED_BUILTIN_RULES` + `upgradeSupersededBuiltins`（`default-rules.ts`）对与被取代定义内容一致（enabled 差异不算）的旧条目升级为现役定义并保留 enabled；改写过的保留。装载与外部重载同入口同口径。
- **出厂默认启用迁移（0.2.2，`builtin-cjk-quote-key` 默认开）**：0.2.0/0.2.1 写盘的 `builtin-cjk-quote-key` 带 `enabled: false`；`DEFAULT_ENABLED_MIGRATION_RULES` + `upgradeDefaultEnabledBuiltins`（`default-rules.ts`）在装载与外部重载入口对 `enabled === false` 且内容签名命中 0.2.0/0.2.1 出厂快照的未改写副本升级为现役默认开启定义（同步最新描述）；已开启、已改写或经 UI 停用移出（`deletedBuiltinRuleIds`）的条目原样保持，写盘失败同沿用 fail-open 语义。
- **迁移持久化失败 fail-open**（R1 修复）：退役回收/演化升级的磁盘重写失败时，缓存填**迁移后**有效集合（读取到的数据不丢、规则照常可用），磁盘保留旧形态，下次 init 幂等重试迁移——不吞成「成功 + 空内置快照」。

### 已知边界

- 平台关闭其符号补全/包裹能力时，组件随包内置规则不再作为相同能力的隐式补位（清退即让位）；用户自行添加同类规则不受限（用户域红线）。
- 平台补全在右邻非空白且非闭合字符时不补（#151），也不会用 `”`/`’` 开新对。后者可按下节局部兼容。

## 中文引号键兼容

[上游 #64](https://github.com/Yaozhuwa/easy-typing-obsidian/issues/64) 在编辑器内把左右引号都作为配对触发符。Vsidian 版用默认启用的 `builtin-cjk-quote-key` 提供较窄的兼容行为，仍经 `02-autopair` 的 Input 规则管线，不重新启用已退役的通用补全规则；不需要时可在内置规则中停用。

- 规则只处理单个引号的键入或定稿。光标左侧有待闭合的同类引号、右侧紧贴对应的闭引号时，键入同类任一端都越过右侧闭引号；引文可跨行。现有空对跳过规则优先。
- 输入位置本身在正文（非代码、公式、表格及属性区），且左侧没有待闭合的同类引号、右侧到行尾只有半角空格或制表符时，`”`/`’` 作为新起点补成一对，位置不限：文档开头、空白段落、同一行紧接完整引文之后与其他行内位置同样生效。左侧有待闭合的同类引号（手动给未闭合的引文补写右引号即属此类），或右侧到行尾还有其他内容时，保留字面值。没有开引号的孤立闭引号不算待闭合。本规则不接管粘贴与选区替换。
- 反向匹配使用平台语法查询，跳过代码、公式、表格及属性区内的字面引号。新起点不限定行首，行内任意位置收到右引号都会向左扫描到文档开头或额度用尽。单次输入的所有光标共用两种额度：累计语法查询行长度，以及读取上下文的 UTF-16 码元数。查找行界、核对右侧空白和反向匹配都计入读取额度。查询拒绝或预算耗尽且仍无法判定时，保留原输入。普通多光标键入的重复载荷按每光标一个引号处理；IME 多字定稿不拆分。
