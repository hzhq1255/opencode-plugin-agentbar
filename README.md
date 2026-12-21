# omo-codexbar

OpenCode V2 TUI sidebar: 实时监控 codexradar.com 模型 benchmark 数据。

按 model × effort 展示 CodexRadar 当前 RadarBench 分数和已知运行均价，帮助决策 slim 模型配置。

IQ 直接使用 `/api/v1/radar-bench-score` 返回的 0–150 `score`；`$` 使用
`statistics.metrics.api_equivalent_usd` 的已知样本均价，`time` 使用
`statistics.metrics.elapsed_ms` 的已知样本平均运行耗时。结果优先按 IQ 排序，1.5 IQ 以内视为
能力接近并优先显示成本更低的组合。

标题下方分别显示所有当前组合中最新的 `latest_graded_at`（最新判分时间）和本地刷新时间。

## 配置

`~/.config/opencode2/codexbar.json`

```json
{
  "models": ["gpt-6-astra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-luna"],
  "efforts": ["high", "xhigh", "max"],
  "refreshInterval": 300
}
```

- `models`: 监控的模型 ID 列表
- `efforts`: 监控的 effort 等级
- `refreshInterval`: 刷新间隔（秒），默认 300

默认模型与 CodexRadar `/api/v2/agent/options` 当前公开的 Codex 可测模型一致；已退役或当前 RadarBench 不支持的模型不列入。

## 构建

```sh
pnpm install
pnpm run build
```
