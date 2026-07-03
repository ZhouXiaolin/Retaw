# 流水→持仓：Rollup 全链路 Seed Demo

把 issue #10 落地的 Rollup 引擎接到真实数据上：股票持仓表的「持仓」「成本」从死值（hardcoded `number`）改为 rollup 派生列，数据来自新增的「交易流水」明细表（每行一笔买卖，经关联字段反查）。配合既有现价 source 与盈亏 formula，构成 **流水 → rollup(持仓/成本) → formula(盈亏) → formula(是否亏损) → rule(亏损标记)** 的完整多层派生链，是验证关联字段 + Rollup PRD（#7）的端到端 demo。

本 ADR 记录 seed 改造中的几个非显然决策——它们不引入新引擎能力，但决定了 demo 如何贴合 ADR 0004 的限制。

## 背景

#10 已交付 rollup 引擎与 rollup→formula 桥，但 seed 只用了最小 `COUNT()` 反查任务管理做烟雾测试。#11 要求换成 issue #10 正文里的两个 headline 例子：

- 持仓 = `SUM({数量},{方向}="买入") - SUM({数量},{方向}="卖出")`（带谓词的聚合相减）
- 成本 = `SUM({价格}*{数量},{方向}="买入") / SUM({数量},{方向}="买入")`（逐元素乘积 + 加权平均）

这两个表达式已在 `rollup-engine.test.ts` 的合成数据上验证过，#11 只需在 seed 里接上真实表 + 字段。六笔流水（两只 ETF 各三笔）刻意调成持仓 6900/7100、成本 ≈1.790/1.750，可精确对账。

## 决策

### 1. 持仓 / 成本 由死值升级为 rollup 派生，cell 不再存储

`portfolioFields` 的 `cost`/`qty` 从 `type: "number"` 改为 `type: "rollup"`，`through: { tableId: "tbl-trades", fieldId: "stock" }` 反查交易流水的「关联持仓」relation 字段。`portfolioRecords()` 不再写 cost/qty cell——派生值不入库（CONTEXT.md §设计准则），引擎在渲染期算出。这是「关联是指针不是副本」+「派生只读」准则在 seed 上的具象：改一笔流水的数量/方向，持仓/成本/盈亏/是否亏损全部在下次渲染自动联动。

### 2. 成本表达式把乘法塞进 rollup 内，不读明细表的 formula 列

交易流水表有一个 `金额` formula 列（`{价格}*{数量}`，仅展示用）。但成本的 rollup 表达式写的是 `SUM({价格}*{数量},{方向}="买入") / SUM({数量},{方向}="买入")`，而不是 `SUM({金额},{方向}="买入") / ...`。

理由是 ADR 0004 §后果的明确限制：**rollup 引擎读明细表的原始格，不读明细表已解析的 formula 值**。若写 `SUM({金额},...)`，引擎会在明细表的原始 cell 里找「金额」字段——而 formula 列的原始 cell 是空的（formula 值由 HyperFormula 在渲染期算，从不入库），聚合结果会是 `#ERR` 或空集。把 `{价格}*{数量}` 作为逐元素表达式放进 rollup，让引擎自己在每条明细记录上做乘法，是 ADR 0004 已支持且测过的路径，也避开了「rollup 需要先解析明细 formula」的跨层依赖。明细表的 `金额` 列因此纯属展示便利，不参与任何聚合。

### 3. 盈亏 / 收益率 formula 引用 rollup 列，走既有桥

`pnl` formula 改为 `({现价} - {成本}) * {持仓}`，`pnlPct` 改为 `({现价} - {成本}) / {成本}`。`{成本}`/`{持仓}` 是同表的 rollup 列——由 ADR 0004 §决策 3 的桥（`evaluateFormulas(table, rollupValues)` 把 rollup 值作标量喂入 HyperFormula）解析。无需新引擎能力，多层派生链 rollup→formula→formula 在 seed 上首次端到端落地。

### 4. 交易流水主字段设为日期（date），偏离 text 主字段惯例

issue #11 显式要求交易流水主字段为「日期」。前两张 seed 表（任务管理「标题」、股票持仓「名称」）的主字段都是 text；ADR 0002 只要求「每表恰好一个、首列、不可删」，不限定类型。日期作主字段对流水/日历场景天然合理（按日排序、分组）。此偏离记于此 ADR，避免后续读者误以为主字段必须是 text。

### 5. 移除 #10 的临时 COUNT() demo，任务管理回归纯任务表

`任务管理.linkedHolding`（relation）与 `股票持仓.linkedTaskCount`（rollup，`COUNT()` 反查任务管理）是 #10 的最小烟雾 demo。#11 引入交易流水后，rollup demo 完全由流水→持仓链承载，issue #11 亦明确「任务表不参与 rollup」。两字段一并移除，`TASK_HOLDING_LINK` 常量随之删除。任务管理回归验证主字段与基础类型的普通表。

## 后果

- 一次 schema 版本：持久化键 `v5 → v6`。schema 向后兼容，但旧 v5 blob 会遮蔽重构后的 seed（cost/qty 在旧 blob 里是 number 死值、缺交易流水表、任务表残留 linkedHolding），故丢弃旧 blob 由 seed 重建。
- 通信ETF国泰 开仓即亏（流水算出成本 1.75 > mock 现价 base 1.576），亏损提醒/标记规则在加载时即武装——验收点天然满足，无需改 mock source engine。
- 现价抖动只改 source cell，不改变交易流水表对象引用，故 `useDerivedRecords` 的 rollup memo 不重算持仓/成本（对齐 ADR 0004 §决策 4 的依赖追踪）；盈亏 formula 因读现价而联动，是预期行为。
