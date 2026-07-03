# 设计文档：公式 · 数据源 · 触发器（Formula / DataSource / Rule）

> 状态：**设计阶段，未写代码**。本文档供讨论与评审。
> 范围：`src/features/data/` 多维表格特性的能力扩展。
> 目标用例：股票持仓表——现价定时拉接口、盈亏由公式算、盈亏<0 触发通知。

---

## 0. 先回答：当前视图支持哪些

| 视图 | 文件 | 现状 |
|------|------|------|
| grid | `views/GridView.tsx` | 主力编辑面，列拖拽/缩放、行右键菜单 |
| kanban | `views/KanbanView.tsx` | 按 groupField 分列、跨列拖拽改值 |
| gallery | `views/GalleryView.tsx` | 卡片网格、只读 |
| calendar | `CalendarView.tsx` | 通用月历，吃 `ScheduleItem[]`，不直接吃 record |
| **chart** | — | **不存在，需新增** |

**结论：** 统计/聚合天然落在新增的 `chart` 视图里（见 §6）。它消费"算完公式后的派生 record"，把 `SUM/AVG/COUNT` 之类的聚合定义绑在视图配置上，渲染成图。这样"统计"和"图表"是同一件事的两面，不会出现"统计在表里、图表在别处"的割裂。

---

## 1. 三个概念：为什么必须三分

你举的例子里藏着**三种本质不同的东西**，强行统一成一个"trigger"会让模型很难用：

| 例子 | 本质问题 | 归属 |
|------|---------|------|
| 买入价、持仓 | 格子的值从哪来 = 人 | **Binding (manual)** |
| 现价 | 格子的值从哪来 = 外部接口 | **Binding (source)** |
| 盈亏 | 格子的值从哪来 = 其它格子算出来 | **Binding (formula)** |
| 看到"亏损"→发通知 | 看到某状态后做件"格子之外"的事 | **Rule**（含内联 condition） |

前三个都在回答"**这个格子该显示什么**"，第四个回答"**看到这个值后，要在世界上做什么**"。

> 核心原则：**Binding 管"格子的值"，Rule 管"格子之外的事"。DataSource 是两者共用的取数原语。**

### 为什么 condition 留在 Rule 里（内联），而不是抽成 Binding

`盈亏 < 0` 确实是个派生布尔，但**用户想要的是"亏损时通知"，不是"一列可见的亏损标记"**。把 condition 抽成独立字段（之前讨论过的方案 B）有几个被我低估的成本：

- **边沿状态要持久化**：signal-edge 得记住每个条件字段每行的上一次值，否则刷新后重复通知。Rule 内联 condition 触发时现算，**无状态**。
- **字段膨胀**：每个事件先建一个"是否xxx"字段，复杂表会堆十几个用户不想看的布尔列。
- **耦合**：删了 condition 字段，所有引用它的 rule 都坏了。内联 condition 自包含。

收益是 Rule 自包含——"何时触发 + 什么条件 + 做什么"在一处可读、可拷贝、可删除。

> 边界澄清：如果用户**真的想要**一列可见的派生布尔（比如拿去驱动行染色、kanban 分组），那是 `formula` 字段的事——`{盈亏} < 0` 作为 formula，outputType 设 checkbox。不需要专门的 condition binding kind。两个机制各管各的：formula 管"格子显示什么"，Rule condition 管"何时触发动作"。

为什么不全做成 Rule（最初的倾向）：

1. **公式需要真正的依赖引擎。** Hyperformula 的核心价值是依赖图 + 增量重算。把"盈亏"做成 rule（on 现价变→重算盈亏），要么放弃 HF 自己写反应式（大坑），要么 formula 仍是字段类型——模型已经分裂了，不如显式分裂。
2. **"打开表时这格显示什么"是统一问题。** 首拉前显示什么？失败后显示什么？多久算 stale？这些是 binding 的统一策略（spinner / 旧值+角标 / 失败态）。做成 rule 则每条各自处理，UX 必然参差（Airtable 的 Automation 一直被骂这点）。
3. **渲染同步性。** binding 是渲染管线一部分（HF 算完→cell 有值→一次 paint）；rule 是异步副作用，不该挡渲染。

反过来 Rule 不能省：通知这种 binding 表达不了——它不产生 cell，产生外部动作。所以三个都要。

---

## 2. 类型签名（数据模型）

### 2.1 DataSource —— 可复用、有类型、无状态的取数器

```ts
// source/types.ts
export type SourceType = "http" | "websocket" | "graphql" | "static";

/** 一个参数化的取数定义。`{ticker}` 之类的占位符由调用方填。 */
export interface DataSource {
  id: string;
  name: string;                 // "股价行情"
  type: SourceType;

  // ── http / graphql ──
  url: string;                  // "https://api.example.com/quote/{ticker}"
  method?: "GET" | "POST";      // 默认 GET
  headers?: Record<string, string>;
  body?: string;                // POST 模板，可含 {param}
  /** 从响应 JSON 里取值。点路径，如 "data.price" */
  selector: string;
  outputType: CellOutputType;   // 取出来的值怎么解释
  /** 响应体类型提示（用于校验/错误信息） */
  responseType?: "json" | "text";

  // ── websocket（P2）──
  // wsUrl, subscribeMsg, ...

  // ── 静态：手工维护的查找表（P2）──
  // lookup?: Record<string, CellValue>;
}

export type CellOutputType = "text" | "number" | "currency" | "percent" | "date";
```

**关键点**：DataSource 本身**无状态、无调度**。它只描述"给我参数，我返回什么"。"多久刷一次"是 binding 的事，不是 source 的事。这样同一个 source 可以被一个每分钟刷的字段和一个每 5 秒刷的 rule 共用，各自按需调度。

### 2.2 Binding —— 字段级，决定 cell 值怎么产生

```ts
// 扩展 FieldConfig，把"值怎么来"显式化
export interface FieldConfig {
  id: string;
  name: string;

  // ── 视觉/渲染类型（值"长什么样"）──
  outputType: CellOutputType;   // number / currency / percent / text / date ...
  options?: string[];           // select/tag 专用

  // ── 来源（值"怎么来"）── 三选一，kind = 字段的 type
  binding: FieldBinding;

  width: number;
}

export type FieldBinding =
  | { kind: "manual" }                              // 用户手敲
  | { kind: "formula"; expr: string }              // Hyperformula 表达式（任意输出类型，含布尔）
  | {
      kind: "source";
      sourceId: string;
      /** 参数映射：source 模板里的 {ticker} ← 哪个字段的当前行值，或字面量 */
      params: Record<string, ParamSource>;
      schedule: { everyMs: number };               // 60000 = 每分钟
    };

export type ParamSource =
  | { from: "field"; fieldId: string }             // 用同行某字段值填占位符
  | { from: "literal"; value: string };
```

**注意 `outputType` 和 `binding.kind` 正交**。盈亏是 `formula` + `outputType: "currency"`，现价是 `source` + `outputType: "currency"`，持仓是 `manual` + `outputType: "number"`。CellRenderer 按 `outputType` 决定千分位/涨跌色/货币符号，不关心值从哪来。

> **迁移影响**：现有 `FieldType` 枚举（text/number/select/...）拆成 `outputType` + `binding.kind`。`select`/`tag` 的 `options` 保留。这是一次内部重构，对外 UI 可以平滑过渡（建字段时仍问"什么类型"，内部映射成 outputType+manual）。

### 2.3 Rule —— 表级，事件→条件→副作用

```ts
// rules/types.ts
export interface Rule {
  id: string;
  name: string;                 // "亏损提醒"
  tableId: string;
  enabled: boolean;

  /** 何时触发 */
  trigger: RuleTrigger;

  /** 触发后是否执行（HF 表达式，对 $row 求值）。省略 = 恒真 */
  condition?: string;           // "$盈亏 < 0"

  /** 执行什么（可多条，顺序执行）*/
  actions: RuleAction[];
}

export type RuleTrigger =
  | { type: "schedule"; cron: string }             // 定时（也覆盖"每天收盘检查"）
  | { type: "field-change"; fieldId: string }       // 某字段值变化（condition 现算，无状态）
  | { type: "row-create" }
  | { type: "row-delete" }
  | { type: "manual" };                             // 手动按钮触发

export type RuleAction =
  | { type: "set-cell"; fieldId: string; value: string }   // value 是表达式
  | { type: "notify"; channel: "toast" | "webhook"; payload: string }
  | { type: "create-record"; tableId: string; cells: Record<string, string> }
  | { type: "delete-record" }
  | { type: "run-source"; sourceId: string; params: Record<string, ParamSource> };
```

**condition / action 的 value 都是 HF 表达式**，统一一套语义，不要 `new Function`（注入面）。`$盈亏` 这种前缀表示"对当前行求值"——复用 §3 的 DSL 预处理。

---

## 3. Hyperformula 怎么接（最硬的部分）

### 3.1 映射：table → sheet，field → column，record → row

```
一个 Table  ↔  一个 HF Sheet（sheet 名 = tableId）
一个 Field  ↔  一列（列字母，如 C）
一条 Record ↔  一行（行号，如 2）
```

维护两张**稳定映射**，结构变更（加字段/加记录/拖拽重排）时重建：
- `fieldId → columnLetter`（B, C, D...，A 列留给"行键"或留空）
- `recordId → rowNumber`（从 2 开始，第 1 行可留作表头或不占）

**绝不用名字或位置当 HF 的 key**——HF 只认行列，我们在外层做 fieldId/recordId ↔ 行列的双向翻译。

### 3.2 公式 DSL：用户写名字，不写 A1

用户写（中文/英文字段名都行）：
```
({现价} - {买入价}) * {持仓}
```
跨列聚合：
```
{持仓} / SUM({持仓})        // 当前行持仓占总持仓的比例
```

**预处理**（`formula/dsl.ts`）把 `{字段名}` 翻译成 A1：
- `{现价}` → 当前行 → `C2`
- `SUM({持仓})` → 整列聚合 → `SUM(D2:D{n})`，n = 当前 record 数

翻译完丢给 HF：`=(C2-B2)*D2`。HF 自己维护依赖图，现价格变了，盈亏格自动重算。

### 3.3 同步重算流程

每次 store mutation（含 source 写值、rule 写值）走一遍：

```
store 变
  → formula/engine.ts: 把所有非公式格的值写入 HF（batch setCellContents）
  → HF 自动重算（依赖图增量）
  → 读回所有公式格的值 → 塞进"派生 record"
  → 派生 record 喂给所有视图
  → 同时：rule 引擎在此点求值 condition（看到的是已算值）
```

派生层不进持久化。`useGridView` 之上加一层 `useDerivedRecords`（或合并），输出"公式已算完"的 record 给视图。

### 3.4 错误传播

HF 单格出错（`#DIV/0!`、`#VALUE!`、循环引用）→ CellRenderer 显示错误态（红色 `#ERR`，hover 看详情）。`#REF!` 在字段被删时出现——预处理时若引用了不存在的字段，直接拦在配置校验阶段。

---

## 4. Source 引擎（定时拉接口）

独立模块 `features/data/source/`，**不长在 store 里**——store 保持纯状态。

```
source/engine.ts        // 核心：收集 binding、排定时、批量、去重、限流
source/useSourceEngine.ts // 在 TableEditor 挂载时 start，卸载时 stop
```

要解决的问题：

| 问题 | 方案 |
|------|------|
| 100 只股票 × 5 个 source 字段同 ticker | 按 `(sourceId, params 序列化)` 去重，合并成一次请求 |
| 浏览器同域并发上限 | p-limit 风格的并发闸（默认 6） |
| 标签页隐藏时白白刷 | `document.visibilitychange` → 隐藏时降频到 1/5 或暂停 |
| 键值缺失（ticker 空） | 跳过该行 |
| 失败 | 保留旧值 + meta 写 error；可选指数退避重试 |
| 配额/鉴权 | headers 里带 token；超 429 时全局降频 |

挂载点：`TableEditor` 切到一张表时 start 该表的引擎，离开 stop——不可见的表不刷。

---

## 5. Rule 引擎 + 反馈环防护

```
rules/engine.ts      // 监听 store 变化 / 跑定时；eval condition；执行 actions
rules/validator.ts   // 保存时做静态检查（见下）
```

### 反馈环（最重要）

Rule A 写字段 X → 触发 Rule B（on X change）→ 写 Y → 触发 A → 死循环。

**一期策略（编译期 DAG 校验）：**
- `field-change` 触发的 rule，其 `set-cell` action 写入的字段，**不能**被另一条 `field-change` rule 当作触发条件——保存时拓扑排序检测环，有环就拒绝保存。
- `schedule` / `manual` / `row-create` 触发的 rule 不受此限（它们不会因 cell 变化而连锁），可以写任何字段。
- 加一道运行时保险：单次 cascade 步数上限（如 50），超出则中断并告警。

### condition / action 表达式求值

复用 HF：把 `$盈亏` 这种"对当前行求值"的表达式，翻译成当行的 A1 公式，丢进一个临时 HF cell 求值，拿回布尔/值。**一套表达式引擎，两种用途**（公式 binding + rule condition/action），语义统一。condition 在 field-change 触发时**现算**，无状态——不需要持久化"上一次信号值"。

---

## 6. 统计聚合 + 图表视图（回答你的核心问题）

### 6.1 新增 `chart` 视图类型

```ts
// ViewType 加 "chart"
export type ViewType = "grid" | "kanban" | "calendar" | "gallery" | "chart";

// ViewDef 加 chart 配置
export interface ViewDef {
  // ...既有
  chart?: ChartConfig;
}

export interface ChartConfig {
  chartType: "bar" | "line" | "area" | "pie" | "scatter" | "table-summary";
  /** X 轴：通常是分类字段（select/tag/date） */
  xField: string;
  /** Y 轴：一个或多个度量。度量 = 聚合函数 + 字段 */
  series: ChartSeries[];
  /** 分组（多系列）：按此字段的不同值拆成多条线/柱组 */
  groupBy?: string;
}

export interface ChartSeries {
  fieldId: string;
  agg: "SUM" | "AVG" | "MIN" | "MAX" | "COUNT" | "COUNT_DISTINCT";
  label?: string;
}
```

**例子**：持仓表想看"按行业分组的总盈亏"——`xField: 行业`, `series: [{盈亏, SUM}]`, `groupBy: 行业` → 柱状图。

### 6.2 聚合引擎：独立于 HF 的简单 reducer

**关键决策：图表聚合不 Hyperformula。** HF 负责用户在 cell 里写的公式（同记录/跨列引用）；图表聚合用**独立 reducer**（plain JS reduce）。原因：

- 图表聚合定义在视图配置里（结构化），不需要表达式解析。
- HF 的列函数（SUM(D:D)）是为单格公式设计的，喂给图表要反复构造范围，别扭。
- 两引擎**共享派生 record 的输出**（图表读"公式已算完"的 record），但互不耦合。

```ts
// metrics/aggregator.ts
export function aggregate(
  records: DataRecord[],       // 已算完公式的派生 record
  fieldId: string,
  agg: AggFn,
  groupBy?: string,
): Array<{ key: string; value: number }> { ... }
```

### 6.3 grid 页脚汇总（轻量附带）

grid 底部加一行可选 footer：每列显示 `SUM/AVG/COUNT`（列右键切换）。复用 `aggregator`。这是比图表更小的"统计"，先做这个能让用户立刻感受到聚合，不必等图表视图完工。

---

## 7. 持久化策略

| 数据 | 持久化？ | 位置 |
|------|---------|------|
| manual cell 值 | ✅ | `record.cells[fieldId]` |
| source cell 的"最后已知值" | ✅ | `record.cells[fieldId]`（重开应用不空白） |
| formula cell 的值 | ❌ | 不存，每次 render 算 |
| fetchMeta（loading/error/fetchedAt） | ❌ | 内存副表，刷新即重建 |
| DataSource / Binding / Rule 定义 | ✅ | store 里（随表持久化） |

fetchMeta 分片：
```ts
// store 里的非持久化分片（partialize 时排除）
type FetchMeta = Record<string /*recordId*/, Record<string /*fieldId*/, {
  status: "idle" | "loading" | "ok" | "error";
  fetchedAt?: number;
  error?: string;
}>>;
```

---

## 8. 模块边界

```
src/features/data/
  types.ts                      # 扩展：outputType / FieldBinding / chart
  formula/
    engine.ts                   # HF wrapper：loadTable / recompute / readBack
    dsl.ts                      # {field} → A1 预处理 + 校验
  source/
    types.ts                    # DataSource, FieldBinding(source)
    engine.ts                   # 定时/批量/去重/限流/可见性降频
    useSourceEngine.ts          # 生命周期 hook
  rules/
    types.ts                    # Rule / Trigger / Action
    engine.ts                   # 触发判定 + condition 求值 + action 执行
    validator.ts                # 环检测（保存时）
  metrics/
    aggregator.ts               # SUM/AVG/... reducer（图表 + grid footer 共用）
  views/
    ChartView.tsx               # 新视图
    CellRenderer.tsx            # 扩展：只读 formula/source + 角标
    GridView.tsx                # 加 footer 汇总
  editor/
    FieldConfigPopover.tsx      # 扩展：formula/source 配置 UI
    DataSourceManager.tsx       # 新：DataSource CRUD
    RuleManager.tsx             # 新：Rule CRUD
  store.ts                      # 扩展：bindings/sources/rules/fetchMeta
```

依赖方向（单向，无环）：
```
store → formula/engine → (HF)
store → source/engine → (network)
store → rules/engine → (HF for condition eval)
views → metrics/aggregator → (派生 records)
views → store (read only)
```

---

## 9. 数据流总览

```
┌─ 用户编辑 manual 格 ──────────────────────────────┐
│                                                   │
│  store.updateCell(manual)                         │
│       │                                           │
│       ▼                                           │
│  formula/engine: 写非公式格→HF→重算→读公式格      │
│       │                                           │
│       ▼                                           │
│  派生 records ──→ 所有视图 (grid/kanban/chart…)   │
│       │                                           │
│       ▼                                           │
│  rules/engine: 检测 field-change 触发             │
│       │  eval condition (HF, 现算无状态)          │
│       │  run actions:                             │
│       │    set-cell ─→ 回到 store.updateCell ─┐   │
│       │    notify/webhook ─→ 外部             │   │
│       └────────────────────────────────────────┼──┘
│                                               (DAG 保证不环)
└─────────────────────────────────────────────────┘

┌─ Source 引擎（独立时钟，异步）────────────────────┐
│  每 N ms 收集 source binding                     │
│  去重 + 限流 → 发请求                            │
│  成功 → store.updateCell(source 字段) ─→ 触发上面的重算链 │
│  失败 → 写 fetchMeta.error（旧值保留）           │
└──────────────────────────────────────────────────┘
```

---

## 10. 实施分期建议

| 阶段 | 内容 | 验证标志 |
|------|------|---------|
| **P1 内部重构** | `FieldType` → `outputType` + `binding.kind`；现有字段全映射成 `manual` | tsc 0 错、现有测试绿、UI 无变化 |
| **P2 公式** | HF 集成 + DSL 预处理 + 同记录引用 + CellRenderer 只读态 | 盈亏能算出来，改买入价/持仓自动更新 |
| **P3 跨列公式** | `SUM({field})` 等聚合函数预处理 | "占总持仓比"这类字段能用 |
| **P4 Source 引擎** | DataSource 定义 + source binding + 刷新引擎 + fetchMeta | 现价定时刷新，失败保留旧值+角标 |
| **P5 聚合 + grid footer** | aggregator + grid 页脚 SUM/AVG | 列底能看汇总 |
| **P6 图表视图** | ChartView（bar/line/pie）+ ChartConfig UI | 按 group 看总盈亏柱状图 |
| **P7 Rule 引擎** | 触发/条件/动作 + DAG 校验 + 运行时步数上限 | 盈亏<0 弹通知 |
| **P8 真实股票 demo** | seed 表 + 一个真实(或 mock)行情 DataSource | 端到端可演示 |

P1-P3 是纯前端、无网络、风险最低的闭环，建议**作为第一个可交付单元**。P4 之后引入网络和异步，复杂度跳一档。

---

## 11. 待决策的开放问题

这些会实质影响实现，列出供后续逐个拍板（不必现在全定）：

1. **HF 实例粒度**：一个 app 一个 HF 实例多 sheet，还是一表一实例？前者省内存、跨表引用容易；后者隔离干净。倾向前者。
2. **WebSocket source 的推送模型**：HF 是拉模型，WS 是推。需要把 WS 消息转成"按需写格"。P8 再定。
3. **Rule 的执行位置**：纯前端（关页面就停）还是要后端？纯前端的话定时 rule 在页面关闭时不跑——对"收盘检查"场景是硬伤。倾向一期纯前端 + 文档说明限制。
4. **公式/Source 的权限**：谁能建 DataSource？涉及 URL/header 可能含密钥。是否要"服务端代理"避免 CORS 和泄密？这关系到是否要后端。
5. **历史数据**：现价只存最后值，还是存时间序列？存序列则 chart 能画 K 线，但模型要加 timeseries 层。建议二期。
6. **chart 用什么库**：echarts / recharts / 自绘。影响 bundle 体积和样式一致性。
7. **HF 的中文/空格字段名**：DSL 里 `{现 价}` 带空格、`{a-b}` 带特殊字符的预处理健壮性，需要在 dsl.ts 里定好转义规则。

---

## 附录 A：盈亏场景的端到端走查

建一张"持仓"表：

| 字段 | binding | outputType | 说明 |
|------|---------|-----------|------|
| 代码 | manual | text | 用户填，如 "AAPL" |
| 买入价 | manual | currency | 用户填 |
| 持仓 | manual | number | 用户填 |
| 现价 | source: stockQuote, params={ticker:←代码}, every 60s | currency | 引擎每分钟拉 |
| 盈亏 | formula: `({现价}-{买入价})*{持仓}` | currency | HF 算 |

操作：
1. 用户填代码/买入价/持仓 → store → HF 重算（现价暂为空，盈亏=0 或 #VALUE）
2. Source 引擎每分钟用"代码"列的值调 `stockQuote` → 写回现价格 → HF 重算 → 盈亏自动更新
3. 加一条 Rule：`trigger: field-change(盈亏)`, `condition: $盈亏 < 0`, `action: notify toast` → 转亏即弹窗（condition 现算无状态，刷新页面不会重复通知）
4. 加一个 chart 视图：`xField: 代码`, `series: [{盈亏, SUM}]` → 柱状图看各持仓盈亏

整个链路：DataSource（取数）→ Binding（现价/source + 盈亏/formula）→ Rule（亏损通知，condition 内联）→ Chart（可视化聚合），三个概念各司其职，无重叠。
