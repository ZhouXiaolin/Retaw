# 关联字段存裸 recordId 指针

关联字段（`relation`）的单元格值是**被引记录的裸 recordId 字符串**（多对一外键），不是数据副本。渲染时通过字段配置的 `foreignTableId` 定位目标表，按 recordId 反查记录，显示其**主字段值**（ADR 0002）。目标记录/表不存在时优雅占位（`—`），不崩溃。

## 背景

关联字段是 Rollup 跨表聚合（issue #10）的前置依赖：rollup 的 `through` 绑定引用关联字段，没有 relation 就没有 rollup 输入。需先定下关联单元格的存储表示。

可选方案：

1. **裸 recordId 指针**——单元格只存被引记录的主键值（string）。反查与显示全在渲染层。`CellValue` 联合类型已含 `string`，类型层零改动。
2. **数据副本**——单元格存 `{ id, displayValue }` 之类的快照。显示快，但主记录改名后关联方需同步写入，违反"派生值不入库"。

## 决策

采用方案 1（裸 recordId 指针）。理由对齐 CONTEXT.md §设计准则「关联是指针不是副本」与「派生值不入库」：

- 类型层：`FieldType` 增 `relation`；`FieldConfig` 增可选 `relation?: { foreignTableId: string }`（关联到哪张表，创建时选定、固定）。`CellValue` 不改。
- 存储层：关联单元格存 recordId 字符串，`updateCell` 已能把字符串写进单元格，**无特殊处理**。`addField` 携带 `relation` 配置。
- 渲染层：`CellRenderer` 新增 relation 分支，调用纯函数 `resolveRelationDisplay(tables, foreignTableId, recordId)` 反查目标表主字段值；悬空引用（目标记录/表不存在）返回 `null` → 显示 `—`。
- 编辑层：点击关联单元格弹出 `RecordPicker`（目标表记录列表 + 搜索），选一条写入 recordId，不手输 id。
- 配置层：`FieldConfigPopover` / `NewFieldForm` 选目标表（`foreignTableId`），排除自关联。

## 后果

- 一次 schema 版本：持久化键 `v3 → v4`。schema 向后兼容（`FieldConfig.relation` 可选），但旧 v3 blob 会遮蔽 seed 新增的演示关联字段（任务表「关联持仓」→ 股票持仓），故丢弃旧 blob 由 seed 重建。
- 关联反查（CONTEXT.md §关联反查）天然支持：rollup 引擎顺着 recordId 指针找出"谁的外键指向我"，无需在主表存储反向字段。
- 主记录被删后变悬空引用：渲染占位，不级联删除关联方（不做关系完整性约束，对齐 §设计准则「不实现关系完整性约束」）。`RecordPicker` 提供"清除"恢复入口。
