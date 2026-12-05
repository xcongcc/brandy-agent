# Agent Note: 会话列表标题取自整个文件中最新的 session_info 记录

Status: implemented

## Problem

#51 报告重命名后左侧会话列表仍显示旧标题。排查确认两个独立缺陷：

- 摘要扫描只读取会话文件的前 4 MiB。pi 把每次重命名作为 `session_info` 记录追加到文件末尾，所以超过 4 MiB 的会话在前缀之后的重命名，不会出现在会话列表、`ReadSummary` 和命令面板搜索中。转录读取和 pi 自己的 `getSessionName` 都能读到新名称，只有摘要行不一致。
- 会话还在启动（没有 pi 进程）时，`chat.ts` 的 `rename` 静默返回，`handleRename` 仍提示「会话已重命名」并刷新列表，实际什么都没改。

## Decision

- 标题规则与 pi 的 `getSessionName` 一致：取整个文件中最后一条 `session_info` 记录，名称为空表示清除标题，回落到第一条用户消息。
- 前缀扫描不变，仍负责会话头、第一条用户消息和伙伴标记。前缀超过文件末尾时，从前缀最后一个完整行的末尾（一定是行首）到 stat 得到的文件大小之间做反向扫描：每次读 64 KiB 块，块内先查 `_info"`，再查完整的 `"session_info"`，只在命中处按换行切出所在行并 `json.Unmarshal` 确认类型。跨越 4 MiB 边界的记录从行首开始，按完整行处理；没有结尾换行的最后一行是 pi 正在写入的记录，跳过；超过 `maxTitleLineBytes`（1 MiB）的行是消息或工具输出，跳过。
- 前缀扫描与尾部扫描采用同一记录边界：仅处理以换行符结束的完整记录。即使未换行的最后一行恰好是合法 JSON，也不提前采用新标题；否则短会话的摘要会比尾部扫描提前显示重命名（#227）。`TestSummaryTitleRefreshesAfterPrefixAppend` 验证换行前后 `List` 和 `ReadSummary` 的标题一致。
- `List` 先对所有文件做只读前缀的扫描（按 mtime 排序不需要标题），排序并截断到 `limit` 后，只为保留的行做尾部扫描。缓存条目记录尾部是否已扫描，同一文件 mtime 和 size 不变时不再重扫。`ReadSummary` 直接取完整标题。
- ADR-013 增加「会话列表标题扫描，64 MB 且尾部无重命名的文件（热缓存）< 50 ms」，按 ADR-013 在交付机器上测量。CI 中的确定性测试 `TestTailScanParsesOnlyBlocksWithToken` 断言没有该记录的 64 MiB 尾部读取量不超过尾部大小加一个块、解析行数为零；计时不进自动测试（`testing.md`「预算不是自动测试」）。
- `rename` 改为返回 `Promise<boolean>`：没有 pi 进程或名称为空时返回 false，`handleRename` 提示「没有可重命名的活动会话」，不提示成功也不刷新列表。

## Alternatives considered

**整文件正向读取。** 每次缓存失效都要从头读完整个文件，并逐行切分，代价高于从末尾反向找最后一条记录。

**给尾部扫描加上限。** 超出上限的重命名会被静默丢弃，正是本缺陷的形态。

**为缓存条目保存增量偏移。** 只能减少追加后的重扫，首次扫描仍要读完整个尾部；在出现实测需要之前不引入。

**预算定为 20 ms。** 在 Linux 开发主机（2 vCPU）上，64 MB 文件只读前缀的扫描（#51 之前的行为）已需 12–16 ms，热缓存下 pread 60 MB 另需 10–14 ms，单文件扫描无法低于 20 ms（实测 24.6–27.3 ms，见 `testing.zh.md`）；这一数值没有用户可感知的依据，因此预算定为 50 ms，并把尾部扫描限制在 `limit` 之内的行。只用完整 token 预过滤时同一文件需 59–71 ms，所以块过滤先查 `_info"`：在 JSON 字符串内容里，引号前总有反斜杠，`_info"` 只会出现在结构性的字符串结尾。

## Consequences

- 伙伴标记仍只读前缀。4 MiB 之后写入的标记被列表忽略；把它并入反向扫描会改变 `sessions_test.go` 中「long with early marker」用例的预期，并让扫描不能在第一条 `session_info` 处提前停止，另开 issue 处理。
- 尾部扫描的代价在每个进程中、每个文件每次变化时支付一次，且只针对列表实际返回的行。搜索调用 `List(cwd, 150)`，因此最多扫描 150 个尾部。
- 名称为空的 `session_info_changed` 事件曾被前端忽略，与关闭后的列表不一致；#57/#58 已统一，见[打开和关闭的会话使用同一条标题规则](./2026-12-02-one-session-title-rule.md)。
