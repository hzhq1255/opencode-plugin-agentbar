# omo-codexbar

OpenCode V2 模型跑分侧边栏。点击侧边栏或执行 `/codexbar` 查看 [CodexRadar](https://codexradar.com/) 排行榜。

## 操作

- ↑↓ 选择，空格或点击行固定/取消固定模型档位。Enter 查看同一模型各档表现，Esc 返回。
- Tab 切换全部、已固定、最新发现和优选。在已固定页用 Shift+↑↓ 调整侧边栏顺序。
- `/` 搜索，←→ 切换排序字段，S 反向，B 切换四题和五题榜。
- N 循环设置侧边栏的最新模型数量（0–5，默认 2）。固定和展示偏好由 OpenCode 插件存储保存。

侧边栏显示四题榜。绿色为上游综合成本与成绩的帕累托前沿。智商为四题加权分（满分 150），分钟和美元是成功作答的每题端到端耗时和 API 等价费用，不含评审与失败尝试。五题榜单独显示官方总分、总耗时和总费用。两榜权重不同，请在同一榜内比较。

按首次发现顺序展示新模型，同批沿用上游顺序。优先展示 medium，缺失时取该模型首档，跳过已固定的模型。榜单范围取决于上游覆盖，不代表模型发布日期。刷新失败时保留本次运行中最近的有效榜单。

## 配置

`~/.config/opencode/codexbar.json`（可由 `OPENCODE_CONFIG_DIR` 指定配置目录）

```json
{
  "refreshInterval": 300
}
```

`refreshInterval` 为刷新间隔（秒），默认 300。旧 `models` 和 `efforts` 不再过滤榜单，也不会自动转成固定项。

## 构建

```sh
pnpm install
pnpm run build
```
