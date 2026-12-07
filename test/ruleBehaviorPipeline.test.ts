// onInput → 规则引擎触发管线测试（工单 #25 Input 类 + 工单 #9 Delete/
// SelectKey 类）：AddonInputContext（结构子集，userEvent 原样保留）→
// TxContext → RuleEngine.process → {changes, selection} 计划。票面场景以
// 真实内置规则数据（DEFAULT_BUILTIN_RULES）驱动——「真实引擎 + 模拟
// AddonInputContext」的集成级承载（真实 webview 端到端归 #21 人工验证）。
// 上游对照 rule_processor.ts triggerCvtRule 与 cm_extensions.ts
// tryProcessInput 的规则触发段、delete.backward 分支与 Selection Replace
// 分支。
import { describe, expect, it } from 'vitest'
import { RuleEngine, RuleScope, RuleType, type SimpleRule } from '../src/rules/rule-engine'
import { DEFAULT_BUILTIN_RULES, RETIRED_BUILTIN_RULES } from '../src/rules/default-rules'
import {
  applyResultToPlan,
  pipelineConsumesDeleteEvent,
  pipelineConsumesUserEvent,
  planDeleteRuleModification,
  planInputRuleModification,
  planInputRuleWithTabstops,
  planSelectKeyRuleModification,
  type RuleInputPipelineContext,
} from '../src/ruleBehaviorPipeline'
import { isPositionProtected, parseUserDefinedRegExp } from '../src/userDefinedRegex'
import type { SyntaxQuery } from '../src/syntaxTreeQuery'
import { makeRejectingQuery, makeSyntaxFake } from './syntaxFake'

/** 按内置或退役规则 id 集构造引擎（退役项取最后一份快照，用于用户域函数表回归） */
function engineOf(ruleIds: readonly string[]): RuleEngine {
  const rules: SimpleRule[] = []
  for (const id of ruleIds) {
    const active = DEFAULT_BUILTIN_RULES.find((r) => r.id === id)
    if (active) {
      rules.push(active)
      continue
    }
    const retired = [...RETIRED_BUILTIN_RULES].reverse().find((r) => r.id === id)
    if (retired) {
      rules.push(retired)
    }
  }
  expect(rules.length, `规则 id 应全部命中：${ruleIds.join(',')}`).toBe(ruleIds.length)
  const engine = new RuleEngine()
  engine.addSimpleRules(rules)
  return engine
}

/** Delete 类规则（含退役的 autopair-delete 用于用户域管线回归） */
const DELETE_RULE_IDS = [
  'builtin-autopair-delete',
  'builtin-del-inline-formula',
  'builtin-del-highlight',
  'builtin-del-block-formula',
  'builtin-del-codeblock',
  'builtin-del-wikilink',
]

/** SelectKey 类规则（含退役的 sel-wrap-quotes 用于用户域管线回归） */
const SELECTKEY_RULE_IDS = [
  'builtin-sel-wrap-backtick',
  'builtin-sel-wrap-symbols',
  'builtin-sel-wrap-quotes',
]

/** 模拟 AddonInputContext（快照已含本次输入；LF 坐标） */
function inputCtx(
  text: string,
  cursor: number,
  userEvent = 'input.type',
  inputText = '',
  selections: Array<{ anchor: number; head: number }> = [{ anchor: cursor, head: cursor }],
  replaced: RuleInputPipelineContext['replaced'] = null,
): RuleInputPipelineContext {
  return { userEvent, inputText, replaced, snapshot: { text, selections } }
}

// ===== 票面场景 1：标点转换（fw2hw-double，真实内置规则） =====

describe('管线集成：标点转换（builtin-fw2hw-double）', () => {
  const engine = engineOf(['builtin-fw2hw-double'])

  it('连续两个全角句号 → 半角（$0 经 #14 Tabstop 解析为光标位，非字面）', () => {
    // 输入第二个 。 后快照：docText 。。、光标 2
    const plan = planInputRuleModification(engine, inputCtx('。。', 2, 'input.type', '。'))
    expect(plan).toEqual({
      changes: [{ offset: 0, length: 2, text: '.' }],
      selection: { anchor: 1, head: 1 },
    })
  })

  it('IME 定稿（input.type.compose）同样驱动——compose 事务直接消费（#6 挂接点）', () => {
    const plan = planInputRuleModification(engine, inputCtx('。。', 2, 'input.type.compose', '。'))
    expect(plan?.changes[0]?.text).toBe('.')
  })

  it('单个全角句号不触发', () => {
    expect(planInputRuleModification(engine, inputCtx('。', 1, 'input.type', '。'))).toBeNull()
  })
})

// ===== 票面场景 2：配对跳过（autopair 族；配对补全已随 #56 清退） =====

describe('管线集成：配对跳过与用户域补全（builtin-autopair-jump / 用户规则引用 autopairInput）', () => {
  const engine = engineOf(['builtin-autopair-jump'])

  it('用户规则引用 autopairInput 函数：输入（ → 补全配对（#56 清退后用户域可用）', () => {
    const userEngine = engineOf(['builtin-autopair-jump'])
    userEngine.addSimpleRules([
      {
        id: 'user-autopair-input',
        trigger: '[（《「『“”‘’《]',
        replacement: { kind: 'function', ref: 'autopairInput' },
        options: 'rF',
        priority: 10,
      },
    ])
    const plan = planInputRuleModification(userEngine, inputCtx('（', 1, 'input.type', '（'))
    expect(plan).toEqual({
      changes: [{ offset: 0, length: 1, text: '（）' }],
      selection: { anchor: 1, head: 1 },
    })
  })

  it('已有配对时输入右侧符号 → 跳过重复（jump 规则优先级 5 先于 input 10）', () => {
    // 《|》 键入 》 → 快照《》》，光标 2：替换回《》
    const plan = planInputRuleModification(engine, inputCtx('《》》', 2, 'input.type', '》'))
    expect(plan).toEqual({
      changes: [{ offset: 0, length: 3, text: '《》' }],
      selection: { anchor: 2, head: 2 },
    })
  })
})

describe('中文引号键兼容（用户规则引用 cjkQuoteKey 函数表回归）', () => {
  const ruleId = 'builtin-cjk-quote-key'
  const buildCjkQuoteEngine = () => engineOf(['builtin-autopair-jump', 'builtin-cjk-quote-key'])
  const plan = (engine: RuleEngine, ctx: RuleInputPipelineContext) =>
    planInputRuleModification(engine, ctx, { scopeQuery: makeSyntaxFake(ctx.snapshot.text).query })

  it.each([
    '“甲”\n',
    '“甲”和“乙”\n',
    '示例 `“` 他答：“甲”\n',
    '“甲\n乙”\n',
    '“甲” \t\n',
    // 左侧没有待闭合引号即可开新对：同一行紧接完整引文之后与行内其他位置同样生效
    '“甲”',
    '他说：',
    '甲乙 ',
    '- “甲”',
    '“甲”\n他说：',
  ])('默认启用，%j 后定稿的右引号开新对；停用后不再触发', (prefix) => {
    const engine = buildCjkQuoteEngine()
    const ctx = inputCtx(prefix + '”', prefix.length + 1, 'input.type.compose', '”')
    expect(plan(engine, ctx)).toEqual({
      changes: [{ offset: prefix.length, length: 1, text: '“”' }],
      selection: { anchor: prefix.length + 1, head: prefix.length + 1 },
    })

    engine.setEnabled(ruleId, false)
    expect(plan(engine, ctx)).toBeNull()
  })

  it('空白段起点的右单引号也可开启配对，不改行内空白', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const ctx = inputCtx('上一段\n\n  ’  ', 8, 'input.type', '’')
    expect(plan(engine, ctx)).toEqual({
      changes: [{ offset: 7, length: 1, text: '‘’' }],
      selection: { anchor: 8, head: 8 },
    })
  })

  it.each([
    ['‘尚未闭合\n\n“甲”\n', '”', '“”'],
    ['“尚未闭合\n\n‘甲’\n', '’', '‘’'],
    ['“外层‘内层’\n', '’', '‘’'],
    ['‘尚未闭合\n\n‘甲’\n', '”', '“”'],
  ])('完整引文后开新对：%j 不被更早的异类开引号阻挡', (prefix, key, pair) => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    expect(plan(engine, inputCtx(prefix + key, prefix.length + 1, 'input.type.compose', key))).toEqual({
      changes: [{ offset: prefix.length, length: 1, text: pair }],
      selection: { anchor: prefix.length + 1, head: prefix.length + 1 },
    })
  })

  it.each([
    ['“”', '”', 1, { offset: 0, length: 3, text: '“”' }],
    ['“甲”', '”', 2, { offset: 2, length: 2, text: '”' }],
    ['“甲”', '“', 2, { offset: 2, length: 2, text: '”' }],
    ['‘甲’', '’', 2, { offset: 2, length: 2, text: '’' }],
    ['“甲\n乙”', '”', 4, { offset: 4, length: 2, text: '”' }],
  ])('右侧已有闭引号：%s 收到 %s 时只保留原配对并跳出', (text, key, pos, change) => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const ctx = inputCtx(text.slice(0, pos) + key + text.slice(pos), pos + 1, 'input.type.compose', key)
    expect(plan(engine, ctx)).toEqual({
      changes: [change],
      selection: { anchor: text.length, head: text.length },
    })
  })

  it.each([
    ['“换行后闭合\n”', 8, 'input.type.compose'],
    ['“外层‘内层’\n”', 9, 'input.type.compose'],
    ['“尚未闭合\n\n“甲”\n”', 12, 'input.type.compose'],
    ['“甲\n\n”', 5, 'input.type.compose'],
    ['“甲“乙”\n\n”', 8, 'input.type.compose'],
    ['“尚未闭合”', 6, 'input.type.compose'],
    ['“甲””后有正文', 4, 'input.type.compose'],
    ['“甲””　', 4, 'input.type'], // 行尾是全角空格：右侧只放行半角空格与制表符
    ['”后有正文', 1, 'input.type'],
    ['””', 1, 'input.type'],
    ['“甲”’', 3, 'input.type'],
    ['”', 1, 'input.paste'],
  ])('保留字面输入或粘贴：%s', (text, pos, event) => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    expect(plan(engine, inputCtx(text, pos, event, text[pos - 1]!))).toBeNull()
  })

  it.each([
    ['末尾”\n', '”', '“”'],
    ['末尾’\n', '”', '“”'],
    ['末尾’\n', '’', '‘’'],
  ])('上一行末尾的孤立闭引号不拦住新行开新对：%j 后输入 %s', (prefix, key, pair) => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    expect(plan(engine, inputCtx(prefix + key, prefix.length + 1, 'input.type.compose', key))).toEqual({
      changes: [{ offset: prefix.length, length: 1, text: pair }],
      selection: { anchor: prefix.length + 1, head: prefix.length + 1 },
    })
  })

  it('同一行紧接完整引文之后，直接键入的右引号同样开新对', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    expect(plan(engine, inputCtx('“甲””', 4, 'input.type', '”'))).toEqual({
      changes: [{ offset: 3, length: 1, text: '“”' }],
      selection: { anchor: 4, head: 4 },
    })
  })

  it('多字定稿以引号结尾，但不是单次引号键输入', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const ctx = inputCtx('“甲乙“”', 4, 'input.type.compose', '乙“')
    expect(plan(engine, ctx)).toBeNull()
  })

  it.each(['```\n“\n```\n\n', '前文 `“`\n\n'])('代码中的引号不参与正文配对：%j', (prefix) => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    expect(plan(engine, inputCtx(prefix + '”', prefix.length + 1, 'input.type', '”'))).toEqual({
      changes: [{ offset: prefix.length, length: 1, text: '“”' }],
      selection: { anchor: prefix.length + 1, head: prefix.length + 1 },
    })
    expect(plan(engine, inputCtx(prefix + '甲””', prefix.length + 2, 'input.type', '”'))).toBeNull()
  })

  it('输入位置本身在代码块内时不补对', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    expect(plan(engine, inputCtx('```\n“甲”\n”', 9, 'input.type', '”'))).toBeNull()
  })

  it('候选引号的语法查询被拒绝时，保留输入', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    expect(planInputRuleModification(engine, inputCtx('“甲””', 3, 'input.type', '”'), {
      scopeQuery: makeRejectingQuery(),
    })).toBeNull()
  })

  it.each([
    ['input.type', '””'],
    ['input.type.compose', '”'],
  ])('多光标的单次引号键 %s 在每个光标处生效', (event, inputText) => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const ctx = inputCtx('”\n\n”', 1, event, inputText, [{ anchor: 1, head: 1 }, { anchor: 4, head: 4 }])
    expect(plan(engine, ctx)).toEqual({
      changes: [{ offset: 0, length: 1, text: '“”' }, { offset: 3, length: 1, text: '“”' }],
      selection: [{ anchor: 1, head: 1 }, { anchor: 5, head: 5 }],
    })
  })

  it('自定义规则引用兼容函数时，非中文引号不触发', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({
      trigger: 'x', trigger_right: '’', options: 'F', replacement: { kind: 'function', ref: 'cjkQuoteKey' },
    })
    expect(plan(engine, inputCtx('‘甲x’', 3, 'input.type', 'x'))).toBeNull()
  })

  it('引号与公式密集的长行：限制重复宿主语法查询，保留原输入', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const text = '“甲”$x$ '.repeat(2000) + '“结束”\n”'
    const { query, counts } = makeSyntaxFake(text)
    expect(planInputRuleModification(engine, inputCtx(text, text.length, 'input.type', '”'), {
      scopeQuery: query,
    })).toBeNull()
    expect(counts.inlineAt).toBeLessThan(64)
  })

  const proseQuery: SyntaxQuery = {
    lineTypeAt: () => ({ ok: true, kind: 'text', nodeNames: [] }),
    inlineAt: () => ({ ok: true, kind: 'none', nodeNames: [] }),
  }

  it('无引号的长前文也消耗反扫预算，不能确认时保留原输入', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const text = '普通正文\n'.repeat(180_000) + '\n”'
    const ctx = inputCtx(text, text.length, 'input.type.compose', '”')
    expect(planInputRuleModification(engine, ctx, { scopeQuery: proseQuery })).toBeNull()
  })

  it('多光标共享反扫预算：第一个命中，第二个超限时只保留原输入', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const prefix = '正文\n'.repeat(32_000) + '\n'
    const text = prefix + '”\n\n”'
    const firstCaret = prefix.length + 1
    const ctx = inputCtx(text, firstCaret, 'input.type', '””', [
      { anchor: firstCaret, head: firstCaret },
      { anchor: text.length, head: text.length },
    ])
    expect(planInputRuleModification(engine, ctx, { scopeQuery: proseQuery })).toEqual({
      changes: [{ offset: prefix.length, length: 1, text: '“”' }],
      selection: [
        { anchor: firstCaret, head: firstCaret },
        { anchor: text.length + 1, head: text.length + 1 },
      ],
    })
  })

  it('上一行超长：反扫耗尽预算后仍无法确认时保留原输入', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const docText = 'x'.repeat(900_000) + '\n”'
    const budget = { remaining: 16 }
    expect(engine.process({
      kind: RuleType.Input,
      docText,
      selection: { from: docText.length, to: docText.length },
      inserted: '”',
      changeType: 'input.type.compose',
      scopeHint: RuleScope.All,
      isProseAt: () => true,
      reverseScanBudget: budget,
    })).toBeNull()
    expect(budget.remaining).toBe(0)
  })

  it('本行光标右侧的尾空白也必须在额度内确认', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const budget = { remaining: 16 }
    expect(engine.process({
      kind: RuleType.Input,
      docText: '”' + ' '.repeat(900_000),
      selection: { from: 1, to: 1 },
      inserted: '”',
      changeType: 'input.type.compose',
      scopeHint: RuleScope.All,
      isProseAt: () => true,
      reverseScanBudget: budget,
    })).toBeNull()
    expect(budget.remaining).toBe(0)
  })

  it('上一行的超长尾空白也消耗共享额度，后续光标不再越过闭引号', () => {
    const engine = buildCjkQuoteEngine()
    engine.setEnabled(ruleId, true)
    const prefix = 'x'.repeat(900_000) + ' '.repeat(900_000) + '\n'
    const text = prefix + '”\n\n“甲””'
    const firstCaret = prefix.length + 1
    const secondCaret = text.length - 1
    const ctx = inputCtx(text, firstCaret, 'input.type', '””', [
      { anchor: firstCaret, head: firstCaret },
      { anchor: secondCaret, head: secondCaret },
    ])
    expect(planInputRuleModification(engine, ctx, { scopeQuery: proseQuery })).toBeNull()
  })
})

// ===== 票面场景 3：中英空格基线（规则面不承载，归 #26 格式化管线） =====

describe('管线集成：中英空格基线', () => {
  const engine = engineOf(DEFAULT_BUILTIN_RULES.map((r) => r.id))

  it('中文后键入半角字母 → 规则引擎零命中返回 null（空格插入归 #26 消费同一管线入口）', () => {
    expect(planInputRuleModification(engine, inputCtx('中文a', 3, 'input.type', 'a'))).toBeNull()
  })

  it('装载全部内置规则时普通英文输入不产生任何修饰', () => {
    expect(planInputRuleModification(engine, inputCtx('plain text', 10, 'input.type', 't'))).toBeNull()
  })
})

// ===== 触发面门控 =====

describe('userEvent 门控（Input 类触发面）', () => {
  it('仅消费 input.type 与 input.type.compose', () => {
    expect(pipelineConsumesUserEvent('input.type')).toBe(true)
    expect(pipelineConsumesUserEvent('input.type.compose')).toBe(true)
    expect(pipelineConsumesUserEvent('delete.backward')).toBe(false)
    expect(pipelineConsumesUserEvent('delete.selection')).toBe(false)
    expect(pipelineConsumesUserEvent('input.paste')).toBe(false)
    expect(pipelineConsumesUserEvent('undo')).toBe(false)
  })

  it('delete.* 与其他事件 → null（Delete 管线归 #9）', () => {
    const engine = engineOf(['builtin-fw2hw-double'])
    expect(planInputRuleModification(engine, inputCtx('。。', 2, 'delete.backward', ''))).toBeNull()
    expect(planInputRuleModification(engine, inputCtx('。。', 2, 'input.paste', '。。'))).toBeNull()
  })

  it('Tab 触发模式规则（T 旗标）不经本管线命中（changeType 非 tab）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'x', replacement: 'HIT', options: 'rT' } satisfies SimpleRule)
    expect(planInputRuleModification(engine, inputCtx('x', 1, 'input.type', 'x'))).toBeNull()
  })
})

// ===== 选区语义（#47 B 方向：多光标 per-range 评估） =====

describe('选区语义（单选区基线）', () => {
  const engine = engineOf(['builtin-fw2hw-double'])

  it('单选区命中 → selection 单对象（旧形态保持：单选区不走数组通道）', () => {
    const plan = planInputRuleModification(engine, inputCtx('。。', 2, 'input.type', '。'))
    expect(plan?.selection).toEqual({ anchor: 1, head: 1 })
  })

  it('唯一选区非塌缩（选区替换形态）→ null（SelectKey 包裹归 #9）', () => {
    expect(
      planInputRuleModification(engine, inputCtx('。。', 2, 'input.type', '。', [{ anchor: 0, head: 2 }])),
    ).toBeNull()
  })

  it('选区替换形态（replaced 非空）→ null：上游 changedStr.length < 1 同口径（#9 接缝）', () => {
    // 场景：前置已有一个 。（位置 0），选中 [1,6) 的 hello 键入。定稿 → 快照
    // 。。、光标塌缩在 2。同一上下文先证无 replaced 时规则可命中（正对照，
    // 防「规则本就不命中」的空测），再证 replaced 非空时被门拒绝——Input
    // 规则放行会基于残缺上下文命中并把被替换内容丢失，上游该事务只走
    // SelectKey 分支（#56 前以 autopair-input 为场景，清退后换存续规则钉同一门）
    const punct = engineOf(['builtin-fw2hw-double'])
    const ctx = (replaced: RuleInputPipelineContext['replaced']) =>
      inputCtx('。。', 2, 'input.type', '。', [{ anchor: 2, head: 2 }], replaced)
    expect(planInputRuleModification(punct, ctx(null))).not.toBeNull()
    expect(planInputRuleModification(punct, ctx({ from: 1, to: 6, text: 'hello' }))).toBeNull()
  })

  it('无选区（空数组，防御）→ null', () => {
    expect(planInputRuleModification(engine, inputCtx('。。', 2, 'input.type', '。', []))).toBeNull()
  })
})

// ===== per-range 评估（#47 B 方向：规则对每个塌缩 range 分别评估应用） =====
//
// 计划合成契约：
// - changes：每命中 range 一条，快照坐标、按 range 升序（平台 ChangeSet
//   同基准多条语义）；
// - selection：快照选区数 1 → 单对象（旧通道零迁移）；> 1 → 数组，按
//   range 原序逐 range 回设——命中 range 为引擎 cursor（替换后形态）加
//   前方 changes 长度差平移，未命中 range 为快照光标经全部 changes 映射
//   （平台 #498 数组多选区回设，mainIndex 恒 0 = 首 range 为主）；
// - tabstops：per-range 引擎产出拼接，后方 range 的组坐标按前方 delta
//   平移（同号并组即多光标单元，激活面天然支持）。

describe('per-range 评估：多光标全命中（票面主场景）', () => {
  const engine = engineOf(['builtin-fw2hw-double'])

  it('双光标各自行尾 。。 → 各自转换，selection 数组逐 range 回设（后方光标平移）', () => {
    // 快照：两行各 。。（双光标同时键入第二个 。），光标 [2, 5]
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。\n。。', 2, 'input.type.compose', '。', [
        { anchor: 2, head: 2 },
        { anchor: 5, head: 5 },
      ]),
    )
    expect(plan).toEqual({
      changes: [
        { offset: 0, length: 2, text: '.' },
        { offset: 3, length: 2, text: '.' },
      ],
      // range1 cursor 1（替换后形态）；range2 cursor 4 平移 delta(1-2=-1) → 3
      selection: [
        { anchor: 1, head: 1 },
        { anchor: 3, head: 3 },
      ],
    })
  })

  it('普通键入（input.type）多光标同语义（compose 与非 compose 同路径）', () => {
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。\n。。', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 5, head: 5 },
      ]),
    )
    expect(plan?.changes).toHaveLength(2)
    expect(plan?.selection).toEqual([
      { anchor: 1, head: 1 },
      { anchor: 3, head: 3 },
    ])
  })

  it('同 range 处替换体更长时（用户规则 autopair）后方光标正向平移', () => {
    // 快照 （\n（，双光标 [1, 3]；补全 （） 后第二光标 = 3 + delta(2-1=+1) = 4
// #56 清退后以用户规则引用 autopairInput 的形态钉住同一平移契约
    const autopair = engineOf([])
    autopair.addSimpleRules([
      {
        id: 'user-autopair-input',
        trigger: '[（《「『“”‘’《]',
        replacement: { kind: 'function', ref: 'autopairInput' },
        options: 'rF',
        priority: 10,
      },
    ])
    const plan = planInputRuleModification(
      autopair,
      inputCtx('（\n（', 1, 'input.type', '（', [
        { anchor: 1, head: 1 },
        { anchor: 3, head: 3 },
      ]),
    )
    expect(plan).toEqual({
      changes: [
        { offset: 0, length: 1, text: '（）' },
        { offset: 2, length: 1, text: '（）' },
      ],
      selection: [
        { anchor: 1, head: 1 },
        { anchor: 4, head: 4 },
      ],
    })
  })
})

describe('per-range 评估：部分命中', () => {
  const engine = engineOf(['builtin-fw2hw-double'])

  it('首个 range 不命中、次 range 命中 → 单条 change，未命中光标原位保留', () => {
    // 快照：x。\n。。（第一光标左文单句号不命中；第二光标命中）
    const plan = planInputRuleModification(
      engine,
      inputCtx('x。\n。。', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 5, head: 5 },
      ]),
    )
    expect(plan).toEqual({
      changes: [{ offset: 3, length: 2, text: '.' }],
      // range1 光标 2 在 change 前方不动；range2 cursor 4（前方无其他 change）
      selection: [
        { anchor: 2, head: 2 },
        { anchor: 4, head: 4 },
      ],
    })
  })

  it('命中在前、未命中在后 → 未命中光标经 change 映射平移', () => {
    // 快照：。。\nx。：首 range 命中（change [0,2)→'.'），次 range 光标
    // 5 映射：5 ≥ 2 → 5 + (1-2) = 4
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。\nx。', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 5, head: 5 },
      ]),
    )
    expect(plan).toEqual({
      changes: [{ offset: 0, length: 2, text: '.' }],
      selection: [
        { anchor: 1, head: 1 },
        { anchor: 4, head: 4 },
      ],
    })
  })

  it('多选区全部不命中 → null（多光标原样保留，链照常）', () => {
    expect(
      planInputRuleModification(
        engine,
        inputCtx('x。\ny。', 2, 'input.type', '。', [
          { anchor: 2, head: 2 },
          { anchor: 5, head: 5 },
        ]),
      ),
    ).toBeNull()
  })
})

describe('per-range 评估：非塌缩与防御边界', () => {
  const engine = engineOf(['builtin-fw2hw-double'])

  it('非塌缩 range 跳过评估、选区原样保留（映射后）；塌缩 range 照常命中', () => {
    // 快照：。。  + 行尾选区（选中 y）：塌缩 range 命中，选区 range 保留
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。\nyzz', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 4, head: 5 },
      ]),
    )
    expect(plan).toEqual({
      changes: [{ offset: 0, length: 2, text: '.' }],
      // 选区 [4,5) 在 change 后方：两端各平移 -1 → [3,4)
      selection: [
        { anchor: 1, head: 1 },
        { anchor: 3, head: 4 },
      ],
    })
  })

  it('全部 range 非塌缩 → 无可评估目标 → null', () => {
    expect(
      planInputRuleModification(
        engine,
        inputCtx('。。。。', 2, 'input.type', '。', [
          { anchor: 0, head: 2 },
          { anchor: 2, head: 4 },
        ]),
      ),
    ).toBeNull()
  })

  it('任一 range 越界（防御）→ 整体不接管返回 null（不产出含越界坐标的选区数组）', () => {
    expect(
      planInputRuleModification(
        engine,
        inputCtx('。。', 2, 'input.type', '。', [
          { anchor: 99, head: 99 },
          { anchor: 2, head: 2 },
        ]),
      ),
    ).toBeNull()
  })

  it('紧邻光标的匹配区间重叠 → 后 range 放弃修饰（无 change、光标经映射保留）', () => {
    // 快照：。。|。（range1 光标 2、range2 光标 3 紧邻）。range1 命中
    // [0,2)；range2 左文末尾 。。 跨越 range1 光标（[1,3)）与前 change
    // 重叠——后者放弃，避免 ChangeSet 重叠
    const withTabstops = planInputRuleWithTabstops(
      engine,
      inputCtx('。。。', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 3, head: 3 },
      ]),
    )
    expect(withTabstops?.plan).toEqual({
      changes: [{ offset: 0, length: 2, text: '.' }],
      // range2 光标 3 ≥ 2 → 3 + (1-2) = 2
      selection: [
        { anchor: 1, head: 1 },
        { anchor: 2, head: 2 },
      ],
    })
    // 放弃的 range2 不携带 tabstop（只有命中 range1 的 $0）
    expect(withTabstops?.tabstops).toEqual([{ number: 0, from: 1, to: 1 }])
  })

  it('trigger_right 右延伸使前 change 越过光标 → 后命中按 changeEnd（非光标）拦下', () => {
    // 快照 。。》》双光标 [2, 4]：range1 命中 [0,2) + 右侧配对端 》 右延伸
    // → matchRange [0,3)（changeEnd 越过 range2 光标前一个字符）；range2
    // 命中 [2,4) 与之重叠（2 < 3）→ 放弃。防御若误比光标（2 < 2 false）
    // 会漏放，本用例钉住 changeEnd 口径
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。》》', 2, 'input.type', '》', [
        { anchor: 2, head: 2 },
        { anchor: 4, head: 4 },
      ]),
    )
    expect(plan).toEqual({
      changes: [{ offset: 0, length: 3, text: '.' }],
      // range2 光标 4 ≥ 3 → 4 + (1-3) = 2
      selection: [
        { anchor: 1, head: 1 },
        { anchor: 2, head: 2 },
      ],
    })
  })
})

describe('per-range 评估：作用域与保护区逐 range 判定', () => {
  it('围栏代码内 range 被 scopeHint=Code 拦下、正文 range 照常命中（部分命中）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: '。', replacement: '。!', options: 't' } satisfies SimpleRule)
    // 光标 6 在围栏内（。 后）；光标 14 在正文 。。 尾（doc 长 14）
    const doc = '```js\n。\n```\n。。'
    const plan = planInputRuleModification(
      engine,
      inputCtx(doc, 6, 'input.type', '。', [
        { anchor: 6, head: 6 },
        { anchor: 14, head: 14 },
      ]),
      { scopeQuery: makeSyntaxFake(doc).query },
    )
    expect(plan?.changes).toEqual([{ offset: 13, length: 1, text: '。!' }])
  })

  it('保护区内 range 跳过、区外 range 照常命中（#27 探针逐 range）', () => {
    const engine = engineOf(['builtin-fw2hw-double'])
    // 行 1 的 。。 落在用户保护区（含 PROTECT 的自定义正则块）；行 2 不在
    const protectedZone = {
      isProtected: (lineText: string, column: number) =>
        lineText.includes('PROTECT') ? column > 0 : false,
    }
    const plan = planInputRuleModification(
      engine,
      inputCtx('PROTECT 。。\n。。', 10, 'input.type', '。', [
        { anchor: 10, head: 10 },
        { anchor: 13, head: 13 },
      ]),
      { protectedZone },
    )
    expect(plan?.changes).toEqual([{ offset: 11, length: 2, text: '.' }])
  })
})

describe('per-range 评估：tabstop 组按 range 平移拼接', () => {
  it('双光标各自命中带 $1 的规则 → 同号两组、后方组平移前方 delta', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'q', replacement: 'A$1B', options: 'r' } satisfies SimpleRule)
    // 快照：q\nq，双光标 [1, 3]
    const withTabstops = planInputRuleWithTabstops(
      engine,
      inputCtx('q\nq', 1, 'input.type', 'q', [
        { anchor: 1, head: 1 },
        { anchor: 3, head: 3 },
      ]),
    )
    expect(withTabstops?.plan.changes).toEqual([
      { offset: 0, length: 1, text: 'AB' },
      { offset: 2, length: 1, text: 'AB' },
    ])
    // range1 $1 @1；range2 $1 相对 3、平移 delta(+1) → 4
    expect(withTabstops?.tabstops).toEqual([
      { number: 1, from: 1, to: 1 },
      { number: 1, from: 4, to: 4 },
    ])
  })
})

describe('per-range 评估：三光标与多级平移', () => {
  const engine = engineOf(['builtin-fw2hw-double'])

  it('三光标全命中 → 两条 delta 累计平移（恰好不多不少）', () => {
    // 快照：三行各 。。，光标 [2, 5, 8]
    const withTabstops = planInputRuleWithTabstops(
      engine,
      inputCtx('。。\n。。\n。。', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 5, head: 5 },
        { anchor: 8, head: 8 },
      ]),
    )
    expect(withTabstops?.plan).toEqual({
      changes: [
        { offset: 0, length: 2, text: '.' },
        { offset: 3, length: 2, text: '.' },
        { offset: 6, length: 2, text: '.' },
      ],
      // 逐条平移 -1 累计：cursor 1 / 4-1 / 7-2
      selection: [
        { anchor: 1, head: 1 },
        { anchor: 3, head: 3 },
        { anchor: 5, head: 5 },
      ],
    })
    // tabstops 三组拼接同平移口径（$0：4-1 / 7-2）
    expect(withTabstops?.tabstops).toEqual([
      { number: 0, from: 1, to: 1 },
      { number: 0, from: 3, to: 3 },
      { number: 0, from: 5, to: 5 },
    ])
  })

  it('中间 range 未命中（位于两条 change 之间）→ 只受前方 delta 影响', () => {
    // 快照：。。\nx。\n。。：range2 左文 x。 不命中，光标 5 ∈ 两条 change 之间
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。\nx。\n。。', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 5, head: 5 },
        { anchor: 8, head: 8 },
      ]),
    )
    expect(plan?.changes).toHaveLength(2)
    expect(plan?.selection).toEqual([
      { anchor: 1, head: 1 },
      // range2 光标 5：change1 [0,2) 后方 → 5-1 = 4；change2 [6,8) 前方（5 ≤ 6 不再影响）
      { anchor: 4, head: 4 },
      { anchor: 6, head: 6 },
    ])
  })

  it('非塌缩反向选区（anchor > head）映射后反向形态保持', () => {
    // 快照：。。\nyzz：range2 反向选区 head 4 ← anchor 5，映射 [3,4)
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。\nyzz', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 5, head: 4 },
      ]),
    )
    expect(plan?.selection).toEqual([
      { anchor: 1, head: 1 },
      { anchor: 4, head: 3 },
    ])
  })

  it('未命中光标恰在 change 起点（端点接触）→ 不吞不夹、位置不变', () => {
    // 快照 x。？。\n？？（长 7）：range2 命中 [5,7)；range1 光标 5 ==
    // matchFrom（端点接触，非严格内部）→ 正常收录，range1 光标不变
    const plan = planInputRuleModification(
      engine,
      inputCtx('x。？。\n？？', 5, 'input.type', '？', [
        { anchor: 5, head: 5 },
        { anchor: 7, head: 7 },
      ]),
    )
    expect(plan?.changes).toEqual([{ offset: 5, length: 2, text: '?' }])
    expect(plan?.selection).toEqual([
      { anchor: 5, head: 5 },
      { anchor: 6, head: 6 },
    ])
  })
})

describe('per-range 评估：吞并与重叠防御（审查 A-F1/B-F2 修复）', () => {
  it('长回退匹配吞掉前方未命中光标 → 该命中放弃（不产出乱序 selection）', () => {
    // 用户规则 trigger qqq：range2 的 matchRange [2,5) 严格包含 range1
    // 光标 3——修复前 selection [{4,4},{3,3}] 降序（CM6 create 抛错）
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'qqq', replacement: 'X$0Y', options: 'r' } satisfies SimpleRule)
    const plan = planInputRuleModification(
      engine,
      inputCtx('aqqqq', 3, 'input.type', 'q', [
        { anchor: 3, head: 3 },
        { anchor: 5, head: 5 },
      ]),
    )
    expect(plan).toBeNull()
  })

  it('吞并判定不含端点接触：matchRange 端点恰为其他光标 → 正常收录', () => {
    // 快照 。。。。：range1 命中 [0,2)；range2 光标 3 命中 [1,3)——由
    // change 区间重叠防御先拦（matchFrom 1 < prev.changeEnd 2）；range3
    // 光标 4 命中 [2,4)：与 range1 的 change 端点相邻（2 == 2）不重叠、
    // 与 range1 光标 2 端点接触不吞，但严格包含 range2 光标 3 → 吞并放弃
    const engine = engineOf(['builtin-fw2hw-double'])
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。。。', 2, 'input.type', '。', [
        { anchor: 2, head: 2 },
        { anchor: 3, head: 3 },
        { anchor: 4, head: 4 },
      ]),
    )
    expect(plan).toEqual({
      changes: [{ offset: 0, length: 2, text: '.' }],
      selection: [
        { anchor: 1, head: 1 },
        { anchor: 2, head: 2 },
        { anchor: 3, head: 3 },
      ],
    })
  })

  it('吞并防御覆盖非塌缩选区：matchRange 严格相交前选区区间 → 放弃', () => {
    const engine = engineOf(['builtin-fw2hw-double'])
    // 快照 。？？（长 3）：range2 命中 [1,3)（末尾 ？？）；range1 非塌缩
    // 选中 [1,2)——严格相交（1 < 2 && 1 < 3）→ range2 放弃 → 无命中
    const plan = planInputRuleModification(
      engine,
      inputCtx('。？？', 3, 'input.type', '？', [
        { anchor: 1, head: 2 },
        { anchor: 3, head: 3 },
      ]),
    )
    expect(plan).toBeNull()
  })

  it('乱序快照（防御）→ 整体不接管返回 null', () => {
    expect(
      planInputRuleModification(
        engineOf(['builtin-fw2hw-double']),
        inputCtx('。。\n。。', 2, 'input.type', '。', [
          { anchor: 5, head: 5 },
          { anchor: 2, head: 2 },
        ]),
      ),
    ).toBeNull()
  })
})

describe('per-range 评估：引擎匹配位置回归（#47 定位附验迁移）', () => {
  it('后 range 的 leftDoc 含前 range 的 。。（更早匹配）时 matchRange 仍紧贴各自光标', () => {
    // 单光标即可钉住引擎行为：前文 offset 3 处已有 。。，光标处再输入 。
    // ——leftRegex 尾锚 (?![\s\S]) 保证取紧贴光标的匹配
    const engine = engineOf(['builtin-fw2hw-double'])
    const doc = '- 好。。bar。。'
    const plan = planInputRuleModification(engine, inputCtx(doc, doc.length, 'input.type', '。'))
    expect(plan?.changes).toEqual([{ offset: doc.length - 2, length: 2, text: '.' }])
  })

  it('双光标同文档下两处匹配互不干扰（各自 leftDoc 末尾的 。。）', () => {
    const engine = engineOf(['builtin-fw2hw-double'])
    // 行 1 光标前有更早的 。。（offset 0 起）；两 range 各命中紧贴自己的 。
    //（`。。x。。\n。。` = 8 字符：行 1 [0,5)、行 2 。。 [6,8)）
    const plan = planInputRuleModification(
      engine,
      inputCtx('。。x。。\n。。', 5, 'input.type', '。', [
        { anchor: 5, head: 5 },
        { anchor: 8, head: 8 },
      ]),
    )
    expect(plan?.changes).toEqual([
      { offset: 3, length: 2, text: '.' },
      { offset: 6, length: 2, text: '.' },
    ])
  })
})


// ===== 作用域注入（#5 切片 B：树版 detectScopeViaQuery 换传） =====

describe('作用域注入（树版 detectScopeViaQuery）', () => {
  it('Text 限定规则在围栏代码内被 scopeHint=Code 拦下；正文内照常命中', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: '。', replacement: '。!', options: 't' } satisfies SimpleRule)
    // 围栏内：```js\n。\n``` 光标 7（。 之后）
    const inCode = planInputRuleModification(
      engine,
      inputCtx('```js\n。\n```', 7, 'input.type', '。'),
      { scopeQuery: makeSyntaxFake('```js\n。\n```').query },
    )
    expect(inCode).toBeNull()
    const inText = planInputRuleModification(
      engine,
      inputCtx('x。', 2, 'input.type', '。'),
      { scopeQuery: makeSyntaxFake('x。').query },
    )
    expect(inText?.changes[0]?.text).toBe('。!')
  })

  it('非 All 规则在场而查询缺席 → 不接管返回 null（#5：不 fallback 正则）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: '。', replacement: '。!', options: 't' } satisfies SimpleRule)
    // options 不带 scopeQuery：无法判定作用域 → 不接管（查询缺席由装配层
    // 解释为「不接管」，管线不猜）
    expect(planInputRuleModification(engine, inputCtx('x。', 2, 'input.type', '。'))).toBeNull()
  })

  it('非 All 规则在场、查询拒绝（ok:false）→ 不接管返回 null（评审 P3：拒绝不静默归 Text 施加规则修饰）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: '。', replacement: '。!', options: 't' } satisfies SimpleRule)
    // 若拒绝静默归 Text：本用例的正文命中（'。!'）仍会发生——期望 null 钉住
    // 「查询拒绝 = 不接管」而非「查询拒绝 = Text」（spec §二拒绝口径）
    expect(
      planInputRuleModification(engine, inputCtx('x。', 2, 'input.type', '。'), {
        scopeQuery: makeRejectingQuery(),
      }),
    ).toBeNull()
  })
})

// ===== 计划换算（ApplyResult → plan） =====

describe('applyResultToPlan：matchRange/newText/cursor → changes/selection', () => {
  it('区间与文本逐字段换算', () => {
    const plan = applyResultToPlan({
      newText: 'AB',
      cursor: 5,
      tabstops: [],
      matchRange: { from: 2, to: 4 },
    })
    expect(plan).toEqual({
      changes: [{ offset: 2, length: 2, text: 'AB' }],
      selection: { anchor: 5, head: 5 },
    })
  })
})

// ===== 工单 #9：Delete 触发管线（联动删除计划） =====
//
// 语境约定：快照 text 为**事务后**文档（原生删除已发生）、replaced 为被
// 删文本（事务前 LF 坐标）、selections 为删除后残留光标。期望计划的
// changes 相对快照坐标。

describe('Delete 管线：内置规则联动删除矩阵（真实数据端到端）', () => {
  const engine = engineOf(DELETE_RULE_IDS)

  it('$|$ 退格 → 联动删除两侧 $（del-inline-formula，上游 toA 同口径）', () => {
    // 事务前 $$、光标 1；退格删 [0,1) 的 $ → 快照 $、replaced {0,1,'$'}
    const r = planDeleteRuleModification(engine, inputCtx('$', 0, 'delete.backward', '', [{ anchor: 0, head: 0 }], { from: 0, to: 1, text: '$' }))
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 1, text: '' }],
      selection: { anchor: 0, head: 0 },
    })
  })

  it('==|== 退格（删第二个 =）→ 联动删除整对高亮标记（del-highlight）', () => {
    // 事务前 ====（空高亮 ==|==）、光标 2；退格删 [1,2) 的 = → 快照 ===、光标 1
    const r = planDeleteRuleModification(engine, inputCtx('===', 1, 'delete.backward', '', [{ anchor: 1, head: 1 }], { from: 1, to: 2, text: '=' }))
    // 引擎命中 [0,4) 替换 ''；换算回快照：to 4-1=3 → 快照 [0,3) 全删
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 3, text: '' }],
      selection: { anchor: 0, head: 0 },
    })
  })

  it('【|】 退格 → 联动删除配对括号（autopair-delete，函数体规则）', () => {
    // 事务前 【】、光标 1；退格删 [0,1) 的 【 → 快照 】
    const r = planDeleteRuleModification(engine, inputCtx('】', 0, 'delete.backward', '', [{ anchor: 0, head: 0 }], { from: 0, to: 1, text: '【' }))
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 1, text: '' }],
      selection: { anchor: 0, head: 0 },
    })
  })

  it('【|】 Delete 键（forward，删 】）→ 同样联动删除（光标取区间左端）', () => {
    // 事务前 【】、光标 1；Delete 删 [1,2) 的 】 → 快照 【
    const r = planDeleteRuleModification(engine, inputCtx('【', 1, 'delete.forward', '', [{ anchor: 1, head: 1 }], { from: 1, to: 2, text: '】' }))
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 1, text: '' }],
      selection: { anchor: 0, head: 0 },
    })
  })

  it('空块级公式中间行退格 → 整块删除（del-block-formula）', () => {
    // 事务前 $$\n\n$$、光标 3（中间空行行首）；退格删 [2,3) 的 \n
    const r = planDeleteRuleModification(engine, inputCtx('$$\n$$', 2, 'delete.backward', '', [{ anchor: 2, head: 2 }], { from: 2, to: 3, text: '\n' }))
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 5, text: '' }],
      selection: { anchor: 0, head: 0 },
    })
  })

  it('空代码块退格（删开栏末个 `）→ 整块删除且保留缩进（del-codeblock）', () => {
    // 事务前 "  ```\n  ```"、光标 5；退格删 [4,5) 的 ` → 快照 "  ``\n  ```"
    const r = planDeleteRuleModification(engine, inputCtx('  ``\n  ```', 4, 'delete.backward', '', [{ anchor: 4, head: 4 }], { from: 4, to: 5, text: '`' }))
    // 引擎命中 [0,11) 替换 [[1]]="  "；换算：to 11-1=10 → 快照 [0,10) → "  "
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 10, text: '  ' }],
      selection: { anchor: 2, head: 2 },
    })
  })

  it('双链末尾退格（删 ]）→ 联动删除整个 ![[...]]（del-wikilink）', () => {
    // 事务前 ![[img.png]]、光标 12；退格删 [11,12) 的 ] → 快照 ![[img.png]
    const r = planDeleteRuleModification(engine, inputCtx('![[img.png]', 11, 'delete.backward', '', [{ anchor: 11, head: 11 }], { from: 11, to: 12, text: ']' }))
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 11, text: '' }],
      selection: { anchor: 0, head: 0 },
    })
  })

  it('有内容的 $a$ 删闭合 $ 不触发（上游语义：仅空对联动）', () => {
    // 事务前 $a$、光标 3；退格删 [2,3) 的 $：右侧无 $ 可配
    const r = planDeleteRuleModification(engine, inputCtx('$a', 2, 'delete.backward', '', [{ anchor: 2, head: 2 }], { from: 2, to: 3, text: '$' }))
    expect(r).toBeNull()
  })

  it('delete.cut 删整对（如剪切整个 ![[img.png]]）→ 换算后空操作返回 null（原生即终态）', () => {
    const r = planDeleteRuleModification(engine, inputCtx('', 0, 'delete.cut', '', [{ anchor: 0, head: 0 }], { from: 0, to: 12, text: '![[img.png]]' }))
    expect(r).toBeNull()
  })
})

describe('Delete 管线：触发面门控与边界', () => {
  const engine = engineOf(DELETE_RULE_IDS)
  /** $|$ 退格场景的合法 delete 上下文（事件名可覆写） */
  const deleteCtx = (userEvent: string, extra: Partial<RuleInputPipelineContext> = {}): RuleInputPipelineContext => ({
    ...inputCtx('$', 0, userEvent, '', [{ anchor: 0, head: 0 }], { from: 0, to: 1, text: '$' }),
    ...extra,
  })

  it('白名单五类可消费，dedent 与非 delete 事件不响应', () => {
    expect(pipelineConsumesDeleteEvent('delete.backward')).toBe(true)
    expect(pipelineConsumesDeleteEvent('delete.forward')).toBe(true)
    expect(pipelineConsumesDeleteEvent('delete.selection')).toBe(true)
    expect(pipelineConsumesDeleteEvent('delete.cut')).toBe(true)
    expect(pipelineConsumesDeleteEvent('delete.line')).toBe(true)
    expect(pipelineConsumesDeleteEvent('delete.dedent')).toBe(false)
    expect(pipelineConsumesDeleteEvent('input.type')).toBe(false)
    expect(pipelineConsumesDeleteEvent('undo')).toBe(false)
  })

  it('白名单外 delete.* 不产出计划', () => {
    expect(planDeleteRuleModification(engine, deleteCtx('delete.dedent'))).toBeNull()
    expect(planDeleteRuleModification(engine, deleteCtx('input.type'))).toBeNull()
  })

  it('inputText 非空（违背平台契约）不消费；replaced 为 null 不消费', () => {
    expect(planDeleteRuleModification(engine, deleteCtx('delete.backward', { inputText: 'x' }))).toBeNull()
    expect(planDeleteRuleModification(engine, deleteCtx('delete.backward', { replaced: null }))).toBeNull()
    expect(planDeleteRuleModification(engine, deleteCtx('delete.backward', { replaced: { from: 0, to: 0, text: '' } }))).toBeNull()
  })

  it('多选区（多区间 replaced 最小包围 + 拼接语义）→ null：事务前重建不可信，不猜', () => {
    // 双光标各自退格删 $：快照 "x" 残留双光标，replaced 为两区间拼接
    const r = planDeleteRuleModification(
      engine,
      inputCtx('x', 0, 'delete.backward', '', [
        { anchor: 0, head: 0 },
        { anchor: 1, head: 1 },
      ], { from: 0, to: 2, text: '$$' }),
    )
    expect(r).toBeNull()
  })
})

// ===== 工单 #9：SelectKey 触发管线（选中包裹计划） =====
//
// 语境约定：快照 text 为键入后文档（选区已被键入字符替换）、replaced
// 为被替换的选区内容（包裹目标）、inputText 为触发键。

describe('SelectKey 管线：内置规则选中包裹矩阵（真实数据端到端）', () => {
  const engine = engineOf(SELECTKEY_RULE_IDS)

  /** 选中 hello（[0,5)）后键入触发键的上下文 */
  const wrapCtx = (key: string): RuleInputPipelineContext =>
    inputCtx(key, 1, 'input.type', key, [{ anchor: 1, head: 1 }], { from: 0, to: 5, text: 'hello' })

  it('选中后键 · → 行内代码包裹，$0 tabstop 覆盖选中文本（sel-wrap-backtick）', () => {
    const r = planSelectKeyRuleModification(engine, wrapCtx('·'))
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 1, text: '`hello`' }],
      selection: { anchor: 1, head: 1 },
    })
    // ${0:${SEL}} → $0 组覆盖 hello（光标落组首）
    expect(r?.tabstops).toEqual([{ number: 0, from: 1, to: 6 }])
  })

  it('选中后键 【 → [ ] 半角方括号包裹（sel-wrap-symbols，函数体规则）', () => {
    const r = planSelectKeyRuleModification(engine, wrapCtx('【'))
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 1, text: '[hello]' }],
      selection: { anchor: 1, head: 1 },
    })
  })

  it('选中后键 ¥ → $ $ 包裹（sel-wrap-symbols）', () => {
    const r = planSelectKeyRuleModification(engine, wrapCtx('¥'))
    expect(r?.plan?.changes[0]?.text).toBe('$hello$')
  })

  it('选中后键 “（开引号）→ null：#56 收窄后让位平台选区包裹兜底', () => {
    const r = planSelectKeyRuleModification(engine, wrapCtx('“'))
    expect(r).toBeNull()
  })

  it('用户规则引用 selWrapCjkBrackets 函数（#56 清退后用户域仍可包裹 （）', () => {
    // 票面红线：用户规则不受退役政策限制——与退役内置项同触发式、同函数
    // 引用的用户规则照常执行（出厂形态的等价能力归 test/rule-retirement.test.ts）
    const userEngine = engineOf([...SELECTKEY_RULE_IDS])
    userEngine.addSimpleRules([
      {
        id: 'user-cjk-wrap',
        trigger: '《（',
        replacement: { kind: 'function', ref: 'selWrapCjkBrackets' },
        options: 'sF',
        priority: 40,
      },
    ])
    const r = planSelectKeyRuleModification(userEngine, wrapCtx('（'))
    expect(r?.plan?.changes[0]?.text).toBe('（hello）')
  })

  it('非触发键（x）→ null：包裹目标保留在 replaced 但无规则命中', () => {
    expect(planSelectKeyRuleModification(engine, wrapCtx('x'))).toBeNull()
  })

  it('选中后键 】（无对应规则）→ null', () => {
    expect(planSelectKeyRuleModification(engine, wrapCtx('】'))).toBeNull()
  })
})

describe('SelectKey 管线：触发面门控与边界', () => {
  const engine = engineOf(SELECTKEY_RULE_IDS)

  it('纯插入（replaced null）→ null（Input 管线领地）', () => {
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('·', 1, 'input.type', '·', [{ anchor: 1, head: 1 }], null),
    )
    expect(r).toBeNull()
  })

  it('IME 定稿纯塌缩组合（compose + replaced null）→ null：无包裹目标（Input 管线领地）', () => {
    // 平台 #593 起 compose 定稿经组合期净变更推导携带替换侧，但纯塌缩
    // 组合（组合起点无选区）与迟入组合（compositionupdate 兜底）仍为 null
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('·', 1, 'input.type.compose', '·', [{ anchor: 1, head: 1 }], null),
    )
    expect(r).toBeNull()
  })

  it('IME 定稿替换选区（compose + replaced）→ 包裹计划（#64：对齐上游双形态门）', () => {
    // 上游 cm_extensions.ts Selection Replace 分支的门本就是
    // input.type ∥ input.type.compose 双形态（v6.0.9 L62-67）——平台 #593
    // 起 compose 替换侧可达，本门随之对齐
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('·', 1, 'input.type.compose', '·', [{ anchor: 1, head: 1 }], { from: 0, to: 5, text: 'hello' }),
    )
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 1, text: '`hello`' }],
      selection: { anchor: 1, head: 1 },
    })
  })

  it('IME 定稿替换选区：【/¥/￥ 各自产出符号转换包裹（诊断探针转正，#64）', () => {
    // 2026-10-18 真宿主症状「选中文字按全角【/¥/￥ 不生效」的红探针场景——
    // 红转绿条件 = 平台携带 replaced（vsidian#593）+ 组件放行 compose 门
    for (const [key, wrap] of [
      ['【', '[abcdef]'],
      ['¥', '$abcdef$'],
      ['￥', '$abcdef$'],
    ] as const) {
      const r = planSelectKeyRuleModification(
        engine,
        inputCtx(key, 1, 'input.type.compose', key, [{ anchor: 1, head: 1 }], { from: 0, to: 6, text: 'abcdef' }),
      )
      expect(r?.plan?.changes[0]?.text, '键 ' + key).toBe(wrap)
    }
  })

  it('IME 定稿替换侧空区间（from === to）→ null：无包裹目标', () => {
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('·', 1, 'input.type.compose', '·', [{ anchor: 1, head: 1 }], { from: 0, to: 0, text: '' }),
    )
    expect(r).toBeNull()
  })

  it('delete.* 事件不进 SelectKey 管线（replaced 语义为被删文本）', () => {
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('', 0, 'delete.selection', '', [{ anchor: 0, head: 0 }], { from: 0, to: 5, text: 'hello' }),
    )
    expect(r).toBeNull()
  })

  it('多选区替换（多区间 replaced 拼接语义）→ null：单计划无法忠实表达多区间', () => {
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('··', 1, 'input.type', '··', [
        { anchor: 1, head: 1 },
        { anchor: 2, head: 2 },
      ], { from: 0, to: 11, text: 'hello world' }),
    )
    expect(r).toBeNull()
  })

  it('多字符键入（—— 形态）不命中：引擎 triggerKeys 逐字符解析，多字符键必然不中', () => {
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('——', 2, 'input.type', '——', [{ anchor: 2, head: 2 }], { from: 0, to: 5, text: 'hello' }),
    )
    expect(r).toBeNull()
  })
})

// ===== 工单 #6：compose 去重核验（平台单发结论 + 双发防御性钉住） =====
//
// 平台核验结论（vsidian liveInstance.ts @ origin/main，2026-10-09 核对）：
// IME 定稿不会双发——两条驱动路径物理分离且互斥：
// 1. 事务路径（maybeDriveAddonBehaviors）双重门：userEvent 含 '.compose'
//    显式排除在前，组合期门控（composing / blankComposition 在场）在后
//    ——Chromium 实证定稿事务先于 compositionend 派发、恒处于组合期
//    窗口内，两道门至少一道拦截；
// 2. compositionend 钩子（maybeDriveAddonBehaviorsForComposeCommit）：
//    每次组合结束至多补发一次 'input.type.compose'（净定稿文本）。
// 端到端实证：平台 test/browser/addonT07Behaviors.mjs 场景 4（真实 CDP
// Input.imeSetComposition + insertText）断言「定稿驱动恰好一次」。compositionend
// 之后的普通 input.type 事务是独立键入（如定稿后按键），本应各自驱动——
// 不属同一定稿的双发。插件侧无需显式去重（管线纯函数、无跨调用状态）；
// 本节测试钉住两道边界：同一次驱动内三管线对 compose 按 replaced 形态
// 分流互斥（#64 后：null → 仅 Input 可命中；非空 → SelectKey 可进、
// Input 的 replaced 门挡住），与异常双发下修饰已生效的重复驱动不二次改写（真实时序：链首次 applyEdits 在其
// await 求值时同步 dispatch 修饰事务，早于任何后续驱动微任务——第二次
// 驱动到达时文档已演进）。

describe('工单 #6：compose 事件单次驱动内三管线互斥（不重复处理）', () => {
  const engine = engineOf([...DELETE_RULE_IDS, ...SELECTKEY_RULE_IDS, 'builtin-fw2hw-double'])

  it('Delete 管线白名单不含 compose：input.type.compose（即便携带删除侧形态）→ null', () => {
    expect(
      planDeleteRuleModification(
        engine,
        inputCtx('。。', 2, 'input.type.compose', '。'),
      ),
    ).toBeNull()
    expect(
      planDeleteRuleModification(
        engine,
        inputCtx('。', 0, 'input.type.compose', '', [{ anchor: 0, head: 0 }], { from: 0, to: 2, text: '。。' }),
      ),
    ).toBeNull()
  })

  it('SelectKey 管线认 compose 双形态（#64 后）：compose 携带 replaced → 包裹（形态分流互斥仍成立）', () => {
    // 互斥前提从「userEvent 门独立拦截」改为「replaced 形态分流」：
    // null → 仅 Input 管线可命中；非空 → SelectKey 可进、Input 管线的
    // replaced 门（replaced !== null → null）挡住纯插入路径
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('·', 1, 'input.type.compose', '·', [{ anchor: 1, head: 1 }], { from: 0, to: 1, text: 'x' }),
    )
    expect(r?.plan?.changes[0]?.text).toBe('`x`')
  })
})

describe('工单 #6：异常双发下的行为安全（修饰已生效后的重复驱动不二次改写）', () => {
  it('同一 IME 定稿双发（compose 补发 + 普通事务重复到达）：第二次以演进后文档进管线 → 不再命中', () => {
    const engine = engineOf(['builtin-fw2hw-double'])
    // 第一次：compositionend 补发路径（input.type.compose，净定稿文本）
    const first = planInputRuleModification(engine, inputCtx('。。', 2, 'input.type.compose', '。'))
    expect(first?.changes).toEqual([{ offset: 0, length: 2, text: '.' }])
    // 平台应用计划后的文档演进（changes[0] 落盘）
    const change = first?.changes[0]
    expect(change).toBeDefined()
    const applied =
      change !== undefined
        ? '。。'.slice(0, change.offset) + change.text + '。。'.slice(change.offset + change.length)
        : ''
    expect(applied).toBe('.')
    // 万一同一定稿又以普通 input.type 双发：第二次驱动到达时修饰事务已
    // 落盘（平台时序保证），以演进后快照进管线——文档中已无全角句号，
    // 规则不再命中 → null，无第二次改写（无双重转换）
    expect(planInputRuleModification(engine, inputCtx(applied, 1, 'input.type', '。'))).toBeNull()
  })
})

// ===== 工单 #27：保护区 × 规则触发（「用户规则尊重保护区」的管线注入位） =====
//
// 语义锚点：上游 rule_processor.ts:22-29——检查列 = 事件类为 input（前缀）
// 时回退一列（刚键入字符所在列），否则用列本身；命中保护区 → 规则不触发。
// 上游仅 Input 类（triggerCvtRule）有此检查；Delete/SelectKey 为本票对
// #9 管线的对称扩展（票面范围），规格记录于 docs/specs/protected-zones.md。

describe('保护区注入：Input 管线（上游语义同构）', () => {
  const engine = engineOf(['builtin-fw2hw-double'])

  /** stub 探针：列 ∈ [2,5) 为保护区（覆盖注入形态的最小可控行内区间） */
  const stubZone = { isProtected: (_line: string, column: number) => column >= 2 && column < 5 }

  it('检查列回退一列：`。。` 光标列 4 → 检查列 3 ∈ 保护区 → 不触发', () => {
    // 快照 ab。。（光标 4，inputText 。）：列 4 回退 3，落在 [2,5) → null
    const r = planInputRuleModification(engine, inputCtx('ab。。', 4, 'input.type', '。'), {
      protectedZone: stubZone,
    })
    expect(r).toBeNull()
  })

  it('同一行光标列 2（检查列 1 出区）→ 照常触发（回退语义的出区对照）', () => {
    const r = planInputRuleModification(engine, inputCtx('。。', 2, 'input.type', '。'), {
      protectedZone: stubZone,
    })
    expect(r?.changes[0]?.text).toBe('.')
  })

  it('IME 定稿（input.type.compose）同样回退一列并跳过', () => {
    const r = planInputRuleModification(engine, inputCtx('ab。。', 4, 'input.type.compose', '。'), {
      protectedZone: stubZone,
    })
    expect(r).toBeNull()
  })

  it('真实探针（{{}} 模板）：`{{。。}}` 内键入 → 不触发；区外 `x。。` → 触发', () => {
    const zone = {
      isProtected: (line: string, column: number) =>
        isPositionProtected(line, column, parseUserDefinedRegExp('{{.*?}}|++')),
    }
    expect(
      planInputRuleModification(engine, inputCtx('{{。。}}', 4, 'input.type', '。'), {
        protectedZone: zone,
      }),
    ).toBeNull()
    expect(
      planInputRuleModification(engine, inputCtx('x。。', 3, 'input.type', '。'), {
        protectedZone: zone,
      })?.changes[0]?.text,
    ).toBe('.')
  })

  it('多行文档：保护区判定只看光标所在行', () => {
    const zone = {
      isProtected: (line: string, column: number) =>
        isPositionProtected(line, column, parseUserDefinedRegExp('{{.*?}}|++')),
    }
    // 第二行 {{。。}} 内键入、首行有无关 {{x}}：判定行 = 第二行
    expect(
      planInputRuleModification(engine, inputCtx('{{x}}\n{{。。}}', 10, 'input.type', '。'), {
        protectedZone: zone,
      }),
    ).toBeNull()
  })
})

describe('保护区注入：Delete 管线（票面对称扩展，列不回退）', () => {
  const engine = engineOf(DELETE_RULE_IDS)

  /** stub 探针：列 ∈ [0,2) 为保护区 */
  const stubZone = { isProtected: (_line: string, column: number) => column < 2 }

  it('事务前虚拟光标列 1 ∈ 保护区 → 联动删除不触发', () => {
    // 事务前 【】、退格删 【（replaced {0,1}）：虚拟光标 = to = 1，列不回退
    const r = planDeleteRuleModification(
      engine,
      inputCtx('】', 0, 'delete.backward', '', [{ anchor: 0, head: 0 }], { from: 0, to: 1, text: '【' }),
      { protectedZone: stubZone },
    )
    expect(r).toBeNull()
  })

  it('delete.* 事件检查列不回退：列 1 即查列 1（对照 Input 的回退）', () => {
    // 同场景把保护区收窄到仅列 0（若错误回退会查列 0 → 误跳过）
    const zone0 = { isProtected: (_l: string, c: number) => c === 0 }
    const r = planDeleteRuleModification(
      engine,
      inputCtx('】', 0, 'delete.backward', '', [{ anchor: 0, head: 0 }], { from: 0, to: 1, text: '【' }),
      { protectedZone: zone0 },
    )
    expect(r?.plan?.changes[0]?.text).toBe('')
  })

  it('保护区外照常联动删除', () => {
    const zone = {
      isProtected: (line: string, column: number) =>
        isPositionProtected(line, column, parseUserDefinedRegExp('{{.*?}}|++')),
    }
    const r = planDeleteRuleModification(
      engine,
      inputCtx('】', 0, 'delete.backward', '', [{ anchor: 0, head: 0 }], { from: 0, to: 1, text: '【' }),
      { protectedZone: zone },
    )
    expect(r?.plan).toEqual({
      changes: [{ offset: 0, length: 1, text: '' }],
      selection: { anchor: 0, head: 0 },
    })
  })
})

describe('保护区注入：SelectKey 管线（票面对称扩展，input 类回退一列）', () => {
  const engine = engineOf(SELECTKEY_RULE_IDS)

  /** wrapCtx 同上游测试：选中 hello [0,5) 键 ·；检查列 = replaced.from 列 0 回退 → 0 */
  const wrapCtx = (key: string): RuleInputPipelineContext =>
    inputCtx(key, 1, 'input.type', key, [{ anchor: 1, head: 1 }], { from: 0, to: 5, text: 'hello' })

  it('替换起点列 0 ∈ 保护区 → 包裹不触发', () => {
    const zone = { isProtected: (_l: string, c: number) => c === 0 }
    expect(planSelectKeyRuleModification(engine, wrapCtx('·'), { protectedZone: zone })).toBeNull()
  })

  it('保护区只罩列 1（回退后出区）→ 照常包裹（回退语义对照）', () => {
    const zone = { isProtected: (_l: string, c: number) => c === 1 }
    const r = planSelectKeyRuleModification(engine, wrapCtx('·'), { protectedZone: zone })
    expect(r?.plan?.changes[0]?.text).toBe('`hello`')
  })

  it('真实探针：事务前重建文档 `{{hello}}` 内选区替换 → 不触发', () => {
    // replaced.text = {{hello}}（事务前选区内容），重建 docText 即 {{hello}}
    const zone = {
      isProtected: (line: string, column: number) =>
        isPositionProtected(line, column, parseUserDefinedRegExp('{{.*?}}|++')),
    }
    const ctx = inputCtx('·', 1, 'input.type', '·', [{ anchor: 1, head: 1 }], {
      from: 0,
      to: 9,
      text: '{{hello}}',
    })
    expect(planSelectKeyRuleModification(engine, ctx, { protectedZone: zone })).toBeNull()
  })
})

// ===== 作用域计算的 All 短路（#5 切片 B：memo 已删，短路保留） =====
//
// 热路径现状：同一输入事务被行为链逐族驱动。两层设计的现存断言面：
// - All 短路（保留）：族内全部规则作用域含 All 时（内置 20 条全 All），
//   管线跳过作用域查询（fake 计数器不增），命中行为与显式判定一致；
// - memo（已删除）：原 (text,pos) 单槽缓存针对的是降级版全文 O(L) 正则
//   扫描的重复成本（审查 C-P1-1）；树版查询 µs 级无此成本，保留只会
//   增加陈旧风险——随 ruleScopeFallback 一并删除（#5 切片 B 决策）。
import { detectScopeViaQuery } from '../src/syntaxTreeQuery'

describe('作用域计算：All 短路（树版查询不触发）', () => {
  it('All 短路：全 All 族（内置 fw2hw）管线驱动不触发作用域查询', () => {
    const engine = engineOf(['builtin-fw2hw-double'])
    expect(engine.allRulesUnscoped()).toBe(true)
    const fake = makeSyntaxFake('。。')
    const plan = planInputRuleModification(engine, inputCtx('。。', 2, 'input.type', '。'), {
      scopeQuery: fake.query,
    })
    expect(plan?.changes).toEqual([{ offset: 0, length: 2, text: '.' }])
    expect(fake.counts.lineTypeAt).toBe(0)
    expect(fake.counts.inlineAt).toBe(0)
  })

  it('All 短路行为等价：全 All 族下短路（scopeHint=All）与显式树版判定的命中一致', () => {
    const engine = engineOf(['builtin-fw2hw-double'])
    // 光标 15（文末，代码围栏外的句尾）——fw2hw 左正则尾锚命中 。。[13,15)
    const docText = '```\ncode\n```\n。。'
    const ctx = inputCtx(docText, 15, 'input.type', '。')
    // 短路形态（管线实际路径）：scopeHint = All
    const viaPipeline = planInputRuleModification(engine, ctx)
    // 显式形态：同一文档与光标按树版查询判定（Text）直接喂引擎
    const scope = detectScopeViaQuery(makeSyntaxFake(docText).doc, makeSyntaxFake(docText).query, 15)
    expect(scope).not.toBeNull() // fake 查询不会拒绝（评审 P3 后拒绝返回 null）
    expect(scope!.scope).not.toBe('code') // 光标在围栏外，树版判定为非代码
    const explicit = engine.process({
      kind: RuleType.Input,
      docText: ctx.snapshot.text,
      selection: { from: 15, to: 15 },
      inserted: '。',
      changeType: 'input.type',
      scopeHint: scope!.scope,
    })
    expect(viaPipeline).not.toBeNull()
    expect(explicit).not.toBeNull()
    // 两种形态产出同一计划（matchRange [13,15) → .，cursor 落 $0）
    expect(viaPipeline?.changes).toEqual([{ offset: 13, length: 2, text: '.' }])
    expect(viaPipeline).toEqual(
      explicit ? { changes: [{ offset: 13, length: 2, text: '.' }], selection: { anchor: 14, head: 14 } } : null,
    )
    expect(explicit?.newText).toBe('.')
  })

  it('非 All 规则在场时真实查询（每次驱动各查各的——memo 已删，无缓存断言）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRules([
      { id: 'user-t', trigger: 'zz', replacement: 'ZZ', options: 't', priority: 1 }, // Text 作用域
      ...DEFAULT_BUILTIN_RULES.filter((r) => r.id === 'builtin-fw2hw-double'),
    ])
    expect(engine.allRulesUnscoped()).toBe(false)
    const fake = makeSyntaxFake('a zz')
    const ctx = inputCtx('a zz', 4, 'input.type', 'z')
    const first = planInputRuleModification(engine, ctx, { scopeQuery: fake.query })
    const second = planInputRuleModification(engine, ctx, { scopeQuery: fake.query })
    expect(first?.changes).toEqual([{ offset: 2, length: 2, text: 'ZZ' }])
    expect(second?.changes).toEqual([{ offset: 2, length: 2, text: 'ZZ' }])
    expect(fake.counts.lineTypeAt).toBeGreaterThan(0) // 真实走了查询
  })

  it('Delete / SelectKey 管线同享 All 短路', () => {
    // Delete 全 All 内置族：短路不查询
    const deleteEngine = engineOf(DELETE_RULE_IDS)
    const fakeDel = makeSyntaxFake('【')
    planDeleteRuleModification(
      deleteEngine,
      inputCtx('', 0, 'delete.backward', '', [{ anchor: 0, head: 0 }], { from: 0, to: 1, text: '【' }),
      { scopeQuery: fakeDel.query },
    )
    expect(fakeDel.counts.lineTypeAt).toBe(0)
    // SelectKey 全 All 内置族：短路不查询
    const selectEngine = engineOf(SELECTKEY_RULE_IDS)
    const fakeSel = makeSyntaxFake('·')
    planSelectKeyRuleModification(
      selectEngine,
      inputCtx('·', 1, 'input.type', '·', [{ anchor: 1, head: 1 }], { from: 0, to: 5, text: 'hello' }),
      { scopeQuery: fakeSel.query },
    )
    expect(fakeSel.counts.lineTypeAt).toBe(0)
  })

  it('allRulesUnscoped 惰性缓存：规则集变化后失效重算', () => {
    const engine = new RuleEngine()
    expect(engine.allRulesUnscoped()).toBe(true) // 空集 = 短路
    engine.addSimpleRules([{ id: 'user-t', trigger: 'zz', replacement: 'ZZ', options: 't' }])
    expect(engine.allRulesUnscoped()).toBe(false)
    engine.removeRule('user-t')
    expect(engine.allRulesUnscoped()).toBe(true)
  })
})

// ===== #37：R2-A1 事务前坐标换算（作用域判定的坐标系自洽） =====
//
// 缺陷机制：detectScopeViaQuery 的三输入必须同坐标系——doc（行几何/行文本
// 来自传入 text）、query（平台 experimental.syntax 闭包绑定实例，恒打
// **实时（事务后）文档**）、pos（管线传入）。修复前 Delete/SelectKey 传
// 事务前重建文档 + 事务前坐标：doc/pos 是事务前系而 query 是实时系，删除
// 大段时 pos 可越实时文档长度。#37 修复：两管线统一传 ctx.snapshot.text
// + 换算后的快照坐标（Delete 虚拟光标经 preOffsetToSnapshot、SelectKey 的
// replaced.from 恰为换算不动点 p ≤ from 恒等）。
//
// fake 基建口径：makeSyntaxFake(text) 的 doc 与 query 同源同一文本——以
// **快照文本**构造 fake 即如实模拟平台实时态（query 打实时文档）。
// 双层断言：打点断言（包装 query 记录 lineTypeAt 收到的 pos，钉换算契约）
// + 端到端语义断言（实时文档与事务前重建文档的结构差异使判定环境翻转，
// 钉判定文档与判定坐标的正确性）。触发面：仅非 All 用户规则在场（All
// 短路跳过查询；内置 20 条全 All）。

describe('R2-A1 事务前坐标换算（#37）', () => {
  /** 打点包装：记录 lineTypeAt 收到的 pos 序列（首项即判定 pos——detectScopeViaQuery 首查打判定点，code 分支的行扩展查询在其后） */
  function spyLineTypePos(query: SyntaxQuery): { query: SyntaxQuery; seen: number[] } {
    const seen: number[] = []
    const wrapped: SyntaxQuery = {
      lineTypeAt: (pos) => {
        seen.push(pos)
        return query.lineTypeAt(pos)
      },
      inlineAt: (pos) => query.inlineAt(pos),
    }
    return { query: wrapped, seen }
  }

  // ---- 打点断言：换算契约（query 收到的 pos 必须在快照坐标系内） ----

  it('打点：backward 删除大段（事务前光标越实时文档界）→ query 收换算后的 replaced.from', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'zz', replacement: 'ZZ', options: 'dt' } satisfies SimpleRule)
    // 快照（实时）仅 3 字符；replaced 被删 19 字符 → 事务前虚拟光标 to=19
    // 越实时文档长度。修复前传事务前 19（打点可证）；修复后经
    // preOffsetToSnapshot(19) = 19 - 19 = 0
    const spy = spyLineTypePos(makeSyntaxFake('abc').query)
    planDeleteRuleModification(
      engine,
      inputCtx('abc', 0, 'delete.backward', '', [{ anchor: 0, head: 0 }], { from: 0, to: 19, text: 'z'.repeat(19) }),
      { scopeQuery: spy.query },
    )
    expect(spy.seen[0]).toBe(0)
  })

  it('打点：forward 光标本就是 replaced.from（p ≤ from 恒等路径）→ query 原值收到', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'zz', replacement: 'ZZ', options: 'dt' } satisfies SimpleRule)
    // forward 虚拟光标 = replaced.from = 3，换算不动点——修复前后同值，
    // 钉住恒等路径不因修复偏移
    const spy = spyLineTypePos(makeSyntaxFake('abcy').query)
    planDeleteRuleModification(
      engine,
      inputCtx('abcy', 3, 'delete.forward', '', [{ anchor: 3, head: 3 }], { from: 3, to: 5, text: 'zz' }),
      { scopeQuery: spy.query },
    )
    expect(spy.seen[0]).toBe(3)
  })

  it('打点：SelectKey 大段替换 → query 收 replaced.from（换算不动点）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: '·', replacement: '《${SEL}》', options: 'st' } satisfies SimpleRule)
    // 事务前行 `x[[wiki]]（10 字符），选区 [2,10) 替换为 1 字符键入 → 快照
    // 3 字符；pos 恒为 replaced.from = 2（两文档前缀逐字节相同），修复改的
    // 是判定文档（doc 由事务前重建文本换为快照文本——语义断言覆盖）
    const spy = spyLineTypePos(makeSyntaxFake('`x`').query)
    planSelectKeyRuleModification(
      engine,
      inputCtx('`x`', 3, 'input.type', '`', [{ anchor: 3, head: 3 }], { from: 2, to: 10, text: '[[wiki]]' }),
      { scopeQuery: spy.query },
    )
    expect(spy.seen[0]).toBe(2)
  })

  // ---- 端到端语义断言：判定环境翻转（实时文档 vs 事务前重建文档） ----

  it('A72：正文行内公式选中删除 zz → Formula 规则接管（旧坐标落在公式外漏判）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'zz', replacement: 'ZZ', options: 'df' } satisfies SimpleRule)
    // 事务前 $azzb$ tail，选中删 [2,4)；快照 $ab$ tail。
    // 平台生产实例与 Chromium 按键探针确认：正文公式发 delete.selection，
    // 位置 2 判 Formula、位置 4 判 Text；围栏/行内代码正例则先被门控。
    const snapshot = '$ab$ tail'
    const spy = spyLineTypePos(makeSyntaxFake(snapshot).query)
    const r = planDeleteRuleModification(
      engine,
      inputCtx(snapshot, 2, 'delete.selection', '', [{ anchor: 2, head: 2 }], { from: 2, to: 4, text: 'zz' }),
      { scopeQuery: spy.query },
    )
    expect(spy.seen[0]).toBe(2)
    expect(r?.plan.changes).toEqual([{ offset: 2, length: 0, text: 'ZZ' }])
    const change = r!.plan.changes[0]!
    expect(snapshot.slice(0, change.offset) + change.text + snapshot.slice(change.offset + change.length)).toBe('$aZZb$ tail')
  })

  it('A72 对照：非公式正文选中删除 zz → Formula 规则不接管', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'zz', replacement: 'ZZ', options: 'df' } satisfies SimpleRule)
    const r = planDeleteRuleModification(
      engine,
      inputCtx('ab tail', 1, 'delete.selection', '', [{ anchor: 1, head: 1 }], { from: 1, to: 3, text: 'zz' }),
      { scopeQuery: makeSyntaxFake('ab tail').query },
    )
    expect(r).toBeNull() // 原生删除 ab tail 即终态
  })

  it('语义：Delete 换算点在实时正文 → Code 限定规则不接管（修复前事务前 pos 打进实时反引号 span 误命中）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'zz', replacement: 'ZZ', options: 'dc' } satisfies SimpleRule)
    // 事务前 azzb`cd`（'zz' 在正文区、span [4,8) 外），选中删 [1,3)：
    // 快照 ab`cd`（span [2,6)）。修复前传事务前光标 3 → 打实时 span 内误
    // 判 Code 命中；修复后换算 pos 1（实时 'b'，text）→ 不接管
    const r = planDeleteRuleModification(
      engine,
      inputCtx('ab`cd`', 1, 'delete.selection', '', [{ anchor: 1, head: 1 }], { from: 1, to: 3, text: 'zz' }),
      { scopeQuery: makeSyntaxFake('ab`cd`').query },
    )
    expect(r).toBeNull()
  })

  it('语义：Delete 换算点在实时反引号 span 内 → Code 限定规则接管（修复前事务前 pos 打实时文末漏判为 Text）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'zz', replacement: 'ZZ', options: 'dc' } satisfies SimpleRule)
    // 事务前 a`zzb`（'zz' 在 span [1,6) 内），选中删 [2,4)：快照 a`b`（4 字
    // 符，span [1,4)）。修复前传事务前光标 4——恰等于实时长度（钳制不发生：
    // detectScopeViaQuery 的 min 按事务前 doc 长度 6），inlineAt(4) 打实时
    // 落在半开 span [1,4) 之外误判 Text 漏接管；修复后换算 pos 2（实时
    // 'b'，span 内）→ Code 接管
    const r = planDeleteRuleModification(
      engine,
      inputCtx('a`b`', 2, 'delete.selection', '', [{ anchor: 2, head: 2 }], { from: 2, to: 4, text: 'zz' }),
      { scopeQuery: makeSyntaxFake('a`b`').query },
    )
    expect(r?.plan?.changes[0]?.text).toBe('ZZ')
  })

  it('语义：SelectKey 事务前行 wikilink 区段排除实时反引号 span → Text 限定规则不接管（修复前用事务前行文本误判 inLink）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: '`', replacement: '《${SEL}》', options: 'st' } satisfies SimpleRule)
    // 事务前行 `x[[wiki]]：选区 [2,10)（[[wiki]]）键入 ` → 快照 `x`。
    // inlineAt(2) 打实时（span [0,3) 内 → code）不变；链接排除的行文本
    // 修复前取事务前行（REG_WIKILINK 区段 [2,10) 含 pos → inLink → Text
    // 误命中），修复后取实时行 `x`（无 wikilink → Code 不接管）
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('`x`', 3, 'input.type', '`', [{ anchor: 3, head: 3 }], { from: 2, to: 10, text: '[[wiki]]' }),
      { scopeQuery: makeSyntaxFake('`x`').query },
    )
    expect(r).toBeNull()
  })

  it('语义：同一场景 Code 限定规则接管（翻转后判定环境为 Code 的对照面）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: '`', replacement: '《${SEL}》', options: 'sc' } satisfies SimpleRule)
    // 与上一用例互补：修复后判 Code → 'sc' 规则命中，包裹目标 replaced.text
    const r = planSelectKeyRuleModification(
      engine,
      inputCtx('`x`', 3, 'input.type', '`', [{ anchor: 3, head: 3 }], { from: 2, to: 10, text: '[[wiki]]' }),
      { scopeQuery: makeSyntaxFake('`x`').query },
    )
    expect(r?.plan?.changes[0]?.text).toBe('《[[wiki]]》')
  })

  // ---- 回归钉住：Input 管线本就自洽（快照即实时文档，无换算） ----

  it('回归打点：Input 管线 query 收快照光标原值（#25 以来口径不变）', () => {
    const engine = new RuleEngine()
    engine.addSimpleRule({ trigger: 'zz', replacement: 'ZZ', options: 't' } satisfies SimpleRule)
    const spy = spyLineTypePos(makeSyntaxFake('a zz').query)
    planInputRuleModification(engine, inputCtx('a zz', 4, 'input.type', 'z'), { scopeQuery: spy.query })
    expect(spy.seen[0]).toBe(4)
  })
})
