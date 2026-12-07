// 内置规则数据（工单 #1）——上游 easy-typing-obsidian v6.0.9
// src/default_rules.ts 全量原样移植（纯数据，零平台依赖）。
//
// 计数口径：上游实测 20 条（default_rules.ts 的 id 与六语言包
// builtinRuleDescriptions 键集一致），票面「22 条」为计数偏差，按全量
// 口径移植（见 docs/specs/rule-engine.md 已知边界）。#56 起清退 2 条
// 平台已覆盖的内置规则（见文件尾 RETIRED_BUILTIN_RULES），现役 18 条。
//
// 【#17 函数引用形态】上游 10 条函数体规则（F 旗标 + 函数体字符串）在此
// 迁移为函数引用：replacement 为 `{kind:'function', ref:'<id>'}`，函数本体
// 是 src/rules/function-table.ts 内的真函数（逐条语义对照，ref 映射表见
// 该模块头注）。平台 CSP 不放行 unsafe-eval，new Function 动态构造必被
// 拦截——引用形态是函数替换体在本平台的唯一装载形态（ADR-0003）。
// 匹配面（trigger/trigger_right/regex_flags）、优先级、描述与其余规则
// 仍为上游数据逐字段原样。
//
// description 为上游数据原样保留（中文）；展示层本地化沿用上游模式——
// 以规则 id 为键映射语言包 builtinRuleDescriptions（归 #19 i18n 完整化），
// 本模块不承载用户可见渲染。
//
// 内置规则逐条开关走平台「行为冲突管理」（行为注册粒度），本模块的
// enabled 字段是数据态默认值，不自建开关 UI（口径见工单 #1）。
import type { SimpleRule } from './rule-engine'

// 优先级分层（数字越小越优先）:
//   10: 自动配对 + 基础转换
//   15: 半角转全角（CJK字符后）
//   20: 全角转半角（连续两个全角标点）
//   30: 删除配对
//   40: 选中替换
//   50: 引用处理
//   100+: 用户自定义规则

export const DEFAULT_BUILTIN_RULES: (SimpleRule & { id: string })[] = [
  // ===== 自动配对 (priority 10) =====
  {
    id: 'builtin-autopair-jump',
    trigger: "《》|“”|““|‘’|‘‘|（）",
    trigger_right: "》|”|’|）",
    replacement: { kind: 'function', ref: 'autopairJump' },
    options: 'rF',
    priority: 5,
    description: '输入右侧配对符号时自动跳过，避免重复插入'
  },
  {
    id: 'builtin-cjk-quote-key',
    trigger: '[“”‘’]',
    trigger_right: '[”’]?',
    replacement: { kind: 'function', ref: 'cjkQuoteKey' },
    options: 'rF',
    priority: 10,
    description: '中文引号键兼容：右引号也能开新引号，已有闭引号时跳过',
  },
  {
    id: 'builtin-autopair-delete',
    trigger: "[【（《「『“‘]",
    trigger_right: "[】）》」』”’]",
    replacement: { kind: 'function', ref: 'autopairDelete' },
    options: 'drF',
    priority: 10,
    description: '删除全角括号/引号时同时删除配对',
  },

  // ===== 基础转换 (priority 10) =====
  { id: 'builtin-conv-backtick', trigger: '··', replacement: '`$0`', priority: 10, description: '连续中文间隔号 ·· 转行内代码' },
  {
    id: 'builtin-conv-codeblock',
    trigger: '(?<=^|\\n)([ \\t]*)`·',
    trigger_right: '`',
    replacement: '[[1]]```$0\n[[1]]```',
    options: 'r',
    priority: 10,
    description: '行内代码中继续输入 · 升级为代码块',
  },
  {
    id: 'builtin-conv-formula',
    trigger: '(￥￥|¥¥|\\$￥|\\$¥|\\$\\$)',
    trigger_right: '\\$?',
    replacement: { kind: 'function', ref: 'convFormula' },
    options: 'rF',
    priority: 10,
    description: '￥/$ 符号组合转行内或块级公式',
  },
  {
    id: 'builtin-conv-linestart',
    trigger: '(^|\\n)([》、])',
    replacement: { kind: 'function', ref: 'convLinestart' },
    options: 'rF',
    priority: 10,
    description: '行首 》 转引用标记、行首 、 转斜杠',
  },


  // ===== 半角转全角 (priority 15) =====
  {
    id: 'builtin-conv-hw2fw',
    trigger: '([\u4e00-\u9fa5\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af])([,.:?!;\(])',
    trigger_right: '\\)?',
    replacement: { kind: 'function', ref: 'convHw2fw' },
    options: 'rF',
    priority: 15,
    enabled: false,
    description: 'CJK字符后半角标点转全角',
  },

  // ===== 全角转半角 (priority 20) =====
  {
    id: 'builtin-fw2hw-double',
    trigger: "([。！；，：？》｜（《])\\1",
    trigger_right: '[）》]?',
    replacement: { kind: 'function', ref: 'fw2hwDouble' },
    options: 'rF',
    priority: 3,
    description: '连续输入两个相同全角标点转对应半角',
  },

  // ===== 删除配对 (priority 30) =====
  { id: 'builtin-del-inline-formula', trigger: '$', trigger_right: '$', replacement: '', options: 'd', priority: 30, description: '删除行内公式 $...$ 配对' },
  { id: 'builtin-del-highlight', trigger: '==', trigger_right: '==', replacement: '', options: 'd', priority: 30, description: '删除高亮 ==...== 配对' },
  { id: 'builtin-del-block-formula', trigger: '$$\n', trigger_right: '\n$$', replacement: '', options: 'd', priority: 30, description: '删除块级公式 $$...$$ 配对' },
  {
    id: 'builtin-del-codeblock',
    trigger: '(?<=^|\\n)([ \\t]*)```',
    trigger_right: '[ \\t]*\\n([ \\t]*)```',
    replacement: '[[1]]',
    options: 'dr',
    priority: 30,
    description: '快速删除空代码块',
  },
  {
    id: 'builtin-del-wikilink',
    trigger: ' ?!?\\[\\[[^\\n\\[\\]]*\\]\\]',
    replacement: '',
    options: 'dr',
    priority: 30,
    description: '快速删除双链及嵌入（![[]]）',
  },

  // ===== 选中替换 (priority 40) =====
  {
    id: 'builtin-sel-wrap-backtick',
    trigger: '·',
    replacement: '`${0:${SEL}}`',
    options: 's',
    priority: 40,
    description: '选中文字后输入 · 包裹为行内代码',
  },
  {
    id: 'builtin-sel-wrap-symbols',
    trigger: `【¥￥`,
    replacement: { kind: 'function', ref: 'selWrapSymbols' },
    options: 'sF',
    priority: 40,
    description: '选中文字后输入 【/¥/￥ 包裹为 []/$$',
  },
  {
    id: 'builtin-sel-wrap-quotes',
    trigger: `”’`,
    replacement: { kind: 'function', ref: 'selWrapQuotes' },
    options: 'sF',
    priority: 40,
    description: '选中文字后输入全角引号，配对引号包裹',
  },

  // ===== 引用处理 (priority 50) =====
  { id: 'builtin-quote-convert', trigger: '((?:^|\\n)\\s*>*) ?[>》]', replacement: '[[1]]> $0', options: 'r', priority: 50, description: '输入 > 或 》 转为 Markdown 引用标记' },
  { id: 'builtin-quote-space', trigger: '((?:^|\\n)\\s*>+)([^ >》]+)', replacement: '[[1]] [[2]]$0', options: 'r', priority: 50, description: '引用标记 > 后自动补空格' },
]

// ===== 内置规则清退（#56） =====
//
// 平台 vsidian 已提供同能力（符号补全/选区包裹，#123/#124/#595/#597），
// 下列内置规则清退出厂清单；仲裁序为「行为链先、内置兜底」——清退后
// 该能力回落平台原生实现，组件停用/命中与否不再影响。逐项对照表与
// 裁决记录见 docs/specs/rule-engine.md「内置规则清退（#56）」节。
//
// 【退役回收口径】退役不只是从出厂清单删除：旧安装 builtin-rules.json
// 已存在的副本不会被 init 自动清退（init 只补新不删旧），故装载路径
// 统一过 stripRetiredBuiltins——与出厂定义**内容一致**（enabled 差异不
// 算改写：开关是运行态不是内容）的副本回收；内容已被用户改写的副本
// 保留（不静默丢弃修改，作为仍可用的规则继续装载、可编辑）。函数表
// 本体（function-table.ts 的 autopairInput / selWrapCjkBrackets）不随
// 规则退役——用户规则仍可按引用形态消费（票面红线：用户域不受退役
// 政策限制）。
//
// 【快照形态】RETIRED_BUILTIN_RULES 是清退时点的出厂定义原样冻结——
// 回收判定以此对照；后续不随上游演化更新（演化即内容差异 → 保留）。

/** #56 清退的内置规则（清退时点出厂定义的冻结快照） */
export const RETIRED_BUILTIN_RULES: readonly (SimpleRule & { id: string })[] = [
  {
    id: 'builtin-autopair-input',
    trigger: '[（《「『“”‘’《]',
    replacement: { kind: 'function', ref: 'autopairInput' },
    options: 'rF',
    priority: 10,
    description: '输入全角括号/引号时自动补全配对',
  },
  {
    id: 'builtin-sel-wrap-cjk-brackets',
    trigger: `《（`,
    replacement: { kind: 'function', ref: 'selWrapCjkBrackets' },
    options: 'sF',
    priority: 40,
    description: '选中文字后输入《（，配对括号包裹',
  },
]

/** 退役内置规则 id 集（RETIRED_BUILTIN_RULES 的 id 投影） */
export const RETIRED_BUILTIN_RULE_IDS: readonly string[] = RETIRED_BUILTIN_RULES.map((r) => r.id)

/** 递归键序归一（内容等价判定用：外部工具回写可重排键序） */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(rec).sort()) out[key] = canonicalize(rec[key])
    return out
  }
  return value
}

/** 内容签名：剔除 enabled（开关是运行态）后递归键序归一的 JSON */
function ruleContentSignature(rule: SimpleRule): string {
  const { enabled: _enabled, ...rest } = rule
  return JSON.stringify(canonicalize(rest))
}

export interface StripRetiredResult {
  /** 回收后的规则列表（保留项保持原顺序） */
  rules: SimpleRule[]
  /** 是否发生回收（调用方据此决定是否重写磁盘） */
  removed: boolean
}

/**
 * 退役回收（#56 装载路径统一口径——init 与外部重载同入口）：
 * id 命中退役快照且内容与出厂定义一致的副本回收；内容已改写或 id 不
 * 在退役集的条目原样保留。磁盘缺字段的精简形态（外部工具写出的
 * 最小条目）因内容签名不同而保留——回收方向保守，宁可保留不误删。
 */
// ===== 出厂定义演化迁移（#56：quotes 触发面收窄） =====
//
// sel-wrap-quotes 的 trigger 从四字符（“”‘’ 开闭引号）收窄为两闭引号
//（”’）——开引号让位平台选区包裹。与退役回收不同，该条目仍在出厂清单，
// 但 init 只补缺失 id，旧安装既有条目不会自动更新——旧装触发面比新装
// 宽，行为不一致（#56 旧安装一致性口径）。装载路径（init 即外部重载
// 同入口）对「可证明未改写」的旧条目做内容感知升级：与被取代定义内容
// 一致（enabled 差异不算改写）→ 换成现役定义并保留 enabled；改写过的
// 原样保留。
//
// 只改 description 的演化不登记在此：展示层按 id 走 i18n 映射，磁盘旧文案
// 不呈现给用户。description 计入内容签名——此后演化该规则时登记的被取代
// 定义带着当时的 description，此前只改过文案的旧安装条目与它签名不等，
// 不会被认作「未改写」（对照表按 id 也只留一条签名）。

/** #56 出厂定义演化前的被取代定义快照（升级判定对照） */
export const SUPERSEDED_BUILTIN_RULES: readonly (SimpleRule & { id: string })[] = [
  {
    id: 'builtin-sel-wrap-quotes',
    trigger: `“”‘’`,
    replacement: { kind: 'function', ref: 'selWrapQuotes' },
    options: 'sF',
    priority: 40,
    description: '选中文字后输入全角引号，配对引号包裹',
  },
]

export interface UpgradeSupersededResult {
  /** 升级后的规则列表（顺序保持；未命中条目原引用） */
  rules: SimpleRule[]
  /** 是否发生升级（调用方据此决定是否重写磁盘） */
  changed: boolean
}

/**
 * 出厂定义演化迁移（#56 装载路径统一口径——init 与外部重载同入口）：
 * 与被取代定义内容一致的旧条目升级为现役出厂定义（enabled 取旧条目值
 * 保留）；内容已改写或 id 不在被取代集的条目原样保留。方向与退役回收
 * 一致保守——只在「证明未改写」时替换。
 */
export function upgradeSupersededBuiltins(
  rules: readonly SimpleRule[],
  defaults: readonly (SimpleRule & { id: string })[] = DEFAULT_BUILTIN_RULES,
): UpgradeSupersededResult {
  const supersededSignatures = new Map(
    SUPERSEDED_BUILTIN_RULES.map((r) => [r.id, ruleContentSignature(r)]),
  )
  const defaultsById = new Map(defaults.map((r) => [r.id, r]))
  const out: SimpleRule[] = []
  let changed = false
  for (const rule of rules) {
    const id = rule.id
    const baseline = id !== undefined ? supersededSignatures.get(id) : undefined
    const current = id !== undefined ? defaultsById.get(id) : undefined
    if (baseline !== undefined && current !== undefined && ruleContentSignature(rule) === baseline) {
      changed = true
      out.push({ ...current, enabled: rule.enabled })
      continue
    }
    out.push(rule)
  }
  return { rules: out, changed }
}

export function stripRetiredBuiltins(rules: readonly SimpleRule[]): StripRetiredResult {
  const signatures = new Map(RETIRED_BUILTIN_RULES.map((r) => [r.id, ruleContentSignature(r)]))
  const kept: SimpleRule[] = []
  let removed = false
  for (const rule of rules) {
    const baseline = rule.id !== undefined ? signatures.get(rule.id) : undefined
    if (baseline !== undefined && ruleContentSignature(rule) === baseline) {
      removed = true
      continue
    }
    kept.push(rule)
  }
  return { rules: kept, removed }
}

// ===== 出厂默认启用迁移（0.2.2：builtin-cjk-quote-key 由默认关改为默认开） =====
//
// 0.2.0/0.2.1 写盘的内置规则条目带 enabled: false；与 #56 退役/收窄同口径，
// 装载路径对「可证明为旧出厂默认关且未改写」的副本升级为现役默认开启定义
// （移除 enabled: false 并同步最新描述）。用户在设置页停用内置规则走
// deleteBuiltinRule（移出 builtin-rules.json + 记入 deletedBuiltinRuleIds），
// 不会留下 enabled: false 副本，停用后重启与重载都不会被本迁移复活。

/** 旧版本出厂默认关闭、现已改为默认启用的内置规则快照（升级判定对照） */
export const DEFAULT_ENABLED_MIGRATION_RULES: readonly (SimpleRule & { id: string })[] = [
  {
    id: 'builtin-cjk-quote-key',
    trigger: '[“”‘’]',
    trigger_right: '[”’]?',
    replacement: { kind: 'function', ref: 'cjkQuoteKey' },
    options: 'rF',
    priority: 10,
    enabled: false,
    description: '中文引号键兼容：空白段落开新引号，已有闭引号时跳过',
  },
  {
    id: 'builtin-cjk-quote-key',
    trigger: '[“”‘’]',
    trigger_right: '[”’]?',
    replacement: { kind: 'function', ref: 'cjkQuoteKey' },
    options: 'rF',
    priority: 10,
    enabled: false,
    description: '中文引号键兼容：右引号也能开新引号，已有闭引号时跳过',
  },
]

export interface UpgradeDefaultEnabledResult {
  /** 升级后的规则列表（顺序保持；未命中条目原引用） */
  rules: SimpleRule[]
  /** 是否发生升级（调用方据此决定是否重写磁盘） */
  changed: boolean
}

/**
 * 默认启用迁移（装载与外部重载同入口）：
 * 仅当磁盘条目 enabled === false 且内容签名命中旧版出厂默认关快照时，
 * 替换为现役默认开启定义（不带 enabled: false）；已开启、已改写或已
 * 经由 deleteBuiltinRule 停用移出的条目均不受影响。
 */
export function upgradeDefaultEnabledBuiltins(
  rules: readonly SimpleRule[],
  defaults: readonly (SimpleRule & { id: string })[] = DEFAULT_BUILTIN_RULES,
): UpgradeDefaultEnabledResult {
  const baselinesById = new Map<string, Set<string>>()
  for (const r of DEFAULT_ENABLED_MIGRATION_RULES) {
    let set = baselinesById.get(r.id)
    if (!set) {
      set = new Set<string>()
      baselinesById.set(r.id, set)
    }
    set.add(ruleContentSignature(r))
  }
  const defaultsById = new Map(defaults.map((r) => [r.id, r]))
  const out: SimpleRule[] = []
  let changed = false
  for (const rule of rules) {
    const id = rule.id
    const baselines = id !== undefined ? baselinesById.get(id) : undefined
    const current = id !== undefined ? defaultsById.get(id) : undefined
    if (
      rule.enabled === false &&
      baselines !== undefined &&
      current !== undefined &&
      current.enabled !== false &&
      baselines.has(ruleContentSignature(rule))
    ) {
      changed = true
      out.push({ ...current })
      continue
    }
    out.push(rule)
  }
  return { rules: out, changed }
}
