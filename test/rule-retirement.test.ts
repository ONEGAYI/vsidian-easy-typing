// 内置规则清退契约（#56）：出厂清单退役 + 旧安装磁盘副本回收 + 用户域零
// 影响。退役判定与对照表落档见 docs/specs/rule-engine.md「内置规则清退
// （#56）」节；语义边界：
// - 退役 id 不再出现在 DEFAULT_BUILTIN_RULES 与新装磁盘；sel-wrap-quotes
//   收窄触发至闭引号 ”’（开引号让位平台选区包裹兜底）；
// - 旧安装 builtin-rules.json 中的**未改写**退役副本在装载时被回收——
//   enabled 差异不算改写（开关不是内容）；内容已改写的副本保留（不静
//   默丢失用户修改，作为仍可用的规则继续装载与编辑）；
// - 恢复条目对退役 id 返回 false；恢复出厂不含退役 id；外部重载同口径
//   （退役副本经外部同步写回不再复活）；
// - 用户规则域完全不受退役影响：与退役内置项同 id、同触发式、同效果的
//   用户规则照常装载与执行（票面红线）。
import { describe, expect, it } from 'vitest'
import { RuleEngine, RuleType, RuleScope } from '../src/rules/rule-engine'
import {
  DEFAULT_BUILTIN_RULES,
  RETIRED_BUILTIN_RULES,
  RETIRED_BUILTIN_RULE_IDS,
  stripRetiredBuiltins,
} from '../src/rules/default-rules'
import { RuleStore, type RuleStoreIo } from '../src/rules/rule-store'
import {
  registerRuleInputBehaviors,
  registerRuleDeleteSelectKeyBehaviors,
} from '../src/ruleBehaviorIntercept'
import type { AddonBehaviorRegistration } from '../types/vendor/shared/addonBehaviors'
import type { SimpleRule } from '../src/rules/rule-engine'

/** 内存 IO mock（对齐 rule-store.test.ts 形态：files 暴露给断言） */
function memoryIo(initial: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initial))
  const io: RuleStoreIo = {
    readText: async (path) => files.get(path) ?? null,
    writeText: async (path, content) => {
      files.set(path, content)
      return true
    },
    list: async () => [...files.keys()],
  }
  return { files, io }
}

const retiredById = new Map(RETIRED_BUILTIN_RULES.map((r) => [r.id, r]))

describe('出厂清单退役（#56）', () => {
  it('退役 id 不在 DEFAULT_BUILTIN_RULES，快照与出厂清单同源同构', () => {
    const defaultIds = new Set(DEFAULT_BUILTIN_RULES.map((r) => r.id))
    for (const id of RETIRED_BUILTIN_RULE_IDS) {
      expect(defaultIds.has(id), `${id} 应已从出厂清单退役`).toBe(false)
      expect(retiredById.get(id), `${id} 的退役快照应在场`).toBeDefined()
    }
  })

  it('全部 6 个退役 id 均已退出 DEFAULT_BUILTIN_RULES，含多版本快照回收', () => {
    expect(RETIRED_BUILTIN_RULE_IDS).toEqual([
      'builtin-autopair-input',
      'builtin-sel-wrap-cjk-brackets',
      'builtin-autopair-jump',
      'builtin-cjk-quote-key',
      'builtin-autopair-delete',
      'builtin-sel-wrap-quotes',
    ])
  })
})

describe('stripRetiredBuiltins（退役回收纯函数）', () => {
  it('未改写副本（含键序打乱与 enabled 差异）→ 回收；removed 置位', () => {
    const cjk = retiredById.get('builtin-sel-wrap-cjk-brackets')!
    const autopair = retiredById.get('builtin-autopair-input')!
    // 键序打乱 + enabled 翻转：JSON 化后重排键序模拟外部工具回写形态
    const shuffled = JSON.parse(
      JSON.stringify({ enabled: false, ...cjk }, (_k, v) => v),
    ) as SimpleRule
    const keeper = DEFAULT_BUILTIN_RULES.find((r) => r.id === 'builtin-fw2hw-double')!
    const { rules, removed } = stripRetiredBuiltins([shuffled, autopair, keeper])
    expect(removed).toBe(true)
    expect(rules.map((r) => r.id)).toEqual(['builtin-fw2hw-double'])
  })

  it('内容已改写（trigger / replacement 变化）→ 保留', () => {
    const cjk = retiredById.get('builtin-sel-wrap-cjk-brackets')!
    const modifiedTrigger: SimpleRule = { ...cjk, trigger: '《（「' }
    const autopair = retiredById.get('builtin-autopair-input')!
    const modifiedReplacement: SimpleRule = {
      ...autopair,
      replacement: { kind: 'function', ref: 'selWrapQuotes' },
    }
    const { rules, removed } = stripRetiredBuiltins([modifiedTrigger, modifiedReplacement])
    expect(removed).toBe(false)
    expect(rules).toHaveLength(2)
  })
})

describe('RuleStore 装载回收（#56：新装 / 旧安装 / 重载一致口径）', () => {
  it('新装：磁盘种子不含退役 id', async () => {
    const { files, io } = memoryIo()
    const store = new RuleStore(io)
    await store.init()
    const ids = store.getSnapshot().builtin.map((r) => r.id)
    for (const id of RETIRED_BUILTIN_RULE_IDS) {
      expect(ids, `新装不应含退役 id ${id}`).not.toContain(id)
    }
    expect(JSON.parse(files.get('builtin-rules.json')!).map((r: { id: string }) => r.id)).not.toContain(
      'builtin-sel-wrap-cjk-brackets',
    )
  })

  it('旧安装：未改写退役副本被回收（磁盘重写不含退役 id），其余规则与顺序保留', async () => {
    const legacy = [
      retiredById.get('builtin-sel-wrap-cjk-brackets')!,
      DEFAULT_BUILTIN_RULES.find((r) => r.id === 'builtin-sel-wrap-symbols')!,
      retiredById.get('builtin-autopair-input')!,
      DEFAULT_BUILTIN_RULES.find((r) => r.id === 'builtin-conv-backtick')!,
    ]
    const { files, io } = memoryIo({
      'builtin-rules.json': JSON.stringify(legacy),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    // 存活顺序保留在前，缺失出厂项按 init 补种在后；全集为当前出厂项
    const ids = store.getSnapshot().builtin.map((r) => r.id)
    expect(ids.slice(0, 2)).toEqual(['builtin-sel-wrap-symbols', 'builtin-conv-backtick'])
    expect(new Set(ids).size).toBe(DEFAULT_BUILTIN_RULES.length)
    for (const id of RETIRED_BUILTIN_RULE_IDS) expect(ids).not.toContain(id)
    // 磁盘被重写为回收后形态（外部工具直读看到的即新面）
    const onDisk = JSON.parse(files.get('builtin-rules.json')!) as { id: string }[]
    expect(onDisk.map((r) => r.id).slice(0, 2)).toEqual([
      'builtin-sel-wrap-symbols',
      'builtin-conv-backtick',
    ])
  })

  it('旧安装：内容已改写的退役副本保留且可执行（不静默丢失用户修改）', async () => {
    const modified = { ...retiredById.get('builtin-sel-wrap-cjk-brackets')!, trigger: '《（「' }
    const { io } = memoryIo({
      'builtin-rules.json': JSON.stringify([modified]),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    const kept = store.getSnapshot().builtin.find((r) => r.id === 'builtin-sel-wrap-cjk-brackets')
    expect(kept?.trigger).toBe('《（「')
    const engine = new RuleEngine()
    engine.addSimpleRules(store.getSnapshot().builtin)
    const result = engine.process({
      kind: RuleType.SelectKey,
      docText: 'xabcz',
      selection: { from: 1, to: 4 },
      inserted: '（',
      changeType: 'input.type',
      scopeHint: RuleScope.All,
      key: '（',
    })
    expect(result?.newText).toBe('（abc）')
  })

  it('外部重载：退役副本经外部同步写回不再复活', async () => {
    const { files, io } = memoryIo()
    const store = new RuleStore(io)
    await store.init()
    files.set(
      'builtin-rules.json',
      JSON.stringify([
        retiredById.get('builtin-autopair-input')!,
        ...store.getSnapshot().builtin,
      ]),
    )
    await store.init() // watcher 重载同入口
    expect(
      store.getSnapshot().builtin.some((r) => r.id === 'builtin-autopair-input'),
    ).toBe(false)
  })

  it('恢复条目与恢复出厂均不复活退役 id', async () => {
    const { io } = memoryIo()
    const store = new RuleStore(io)
    await store.init()
    expect(await store.restoreBuiltinRule('builtin-sel-wrap-cjk-brackets')).toBe(false)
    expect(await store.resetAllBuiltinRules()).toBe(true)
    expect(
      store.getSnapshot().builtin.some((r) => RETIRED_BUILTIN_RULE_IDS.includes(r.id ?? '')),
    ).toBe(false)
  })
})

describe('用户域零影响（#56 票面红线）', () => {
  it('与退役内置项同 id、同触发式、同效果的用户规则照常装载与执行', async () => {
    // 同 id 同效果：用户域不受退役判定波及（stripRetiredBuiltins 只作用于
    // builtin 文件的装载路径，user 文件原样透传）
    const twin = {
      ...retiredById.get('builtin-sel-wrap-cjk-brackets')!,
      id: 'user-twin-1',
    }
    const sameId = retiredById.get('builtin-autopair-input')!
    const { io } = memoryIo({
      'user-rules.json': JSON.stringify([twin, sameId]),
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    const user = store.getSnapshot().user
    expect(user.map((r) => r.id)).toEqual(['user-twin-1', 'builtin-autopair-input'])
    const engine = new RuleEngine()
    engine.addSimpleRules(user)
    const wrap = engine.process({
      kind: RuleType.SelectKey,
      docText: 'xabcz',
      selection: { from: 1, to: 4 },
      inserted: '《',
      changeType: 'input.type',
      scopeHint: RuleScope.All,
      key: '《',
    })
    expect(wrap?.newText).toBe('《abc》')
    const pair = engine.process({
      kind: RuleType.Input,
      docText: 'a（',
      selection: { from: 2, to: 2 },
      inserted: '（',
      changeType: 'input.type',
      scopeHint: RuleScope.All,
      key: '（',
    })
    expect(pair?.newText).toBe('（）') // newText 只含 matchRange 替换段（刚键入的 （）
  })
})

// ===== 行为注册 harness（真实链：RuleStore 快照 → 族解析 → 注册回调） =====

/** 行为注册面子集（对齐生产注册形态；rulesSource 喂 store 快照） */
function registerWithSource(source: { builtin: SimpleRule[]; user: SimpleRule[] }) {
  const registrations: AddonBehaviorRegistration[] = []
  const behaviors = {
    register: (reg: AddonBehaviorRegistration) => {
      registrations.push(reg)
      return { ok: true as const, key: `ONEGAYI.vsidian-easy-typing#${reg.id}` }
    },
    onChanged: () => () => {},
  }
  const channel = { request: async () => ({ ok: false as const, reason: 'test' }) }
  const rulesSource = {
    snapshot: () => source,
    onUpdate: () => {},
  }
  registerRuleInputBehaviors({ behaviors, channel, language: 'zh-CN', rulesSource })
  registerRuleDeleteSelectKeyBehaviors({ behaviors, channel, language: 'zh-CN', rulesSource })
  return registrations
}

/** 迁移写失败注入：仅 builtin-rules.json 写返回 false，其余照常 */
function memoryIoBuiltinWriteFails(initial: Record<string, string> = {}) {
  const base = memoryIo(initial)
  const io: RuleStoreIo = {
    readText: base.io.readText,
    writeText: async (path, content) =>
      path === 'builtin-rules.json' ? false : base.io.writeText(path, content),
    list: base.io.list,
  }
  return { files: base.files, io }
}

describe('改写副本执行归属（#56：保留 ≠ 只存不执行）', () => {
  it('改写的 cjk-brackets 副本：真实注册链 07 族仍可产出包裹计划', async () => {
    const modified = { ...retiredById.get('builtin-sel-wrap-cjk-brackets')!, trigger: '《「' }
    const { io } = memoryIo({
      'builtin-rules.json': JSON.stringify([
        modified,
        DEFAULT_BUILTIN_RULES.find((r) => r.id === 'builtin-sel-wrap-symbols')!,
      ]),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    const regs = registerWithSource({ builtin: store.getSnapshot().builtin, user: [] })
    const sel = regs.find((r) => r.id === '07-selectkey-rules')!
    const plan = sel.onInput({
      userEvent: 'input.type',
      inputText: '《',
      replaced: { from: 0, to: 5, text: 'hello' },
      docUri: 'file:///a.md',
      snapshot: { text: '《', selections: [{ anchor: 1, head: 1 }], version: 1, revision: 1 },
    })
    expect(plan?.changes).toEqual([{ offset: 0, length: 1, text: '《hello》' }])
    expect(plan?.selection).toEqual({ anchor: 1, head: 1 })
  })

  it('改写的 autopair-input 副本：真实注册链 02 族仍可补全配对', async () => {
    const modified = { ...retiredById.get('builtin-autopair-input')!, trigger: '[《「]' }
    const { io } = memoryIo({
      'builtin-rules.json': JSON.stringify([
        modified,
        DEFAULT_BUILTIN_RULES.find((r) => r.id === 'builtin-conv-backtick')!,
      ]),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    const regs = registerWithSource({ builtin: store.getSnapshot().builtin, user: [] })
    const autopair = regs.find((r) => r.id === '02-autopair')!
    const plan = autopair.onInput({
      userEvent: 'input.type',
      inputText: '《',
      replaced: null,
      docUri: 'file:///a.md',
      snapshot: { text: '《', selections: [{ anchor: 1, head: 1 }], version: 1, revision: 1 },
    })
    expect(plan?.changes).toEqual([{ offset: 0, length: 1, text: '《》' }])
    expect(plan?.selection).toEqual({ anchor: 1, head: 1 })
  })

  it('改写的新退役 4 条副本：按 RETIRED_RULE_FAMILY_BY_ID 仍归原属族执行', async () => {
    const modJump = { ...retiredById.get('builtin-autopair-jump')!, priority: 4 }
    const modCjk = { ...retiredById.get('builtin-cjk-quote-key')!, priority: 9 }
    const modDel = { ...retiredById.get('builtin-autopair-delete')!, priority: 9 }
    const modQuotes = { ...retiredById.get('builtin-sel-wrap-quotes')!, trigger: '“”' }
    const { io } = memoryIo({
      'builtin-rules.json': JSON.stringify([modJump, modCjk, modDel, modQuotes]),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    const regs = registerWithSource({ builtin: store.getSnapshot().builtin, user: [] })

    const autopair = regs.find((r) => r.id === '02-autopair')!
    const jumpPlan = autopair.onInput({
      userEvent: 'input.type',
      inputText: '》',
      replaced: null,
      docUri: 'file:///a.md',
      snapshot: { text: '《》》', selections: [{ anchor: 2, head: 2 }], version: 1, revision: 1 },
    })
    expect(jumpPlan?.changes).toEqual([{ offset: 0, length: 3, text: '《》' }])

    const del = regs.find((r) => r.id === '06-delete-rules')!
    const delPlan = del.onInput({
      userEvent: 'delete.backward',
      inputText: '',
      replaced: { from: 0, to: 1, text: '【' },
      docUri: 'file:///a.md',
      snapshot: { text: '】', selections: [{ anchor: 0, head: 0 }], version: 1, revision: 1 },
    })
    expect(delPlan?.changes).toEqual([{ offset: 0, length: 1, text: '' }])

    const sel = regs.find((r) => r.id === '07-selectkey-rules')!
    const wrapPlan = sel.onInput({
      userEvent: 'input.type',
      inputText: '”',
      replaced: { from: 0, to: 2, text: '甲乙' },
      docUri: 'file:///a.md',
      snapshot: { text: '”', selections: [{ anchor: 1, head: 1 }], version: 1, revision: 1 },
    })
    expect(wrapPlan?.changes).toEqual([{ offset: 0, length: 1, text: '“甲乙”' }])
  })

  it('未改写副本回收后：新装形态的 07 族不装载退役 id（映射不复活）', async () => {
    const { io } = memoryIo()
    const store = new RuleStore(io)
    await store.init()
    const regs = registerWithSource({ builtin: store.getSnapshot().builtin, user: [] })
    const sel = regs.find((r) => r.id === '07-selectkey-rules')!
    const plan = sel.onInput({
      userEvent: 'input.type',
      inputText: '《',
      replaced: { from: 0, to: 5, text: 'hello' },
      docUri: 'file:///a.md',
      snapshot: { text: '《', selections: [{ anchor: 1, head: 1 }], version: 1, revision: 1 },
    })
    expect(plan).toBeNull()
  })
})

describe('4 条引号与配对规则整体退役回收（迁移至 vsidian 本体）', () => {
  const cjkQuoteSnapshots = RETIRED_BUILTIN_RULES.filter((r) => r.id === 'builtin-cjk-quote-key')
  const wrapQuoteSnapshots = RETIRED_BUILTIN_RULES.filter((r) => r.id === 'builtin-sel-wrap-quotes')
  const jumpSnapshot = retiredById.get('builtin-autopair-jump')!
  const deleteSnapshot = retiredById.get('builtin-autopair-delete')!

  it('未改写的全部历史快照（含 0.2.0/0.2.1/0.2.2 与 quotes 四字/两字、任意 enabled 态）装载即回收', async () => {
    const legacy: SimpleRule[] = [
      ...cjkQuoteSnapshots.map((r) => ({ ...r, enabled: false })),
      ...cjkQuoteSnapshots.map((r) => ({ ...r, enabled: true })),
      ...wrapQuoteSnapshots,
      { ...jumpSnapshot, enabled: true },
      { ...deleteSnapshot, enabled: false },
      DEFAULT_BUILTIN_RULES.find((r) => r.id === 'builtin-fw2hw-double')!,
    ]
    const { files, io } = memoryIo({
      'builtin-rules.json': JSON.stringify(legacy),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    const ids = store.getSnapshot().builtin.map((r) => r.id)
    for (const retiredId of [
      'builtin-cjk-quote-key',
      'builtin-sel-wrap-quotes',
      'builtin-autopair-jump',
      'builtin-autopair-delete',
    ]) {
      expect(ids, `${retiredId} 应已回收`).not.toContain(retiredId)
    }
    const onDiskIds = (JSON.parse(files.get('builtin-rules.json')!) as Array<{ id: string }>).map((r) => r.id)
    expect(onDiskIds).not.toContain('builtin-cjk-quote-key')
    expect(onDiskIds).not.toContain('builtin-sel-wrap-quotes')
    expect(onDiskIds).not.toContain('builtin-autopair-jump')
    expect(onDiskIds).not.toContain('builtin-autopair-delete')
  })

  it('改写过内容的退役副本保留原样（不丢失用户修改）', async () => {
    const rewrittenQuotes = { ...wrapQuoteSnapshots[0]!, trigger: '“‘’' }
    const rewrittenCjk = { ...cjkQuoteSnapshots[0]!, priority: 25 }
    const { io } = memoryIo({
      'builtin-rules.json': JSON.stringify([rewrittenQuotes, rewrittenCjk]),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    expect(store.getSnapshot().builtin.find((r) => r.id === 'builtin-sel-wrap-quotes')?.trigger).toBe('“‘’')
    expect(store.getSnapshot().builtin.find((r) => r.id === 'builtin-cjk-quote-key')?.priority).toBe(25)
  })

  it('旧安装 deletedBuiltinRuleIds 残留已退役 id：装载时自动清理并写回 rule-state.json', async () => {
    const { files, io } = memoryIo({
      'builtin-rules.json': JSON.stringify(DEFAULT_BUILTIN_RULES.filter((r) => r.id !== 'builtin-conv-hw2fw')),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({
        deletedBuiltinRuleIds: ['builtin-cjk-quote-key', 'builtin-autopair-jump', 'builtin-conv-hw2fw'],
      }),
    })
    const store = new RuleStore(io)
    await store.init()
    expect(store.getSnapshot().deletedBuiltinRuleIds).toEqual(['builtin-conv-hw2fw'])
    const persistedState = JSON.parse(files.get('rule-state.json')!) as { deletedBuiltinRuleIds: string[] }
    expect(persistedState.deletedBuiltinRuleIds).toEqual(['builtin-conv-hw2fw'])
  })

  it('外部重载同策略：退役规则经外部同步写回后重载同样回收', async () => {
    const { files, io } = memoryIo()
    const store = new RuleStore(io)
    await store.init()
    files.set(
      'builtin-rules.json',
      JSON.stringify([jumpSnapshot, cjkQuoteSnapshots[0]!, ...store.getSnapshot().builtin]),
    )
    await store.init()
    const ids = store.getSnapshot().builtin.map((r) => r.id)
    expect(ids).not.toContain('builtin-autopair-jump')
    expect(ids).not.toContain('builtin-cjk-quote-key')
  })
})

describe('迁移持久化失败（#56：不吞成成功空快照）', () => {
  it('迁移写失败：init 不抛错、缓存保留迁移后有效集合、存续规则仍可执行', async () => {
    const legacy = [
      retiredById.get('builtin-sel-wrap-cjk-brackets')!,
      retiredById.get('builtin-autopair-input')!,
      retiredById.get('builtin-sel-wrap-quotes')!,
      DEFAULT_BUILTIN_RULES.find((r) => r.id === 'builtin-fw2hw-double')!,
    ]
    const { files, io } = memoryIoBuiltinWriteFails({
      'builtin-rules.json': JSON.stringify(legacy),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await expect(store.init()).resolves.toBeUndefined()
    const snap = store.getSnapshot().builtin
    for (const id of RETIRED_BUILTIN_RULE_IDS) expect(snap.map((r) => r.id)).not.toContain(id)
    // 磁盘仍为旧形态（写失败未落盘）
    const onDisk = JSON.parse(files.get('builtin-rules.json')!) as Array<{ id: string }>
    expect(onDisk).toHaveLength(4)
    // 存续规则在缓存集合上照常执行（。。→.）
    const engine = new RuleEngine()
    engine.addSimpleRules(snap)
    const result = engine.process({
      kind: RuleType.Input,
      docText: '。。',
      selection: { from: 2, to: 2 },
      inserted: '。',
      changeType: 'input.type',
      scopeHint: RuleScope.All,
      key: '。',
    })
    expect(result?.newText).toBe('.')
  })

  it('写失败后恢复：下次 init 幂等重试迁移并落盘', async () => {
    const legacy = [
      retiredById.get('builtin-autopair-input')!,
      retiredById.get('builtin-cjk-quote-key')!,
      DEFAULT_BUILTIN_RULES.find((r) => r.id === 'builtin-fw2hw-double')!,
    ]
    const { files, io } = memoryIoBuiltinWriteFails({
      'builtin-rules.json': JSON.stringify(legacy),
      'user-rules.json': '[]',
      'rule-state.json': JSON.stringify({ deletedBuiltinRuleIds: [] }),
    })
    const store = new RuleStore(io)
    await store.init()
    expect(JSON.parse(files.get('builtin-rules.json')!)).toHaveLength(3) // 写失败：磁盘未动
    const good = memoryIo(Object.fromEntries(files.entries()))
    const store2 = new RuleStore(good.io)
    await store2.init()
    const onDisk = JSON.parse(good.files.get('builtin-rules.json')!) as Array<{ id: string; trigger?: string }>
    expect(onDisk.map((r) => r.id)).not.toContain('builtin-autopair-input')
    expect(onDisk.map((r) => r.id)).not.toContain('builtin-cjk-quote-key')
  })
})
