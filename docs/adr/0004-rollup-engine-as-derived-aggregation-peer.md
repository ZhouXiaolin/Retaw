# Rollup 引擎：跨表聚合作为派生计算的对等模块

Rollup 字段（`rollup`）是主表上的只读派生列：顺着关联字段的反向反查（CONTEXT.md §关联反查）取出一批明细记录，在其上做关系代数运算（selection 过滤 + projection 取字段 + aggregation 聚合），结果作为主表的一个派生属性。语义等同 SQL 视图。

本 ADR 记录引擎如何分层、表达式 DSL 的形态、以及 rollup 与 formula 的多层派生链如何拼接——这些是 issue #10 的核心决策，且 ADR 0001 已预告「新增专责 Rollup 引擎做跨表聚合」，此处落定细节。

## 背景

#9 已落地关联字段存裸 recordId 指针（ADR 0003）。rollup 的 `through` 绑定引用一个关联字段——它**在明细表一侧**，外键指向主表。引擎据此做反向反查：「主表某条记录，被明细表里哪些记录的关联字段指向」。

CONTEXT.md §聚合给出语义示例：持仓 = `SUM(流水.数量 WHERE 方向=买入) − SUM(流水.数量 WHERE 方向=卖出)`。需将其拆为三段（selection / projection / aggregation），并选定求值器形态。

## 决策

### 1. 引擎是 formula engine 的对等纯函数模块，不并入 HyperFormula

新增 `src/features/data/rollup/engine.ts`，导出 `evaluateRollups(tables, masterTableId)`，返回 `Record<recordId, Record<fieldId, CellValue>>`——与 `evaluateFormulas` 同构，可独立测试。理由对齐 ADR 0001「分层共存」：HyperFormula 擅长单元格级算术，关系代数集合运算交给自研 DSL，各做擅长的事，互不替换。

### 2. 表达式是关系代数的友好 DSL，不是 SQL 子集

`SUM/AVG/MIN/MAX/COUNT` 聚合 + `{字段名}` 集合引用 + 逐元素算术（`{价格}*{数量}`）+ 谓词过滤（`{方向}="买入"`）。例：

```
SUM({数量}, {方向}="买入") - SUM({数量}, {方向}="卖出")      ← 带谓词的聚合相减
SUM({价格}*{数量}, {方向}="买入") / SUM({数量}, {方向}="买入") ← 逐元素乘积 + 加权平均
COUNT()                                                       ← 记录计数
```

聚合外的 `{字段}` 无意义（没有单一记录可读），故字段引用只允许出现在聚合内——保持集合语义的诚实。`COUNT()` 允许空元素（计数本身就是目的）；空元素配其它聚合返回 `#ERR`。

### 3. 多层派生链：rollup 先算，作为标量喂给 formula

`useDerivedRecords` 现在跑两层，**顺序固定**：
1. **rollup**——跨表反向反查 + 聚合，先算。
2. **formula**——同表 HyperFormula，以 rollup 值为标量输入（`evaluateFormulas(table, rollupValues)`）。

`evaluateFormulas` 新增可选 `derivedInputs` 参数：写 HF sheet 时，rollup 列读 `derivedInputs` 而非空原始格，于是 formula 可引用同表的 rollup 列。构成 rollup → formula → formula 的多层派生链（CONTEXT.md §反应式计算模型）。两层结果合并进同一 derived map。

### 4. 依赖追踪靠 React 引用相等

`useDerivedRecords` 的 memo 依赖主表对象 + 整个 tables map 引用。明细表对象引用变化才触发 rollup 重算；不相关的表（如现价 source tick）变化不改变 rollup 输入对象的引用，故不触发 rollup 重算。对齐 CONTEXT.md §设计准则「零轮询」与 §反应式计算模型。

### 5. 错误一律 `#ERR`，永不崩渲染

明细表缺失、`through` 指向不存在的关联字段、未知字段引用、非数值字段参与算术——全部返回 `#ERR` token（沿用 formula 引擎的 `#TYPE` 约定），由 CellRenderer 染红显示。空集 `SUM`=0、`COUNT`=0（非错误）。

## 后果

- 一次 schema 版本：持久化键 `v4 → v5`。schema 向后兼容（`FieldConfig.rollup` 可选），但旧 v4 blob 会遮蔽 seed 新增的演示 rollup 字段（股票持仓「关联任务数」，反向反查任务管理），故丢弃旧 blob 由 seed 重建。
- rollup 引擎读**明细表的原始格**，不读明细表已解析的 formula 值（即 rollup 不能聚合「明细表上的 formula 列」）。当前 seed 的明细字段是裸字段（数量/方向），无需跨层；若未来需要，可在 rollup 引擎内对明细表先跑 formula 解析。记录此限制，不在 #10 实现。
- rollup 与 formula 是单向链：rollup 值可被同表 formula 引用，但 rollup 表达式内 `{字段}` 引用的是**明细表**的字段，不是主表同级格——故不存在 rollup↔formula 循环。
- DSL 不暴露 SQL 关键字，对齐 ADR 0001「模仿关系代数 σ/π/聚合，不背 SQL 语法」；谓词目前支持 `= != > < >= <=`，`AND/OR` 组合谓词留给后续。
