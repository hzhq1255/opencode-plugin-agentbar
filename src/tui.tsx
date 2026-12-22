/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode-ai/plugin/tui";
import { MouseButton } from "@opentui/core";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  columns,
  compact,
  compare,
  catalog,
  recordDiscovery,
  representatives,
  vendor,
  matchesModel,
  numeric,
  parseBoard,
  parseArchive,
  parsePerformance,
  parseUsage,
  type UsageWindow,
  performanceUrl,
  sidebar,
  type Board,
  type Row,
  type Settings,
} from "./benchmark.js";

function refreshInterval() {
  const dir = process.env.OPENCODE_CONFIG_DIR || join(homedir(), ".config", "opencode");
  for (const file of ["agentbar.json", "codexbar.json"]) {
    try {
      const { refreshInterval } = JSON.parse(readFileSync(join(dir, file), "utf8"));
      if (Number.isFinite(refreshInterval) && refreshInterval > 0) return refreshInterval * 1000;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
    }
    console.warn(`AgentBar: ${file} 无法读取刷新间隔，使用 300 秒`);
    break;
  }
  return 300000;
}

function setup(ctx: Plugin.Context) {
  const [settings, update] = ctx.storage.store<Settings>("sidebar", {
    initial: { pins: [], discovered: [], latest: 2 },
  });
  const [board, setBoard] = createSignal<Board>({ round: "", four: [], five: [] });
  const [failed, setFailed] = createSignal(false);
  const [archive, setArchive] = createSignal({ date: "", rows: [] as Row[] });
  const [archiveFailed, setArchiveFailed] = createSignal(false);
  const archivedPins = createMemo(() => sidebar(archive().rows, settings).pinned);
  const { dialog } = ctx.ui;
  const text = () => ctx.theme.text;
  const action = () => text().action.primary.base;
  const save = (change: (draft: Settings) => void) =>
    update(change).catch(() => {
      ctx.ui.toast.show({ message: "AgentBar 设置保存失败", variant: "error" });
    });
  const [performance, setPerformance] = createSignal({ date: "", rows: [] as Row[] });
  const [performanceFailed, setPerformanceFailed] = createSignal(false);
  const requests = new Map<string, AbortController>();
  async function loadSource(
    url: string,
    consume: (response: Response) => Promise<void>,
    failure: (value: boolean) => void,
  ) {
    if (requests.has(url)) return;
    const controller = new AbortController();
    requests.set(url, controller);
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const result = await fetch(url, { signal: controller.signal });
      if (!result.ok) throw new Error(String(result.status));
      await consume(result);
      failure(false);
    } catch {
      failure(true);
    } finally {
      clearTimeout(timer);
      requests.delete(url);
    }
  }
  type UsageState = { data?: ReturnType<typeof parseUsage>; failed: boolean };
  const [usageCache, setUsageCache] = createSignal<Partial<Record<UsageWindow, UsageState>>>({});
  const directory = createMemo(() =>
    catalog(board(), performance().rows, usageCache()["7d"]?.data?.rows ?? []),
  );
  const overview = createMemo(() => sidebar(directory(), settings));
  const tools = createMemo(() => [
    "",
    ...new Set(
      directory()
        .flatMap((r) => (r.harness ? [r.harness] : []))
        .sort(),
    ),
  ]);
  function loadUsage(period: UsageWindow, refresh = false) {
    const cached = usageCache()[period];
    if (!refresh && cached && !cached.failed) return;
    const store = (state: UsageState) => setUsageCache((prev) => ({ ...prev, [period]: state }));
    store({ data: cached?.data, failed: false });
    return loadSource(
      `https://speed-api.codexradar.com/api/agent-speed/public/effort-usage?source=all&window=${period}`,
      async (response) => {
        store({ data: parseUsage(await response.json(), period), failed: false });
      },
      (failed) => {
        if (failed) store({ data: cached?.data, failed: true });
      },
    );
  }
  async function load() {
    if (usageCache()["24h"]) void loadUsage("24h", true);
    const distribution = loadUsage("7d", true);
    const scores = loadSource(
      performanceUrl,
      async (response) => {
        setPerformance(parsePerformance(await response.json()));
      },
      setPerformanceFailed,
    );
    void loadSource(
      "https://codexradar.com/data/intelligence-efficiency.json",
      async (response) => {
        setArchive(parseArchive(await response.json()));
      },
      setArchiveFailed,
    );
    const tasks = loadSource(
      "https://codexradar.com/",
      async (response) => {
        const next = parseBoard(await response.text());
        setBoard(next);
      },
      setFailed,
    );
    await Promise.all([tasks, scores, distribution]);
    const snapshot = directory();
    if (snapshot.some((r) => !settings.discovered.includes(r.model)))
      await save((draft) => recordDiscovery(snapshot, draft, Date.now()));
  }
  const status = () => (failed() ? "刷新失败" : "加载中…");
  const date = () => board().round.replace(/^.*(\d{4})(\d{2})(\d{2})$/, "$2/$3");
  const tabs = ["全部", "固定", "最新", "性价比优选"];

  type Source = "overview" | "four" | "five" | "archive" | "performance" | "usage";
  function open() {
    dialog.show(() => <Ranking />);
    dialog.set({ size: "xlarge", centered: true });
  }
  function Ranking() {
    const [tab, setTab] = createSignal(0);
    const [source, setSource] = createSignal<Source>("overview");
    const home = () => source() === "overview";
    const [brand, setBrand] = createSignal("");
    const [effort, setEffort] = createSignal("");
    const brands = createMemo(() => [
      "",
      ...new Set(
        directory()
          .map((r) => vendor(r.model))
          .sort(),
      ),
    ]);
    const levels = createMemo(() => [
      "",
      ...new Set(
        directory()
          .flatMap((r) => (r.effort ? [r.effort] : []))
          .sort(),
      ),
    ]);
    const nextChoice = (list: string[], value: string) => list[(list.indexOf(value) + 1) % list.length];
    const [query, setQuery] = createSignal("");
    const [commandQuery, setCommandQuery] = createSignal("");
    const [editing, setEditing] = createSignal(false);
    const [help, setHelp] = createSignal(false);
    const [preferences, setPreferences] = createSignal(false);
    const [scroll, setScroll] = createSignal(0);
    const filter = () => (help() ? commandQuery() : query());
    const matches = (value: string) =>
      filter()
        .toLowerCase()
        .trim()
        .split(/\s+/)
        .every((part) => value.toLowerCase().includes(part));
    const historical = () => source() === "archive";
    const perf = () => source() === "performance";
    const usage = () => source() === "usage";
    const [period, setPeriod] = createSignal<UsageWindow>("7d");
    const usageState = () => usageCache()[period()];
    const usageAll = () => usageState()?.data?.rows ?? [];
    function chooseWindow(next: UsageWindow) {
      setPeriod(next);
      setIndex(0);
      loadUsage(next);
    }
    const all = () =>
      home()
        ? directory()
        : perf()
          ? performance().rows
          : historical()
            ? archive().rows
            : source() === "five"
              ? board().five
              : board().four;
    const [harness, setHarness] = createSignal("");
    const harnesses = createMemo(() =>
      home()
        ? tools()
        : ["", ...new Set((usage() ? usageAll() : all()).flatMap((r) => (r.harness ? [r.harness] : [])))],
    );
    const fields = () =>
      home()
        ? [4, 6, 5, 0, 8, 1, 2, 7]
        : perf()
          ? [4, 6, 0, 7]
          : historical()
            ? [4, 6, 5, 0, 1, 2]
            : source() === "four"
              ? [4, 5, 0, 1, 2, 3]
              : [4, 5, 0, 1, 2];
    const sections = createMemo(() => (home() ? overview() : sidebar(all(), settings)));
    const sources = () =>
      (["overview", "four", "five", "performance", "usage", "archive"] as Source[]).filter(
        (s) => s !== "five" || board().five.length,
      );
    const groups = () => (home() ? [0, 2, 1, 3] : source() === "four" ? [0, 1, 3] : [0, 1]);
    const error = () =>
      home()
        ? failed() || performanceFailed() || usageCache()["7d"]?.failed
        : usage()
          ? usageState()?.failed
          : perf()
            ? performanceFailed()
            : historical()
              ? archiveFailed()
              : failed();
    const [column, setColumn] = createSignal(-1);
    const [reverse, setReverse] = createSignal(false);
    const [index, setIndex] = createSignal(0);
    const [detail, setDetail] = createSignal("");
    let previous = 0;
    const rows = createMemo(() => {
      if (usage()) return [];
      if (detail()) return all().filter((r) => r.model === detail());
      const match = (r: Row) =>
        (!harness() || harness() === r.harness) &&
        (!brand() || vendor(r.model) === brand()) &&
        (!effort() || r.effort === effort()) &&
        matchesModel(r, query());
      if (tab() === 1) return sections().pinned.filter(match);
      if (home()) {
        const matches = all().filter((r) => match(r) && (tab() !== 3 || r.preferred));
        if (tab() === 2) {
          const ids = new Set(overview().latest.map((r) => r.model));
          return representatives(
            matches.filter((r) => ids.has(r.model)),
            settings,
          );
        }
        if (column() === -1) {
          const list = representatives(matches, settings);
          return reverse() ? list.reverse() : list;
        }
        const sorted = matches.sort((a, b) => compare(a, b, column(), reverse()));
        const seen = new Set<string>();
        return sorted.filter((r) => !seen.has(r.model) && seen.add(r.model));
      }
      const filtered = all().filter(match);
      return filtered
        .filter((r) => tab() !== 3 || r.preferred)
        .sort((a, b) => compare(a, b, column(), reverse()));
    });
    const usageRows = createMemo(() =>
      usage()
        ? usageAll().filter((r) => (!harness() || harness() === r.harness) && matchesModel(r, query()))
        : [],
    );
    const count = () => (usage() ? usageRows().length : rows().length);
    const selected = () => Math.max(0, Math.min(index(), count() - 1));
    const current = () => rows()[selected()];
    const page = Math.max(1, Math.min(14, ctx.renderer.height - 16));
    const offset = () => Math.floor(selected() / page) * page;
    function turnPage(direction: -1 | 1) {
      const target = offset() + direction * page;
      if (target >= 0 && target < count()) setIndex(target);
    }
    function move(step: number) {
      setIndex(Math.max(0, Math.min(count() - 1, selected() + step)));
    }
    function pin(row = current()) {
      if (!row) return;
      void save((draft) => {
        const i = draft.pins.indexOf(row.key);
        if (i < 0) draft.pins.push(row.key);
        else draft.pins.splice(i, 1);
      });
    }
    function reorder(step: number) {
      if (tab() !== 1 || detail()) return;
      const other = rows()[selected() + step];
      if (!other) return;
      const key = current().key;
      void save((draft) => {
        const a = draft.pins.indexOf(key),
          b = draft.pins.indexOf(other.key);
        if (a >= 0 && b >= 0) [draft.pins[a], draft.pins[b]] = [draft.pins[b], draft.pins[a]];
      });
      move(step);
    }
    function back() {
      if (detail()) {
        setDetail("");
        setIndex(previous);
      } else dialog.clear();
    }
    function inspect(row = current()) {
      if (!row) return;
      if (detail()) return back();
      previous = selected();
      setDetail(row.model);
      setIndex(rows().indexOf(row));
    }
    function selectSource(next: Source) {
      setBrand("");
      setEffort("");
      if (next === "usage") loadUsage(period());
      setHarness("");
      setEditing(false);
      setQuery("");
      setSource(next);
      setDetail("");
      setTab(0);
      setColumn(next === "overview" ? -1 : 0);
      setIndex(0);
      setReverse(false);
    }
    function sortBy(next: number) {
      if (detail()) return;
      setReverse(tab() === 0 && column() === next ? !reverse() : false);
      setTab(0);
      setColumn(next);
      setIndex(0);
    }
    function sort(step: number) {
      if (detail()) return;
      setTab(0);
      setIndex(0);
      setReverse(false);
      const order = home() ? [-1, ...fields()] : [...fields()].sort((a, b) => a - b);
      setColumn(order[(order.indexOf(column()) + step + order.length) % order.length]);
    }
    function switchTab() {
      if (usage()) return chooseWindow(period() === "7d" ? "24h" : "7d");
      if (home()) {
        setColumn(-1);
        setReverse(false);
      }
      setDetail("");
      const order = groups();
      setTab(order[(order.indexOf(tab()) + 1) % order.length]);
      setIndex(0);
    }
    function changeFilter(value: string) {
      if (help()) {
        setCommandQuery(value);
        setScroll(0);
      } else {
        setQuery(value);
        setIndex(0);
      }
    }
    let original = "",
      originalIndex = 0;
    function search() {
      if (editing()) return;
      if (!help() && detail()) back();
      original = filter();
      originalIndex = help() ? scroll() : index();
      setEditing(true);
    }
    function cancelSearch() {
      changeFilter(original);
      if (help()) setScroll(originalIndex);
      else setIndex(originalIndex);
      setEditing(false);
    }
    const toggleHelp = () => {
      setEditing(false);
      setCommandQuery("");
      setScroll(0);
      setHelp(!help());
    };
    const actions: Record<string, () => void> = {
      "?": toggleHelp,
      up: () => move(-1),
      down: () => move(1),
      pageup: () => turnPage(-1),
      pagedown: () => turnPage(1),
      left: () => (usage() ? chooseWindow("7d") : sort(-1)),
      right: () => (usage() ? chooseWindow("24h") : sort(1)),
      "shift+up": () => reorder(-1),
      "shift+down": () => reorder(1),
      space: () => pin(),
      return: () => inspect(),
      escape: () => (preferences() ? setPreferences(false) : back()),
      tab: switchTab,
      v: () => {
        if (home() && !detail()) {
          setBrand(nextChoice(brands(), brand()));
          setIndex(0);
        }
      },
      e: () => {
        if (home() && !detail()) {
          setEffort(nextChoice(levels(), effort()));
          setIndex(0);
        }
      },
      p: () => {
        if (preferences())
          void save((draft) => {
            draft.preferredHarness = nextChoice(tools(), draft.preferredHarness ?? "");
          });
      },
      h: () => {
        if (!detail()) {
          setHarness(harnesses()[(harnesses().indexOf(harness()) + 1) % harnesses().length]);
          setIndex(0);
        }
      },
      s: () => {
        setReverse(!reverse());
        setIndex(0);
      },
      "/": search,
      n: () => {
        setPreferences(!preferences());
      },
      b: () => selectSource(sources()[(sources().indexOf(source()) + 1) % sources().length]),
    };
    const helpHeight = Math.max(3, ctx.renderer.height - 10);
    function slide(step: number) {
      setScroll((v) => Math.max(0, Math.min(v + step, helpRows().length - helpHeight)));
    }
    const helpActions: Record<string, () => void> = {
      "?": toggleHelp,
      escape: toggleHelp,
      return: toggleHelp,
      "/": search,
      up: () => slide(-1),
      down: () => slide(1),
      j: () => slide(1),
      k: () => slide(-1),
      pageup: () => slide(-helpHeight),
      pagedown: () => slide(helpHeight),
    };
    ctx.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      commands: Object.entries(
        editing()
          ? {
              escape: cancelSearch,
              return: () => {
                setEditing(false);
              },
            }
          : help()
            ? helpActions
            : actions,
      ).map(([bind, run]) => ({
        bind,
        run: () => {
          run();
        },
      })),
    }));
    const order = () => ([0, 3, 7, 8].includes(column()) !== reverse() ? "↓" : "↑");
    const title = () => (detail() ? current()?.name : "");
    const discoveryDate = () => {
      const seen = settings.firstSeen?.[current()?.model];
      return seen ? ` · 首次发现 ${new Date(seen).toLocaleDateString("zh-CN")}` : "";
    };
    const labels = {
      overview: "模型总览",
      four: "四题 · 每题均值",
      five: "五题 · 合计",
      performance: "运行性能",
      usage: "推理强度",
      archive: "历史评测",
    };
    const basis = () =>
      home()
        ? detail()
          ? "全部组合"
          : tab() === 2
            ? "首次发现"
            : "模型总览"
        : usage()
          ? `AgentSpeed · ${usageState()?.data?.date ?? "推理强度"}`
          : perf()
            ? `AgentSpeed · 近7天 · ${performance().date}`
            : historical()
              ? `${archive().date} · 历史均值`
              : `${source() === "five" ? "五题总分" : date()} · Harness 未披露`;
    function Option(p: { label: string; active: boolean; run: () => void }) {
      return (
        <box
          onMouseUp={(e) => {
            if (e.button === MouseButton.LEFT) p.run();
          }}
        >
          <text fg={p.active ? text().feedback.info.base : text().base}>
            <Show when={p.active} fallback={p.label}>
              <b>{`● ${p.label}`}</b>
            </Show>
          </text>
        </box>
      );
    }
    function Button(p: { label: string; run: () => void; active?: boolean }) {
      return (
        <box
          onMouseUp={(e) => {
            if (e.button === MouseButton.LEFT) p.run();
          }}
        >
          <text fg={p.active ? text().feedback.info.base : action()}>
            {p.active ? `● ${p.label}` : `[${p.label}]`}
          </text>
        </box>
      );
    }
    function Filter() {
      const placeholder = () =>
        help()
          ? "搜索命令或按键"
          : perf()
            ? "搜索模型或 Harness"
            : historical() || usage() || home()
              ? "搜索模型、Harness 或强度"
              : "搜索模型或强度";
      return (
        <box flexDirection="row" gap={1}>
          <text fg={text().feedback.info.base}>/</text>
          <Show
            when={editing()}
            fallback={
              <box flexGrow={1} onMouseUp={search}>
                <text fg={filter() ? text().base : text().muted}>{filter() || placeholder()}</text>
              </box>
            }
          >
            <input
              flexGrow={1}
              focused
              value={filter()}
              onInput={changeFilter}
              placeholder={placeholder()}
              placeholderColor={text().muted}
              focusedTextColor={text().base}
              focusedBackgroundColor={ctx.theme.background.raised.base}
            />
          </Show>
          <Show when={filter()}>
            <Button
              label="清除"
              run={() => {
                changeFilter("");
                setEditing(false);
              }}
            />
          </Show>
        </box>
      );
    }
    const keyNames: Record<string, string> = {
      return: "enter",
      escape: "esc",
      pageup: "pgup",
      pagedown: "pgdn",
    };
    const helpRows = createMemo(() => {
      const items: { name: string; keys: string[] }[] = [];
      function group(title: string, entries: [string, string[]][]) {
        const found = entries
          .filter(([, keys]) => !usage() || !["return", "space", "shift+up", "s"].includes(keys[0]))
          .filter(([name, keys]) =>
            matches([title, name, ...keys, ...keys.map((k) => keyNames[k])].join(" ")),
          );
        if (found.length)
          items.push({ name: title, keys: [] }, ...found.map(([name, keys]) => ({ name, keys })));
      }
      group("导航", [
        ["上一档 / 下一档", ["up", "down"]],
        ["上一页 / 下一页", ["pageup", "pagedown"]],
        [detail() ? "返回榜单" : "查看模型详情", ["return"]],
        [usage() ? "切换时间范围" : "切换分组", ["tab"]],
        ["切换榜单", ["b"]],
        ["返回", ["escape", "?"]],
      ]);
      group("搜索与排序", [
        ["搜索模型、Harness 或强度", ["/"]],
        ["切换 Harness", ["h"]],
        [usage() ? "7 天 / 24 小时" : "切换排序列", ["left", "right"]],
        ["反转排序", ["s"]],
      ]);
      if (home())
        group("模型总览", [
          ["切换厂商", ["v"]],
          ["切换强度", ["e"]],
          ["首选工具（侧边栏设置）", ["p"]],
        ]);
      group("侧边栏", [
        ["固定 / 取消固定", ["space"]],
        ["固定 · 上移 / 下移", ["shift+up", "shift+down"]],
        ["最新模型数量", ["n"]],
      ]);
      return items;
    });
    function invoke(key: string) {
      toggleHelp();
      if (key === "p") setPreferences(true);
      if (key === "?" || key === "escape") return;
      if (key.startsWith("shift+") && (tab() !== 1 || detail())) {
        setDetail("");
        setTab(1);
        setIndex(0);
        return;
      }
      if (["left", "right", "s", "/"].includes(key) && detail()) back();
      actions[key]();
    }
    function Help() {
      return (
        <box flexDirection="column" onMouseScroll={(e) => slide(e.scroll.direction === "up" ? -3 : 3)}>
          <box flexDirection="row" justifyContent="space-between">
            <text fg={text().base}>
              <b>AgentBar · 快捷键</b>
            </text>
            <Button label="esc 返回" run={toggleHelp} />
          </box>
          <Filter />
          <For
            each={helpRows().slice(scroll(), scroll() + helpHeight)}
            fallback={<text fg={text().muted}>没有匹配的命令</text>}
          >
            {(item) => (
              <Show
                when={item.keys.length}
                fallback={
                  <text fg={text().feedback.info.base}>
                    <b>{item.name}</b>
                  </text>
                }
              >
                <box flexDirection="row">
                  <box width={28} flexDirection="row" gap={2}>
                    <For each={item.keys}>
                      {(key) => (
                        <box
                          onMouseUp={(e) => {
                            if (e.button === MouseButton.LEFT) invoke(key);
                          }}
                        >
                          <text fg={text().feedback.warning.base}>
                            <b>{keyNames[key] ?? key}</b>
                          </text>
                        </box>
                      )}
                    </For>
                  </box>
                  <text fg={text().base}>{item.name}</text>
                </box>
              </Show>
            )}
          </For>
          <Show when={helpRows().length > helpHeight}>
            <box flexDirection="row" gap={2}>
              <Button label="上一页" run={helpActions.pageup} />
              <Button label="下一页" run={helpActions.pagedown} />
            </box>
          </Show>
        </box>
      );
    }
    const delta = () => {
      const base = rows().find((r) => r.effort === "medium"),
        row = current();
      if (!base || !row || base === row) return "";
      const diff = (x?: number, y?: number) =>
        x === undefined || y === undefined ? "—" : `${x > y ? "+" : ""}${(x - y).toFixed(2)}`;
      return `相比 medium    智商 ${diff(row.score, base.score)}    分钟 ${diff(row.minutes, base.minutes)}    美元 ${diff(row.cost, base.cost)}`;
    };
    const barAccent = () => (ctx.themeMode === "light" ? "#076678" : "#83a598");
    function Command(p: { icon: string; label: string; run: () => void }) {
      return (
        <box
          flexDirection="row"
          gap={1}
          onMouseUp={(event) => {
            if (event.button === MouseButton.LEFT) p.run();
          }}
        >
          <text fg={barAccent()}>
            <b>{p.icon}</b>
          </text>
          <text fg={text().muted}>{p.label}</text>
        </box>
      );
    }
    function Footer() {
      const mode = () =>
        editing()
          ? "搜索"
          : preferences()
            ? "设置"
            : detail()
              ? "对比"
              : tab() === 1 || tab() === 2
                ? tabs[tab()]
                : "榜单";
      return (
        <box flexDirection="row" justifyContent="space-between" flexWrap="wrap" marginTop={1}>
          <box flexDirection="row" gap={2} flexWrap="wrap">
            <box backgroundColor={barAccent()} paddingX={1}>
              <text fg={ctx.theme.background.base}>
                <b>{mode()}</b>
              </text>
            </box>
            <Show
              when={!editing()}
              fallback={
                <>
                  <Command icon="↵" label="确认" run={() => setEditing(false)} />
                  <Command icon="esc" label="取消" run={cancelSearch} />
                </>
              }
            >
              <Command
                icon="esc"
                label={preferences() ? "完成" : detail() ? "返回" : "关闭"}
                run={actions.escape}
              />
              <Show when={usage()}>
                <Command icon="h" label="切换工具" run={actions.h} />
                <Command icon="tab" label="时间范围" run={actions.tab} />
              </Show>
              <Show when={current()}>
                <Show when={!detail()}>
                  <Command
                    icon="↵"
                    label={home() ? "全部组合" : perf() ? "对比工具" : "对比强度"}
                    run={actions.return}
                  />
                </Show>
                <Command
                  icon={settings.pins.includes(current()?.key) ? "☑" : "☐"}
                  label={settings.pins.includes(current()?.key) ? "取消固定" : "固定"}
                  run={actions.space}
                />
              </Show>
              <Show
                when={tab() === 1 && !detail() && rows().length > 1}
                fallback={
                  <Show when={!detail()}>
                    <Command icon="/" label="搜索" run={actions["/"]} />
                  </Show>
                }
              >
                <Show when={selected() > 0}>
                  <Command icon="↑" label="上移" run={actions["shift+up"]} />
                </Show>
                <Show when={selected() < rows().length - 1}>
                  <Command icon="↓" label="下移" run={actions["shift+down"]} />
                </Show>
              </Show>
              <Command icon="?" label="帮助" run={toggleHelp} />
            </Show>
          </box>
          <Show when={!editing() && count() > page}>
            <box flexDirection="row" gap={2}>
              <Show when={offset() > 0}>
                <Command icon={keyNames.pageup} label="上一页" run={actions.pageup} />
              </Show>
              <text fg={text().muted}>{`${offset() / page + 1}/${Math.ceil(count() / page)}`}</text>
              <Show when={offset() + page < count()}>
                <Command icon={keyNames.pagedown} label="下一页" run={actions.pagedown} />
              </Show>
            </box>
          </Show>
        </box>
      );
    }
    return (
      <box flexDirection="column" paddingX={2} paddingBottom={1}>
        <Show when={!help()} fallback={<Help />}>
          <box flexDirection="row" justifyContent="space-between" flexWrap="wrap">
            <text fg={text().base}>
              <b>
                AgentBar · {basis()} {title()}
              </b>
              {`   ${count()} ${home() && !detail() && tab() !== 1 ? "个模型" : perf() || home() ? "组" : "档"}`}
              {error() ? " 刷新失败" : ""}
            </text>
            <box flexDirection="row" gap={2}>
              <Button label="侧边栏设置" run={actions.n} active={preferences()} />
            </box>
          </box>
          <Show when={preferences()}>
            <box flexDirection="row" gap={2} flexWrap="wrap">
              <text fg={text().muted}>侧边栏额外显示的新模型</text>
              <For each={[0, 1, 2, 3, 4, 5]}>
                {(n) => (
                  <Option
                    label={n ? `${n} 个` : "关闭"}
                    active={settings.latest === n}
                    run={() => {
                      void save((draft) => {
                        draft.latest = n;
                      });
                    }}
                  />
                )}
              </For>
              <Button label={`首选工具 ${settings.preferredHarness || "自动"}`} run={actions.p} />
              <Button label="完成" run={() => setPreferences(false)} />
            </box>
          </Show>
          <box flexDirection="row" gap={3} flexWrap="wrap">
            <text fg={text().muted}>数据</text>
            <For each={sources()}>
              {(s) => <Option label={labels[s]} active={source() === s} run={() => selectSource(s)} />}
            </For>
          </box>
          <Show when={!detail()}>
            <Show
              when={!usage()}
              fallback={
                <box flexDirection="row" gap={3}>
                  <text fg={text().muted}>时间</text>
                  <Option label="7 天" active={period() === "7d"} run={() => chooseWindow("7d")} />
                  <Option label="24 小时" active={period() === "24h"} run={() => chooseWindow("24h")} />
                  <text fg={text().muted}>Harness</text>
                  <Button label={harness() || "全部"} run={actions.h} />
                  <Show when={harness()}>
                    <Button
                      label="清除"
                      run={() => {
                        setHarness("");
                        setIndex(0);
                      }}
                    />
                  </Show>
                </box>
              }
            >
              <box flexDirection="row" gap={3} flexWrap="wrap">
                <text fg={text().muted}>视图</text>
                <For each={groups()}>
                  {(id) => (
                    <Option
                      label={
                        id === 1
                          ? `${tabs[id]} ${sections().pinned.length} ${perf() || home() ? "组" : "档"}`
                          : id === 2
                            ? `${tabs[id]} ${sections().latest.length} 个`
                            : tabs[id]
                      }
                      active={tab() === id}
                      run={() => {
                        setTab(id);
                        if (home()) {
                          setColumn(-1);
                          setReverse(false);
                        }
                        setIndex(0);
                      }}
                    />
                  )}
                </For>
              </box>
              <Show when={home()}>
                <box flexDirection="row" gap={2} flexWrap="wrap">
                  <Button label={`厂商 ${brand() || "全部"}`} run={actions.v} />
                  <Button label={`Harness ${harness() || "全部"}`} run={actions.h} />
                  <Button label={`强度 ${effort() || "全部"}`} run={actions.e} />
                  <Show when={brand() || harness() || effort()}>
                    <Button
                      label="重置"
                      run={() => {
                        setBrand("");
                        setHarness("");
                        setEffort("");
                        setIndex(0);
                      }}
                    />
                  </Show>
                </box>
              </Show>
              <Show when={!home() && harnesses().length > 1}>
                <box flexDirection="row" gap={2} flexWrap="wrap">
                  <text fg={text().muted}>Harness</text>
                  <For each={harnesses()}>
                    {(h) => (
                      <Option
                        label={h || "全部"}
                        active={harness() === h}
                        run={() => {
                          setHarness(h);
                          setIndex(0);
                        }}
                      />
                    )}
                  </For>
                </box>
              </Show>
            </Show>
            <Filter />
          </Show>
          <Show when={usage()}>
            <text fg={text().muted}>
              {"  模型                     Harness           强度            请求数    已识别占比"}
            </text>
            <For
              each={usageRows().slice(offset(), offset() + page)}
              fallback={
                <text fg={text().base}>
                  {usageState()?.data ? "暂无匹配记录" : error() ? "强度加载失败" : "加载中…"}
                </text>
              }
            >
              {(row, i) => (
                <box
                  flexDirection="row"
                  backgroundColor={
                    selected() === offset() + i() ? ctx.theme.background.raised.high : undefined
                  }
                  onMouseUp={(e) => {
                    if (e.button === MouseButton.LEFT) setIndex(offset() + i());
                  }}
                >
                  <text fg={text().base}>{selected() === offset() + i() ? "› " : "  "}</text>
                  <text width={25} fg={text().base}>
                    {row.name}
                  </text>
                  <text width={18} fg={text().base}>
                    {row.harness}
                  </text>
                  <text width={12} fg={text().base}>
                    {row.effort}
                  </text>
                  <text fg={text().base}>
                    {row.requests.toLocaleString("en-US").padStart(10)}
                    {(row.share === undefined
                      ? "—"
                      : row.share > 0 && row.share < 0.001
                        ? "<0.1%"
                        : (100 * row.share).toFixed(1) + "%"
                    ).padStart(12)}
                  </text>
                </box>
              )}
            </For>
            <Show when={usageRows()[selected()]?.known === 0}>
              <text fg={text().muted}>该组合暂无已识别强度</text>
            </Show>
          </Show>
          <Show when={!usage()}>
            <Show when={perf()}>
              <text fg={text().muted}>性能参考值 1000 · 各强度合计 · 有效请求 ≥ 1,000</text>
            </Show>
            <box flexDirection="row">
              <text fg={text().muted}>{" 固定 "}</text>
              <For each={fields()}>
                {(col) => (
                  <box
                    width={
                      home() ? [9, 7, 8, 0, 21, 11, 15, 10, 9][col] : [11, 8, 11, 9, 23, 11, 14, 14][col]
                    }
                    onMouseUp={(e) => {
                      if (e.button === MouseButton.LEFT) sortBy(col);
                    }}
                  >
                    <text fg={text().muted}>
                      {home()
                        ? ["智商", "分钟", "美元", "", "模型", "强度", "Harness", "请求数", "性能分"][col]
                        : col === 6
                          ? "Harness"
                          : col === 7
                            ? "有效请求"
                            : col === 0 && perf()
                              ? "性能分"
                              : col === 0
                                ? "智商/150"
                                : col === 2
                                  ? historical()
                                    ? "参考美元"
                                    : "API 美元"
                                  : columns[col]}
                      {!detail() && tab() === 0 && column() === col ? order().slice(-1) : ""}
                    </text>
                  </box>
                )}
              </For>
            </box>
            <For
              each={rows().slice(offset(), offset() + page)}
              fallback={
                <text fg={text().base}>
                  {all().length
                    ? "暂无匹配记录"
                    : error()
                      ? "刷新失败"
                      : perf() && performance().date
                        ? "暂无达标记录"
                        : "加载中…"}
                </text>
              }
            >
              {(row) => (
                <box
                  flexDirection="row"
                  backgroundColor={current() === row ? ctx.theme.background.raised.high : undefined}
                >
                  <box
                    onMouseUp={(e) => {
                      if (e.button === MouseButton.LEFT) {
                        setIndex(rows().indexOf(row));
                        pin(row);
                      }
                    }}
                  >
                    <text
                      fg={action()}
                    >{`${current() === row ? "›" : " "} ${settings.pins.includes(row.key) ? "[x]" : "[ ]"} `}</text>
                  </box>
                  <box
                    onMouseUp={(e) => {
                      if (e.button === MouseButton.LEFT) setIndex(rows().indexOf(row));
                    }}
                  >
                    <Show
                      when={home()}
                      fallback={
                        <text
                          fg={current() === row ? action() : text().base}
                        >{`${(row.name.length > 22 ? row.name.slice(0, 21) + "…" : row.name).padEnd(22)} ${row.harness ? row.harness.padEnd(14) : ""}${perf() ? `${row.displayScore.padStart(6)}     ${row.requests?.toLocaleString("en-US")}` : `${row.effort.padEnd(10)} ${row.displayScore.padStart(8)}   ${numeric(row.minutes, 2).padStart(7)} ${numeric(row.cost, 3).padStart(8)}`}`}</text>
                      }
                    >
                      <box flexDirection="row">
                        <text width={21} fg={text().base}>
                          {row.name.length > 20 ? row.name.slice(0, 19) + "…" : row.name}
                        </text>
                        <text width={15} fg={text().base}>
                          {row.harness || "未披露"}
                        </text>
                        <text width={11} fg={text().base}>
                          {row.effort || "合计"}
                        </text>
                        <text width={9} fg={row.preferred ? text().feedback.success.base : text().base}>
                          {row.kind === "four" ? row.displayScore : "—"}
                        </text>
                        <text width={9} fg={text().base}>
                          {row.kind === "performance" ? row.displayScore : "—"}
                        </text>
                        <text width={7} fg={text().base}>
                          {row.kind === "four" ? numeric(row.minutes, 2) : "—"}
                        </text>
                        <text width={8} fg={text().base}>
                          {row.kind === "four" ? numeric(row.cost, 3) : "—"}
                        </text>
                        <text width={10} fg={text().base}>
                          {row.requests?.toLocaleString("en-US") ?? "—"}
                        </text>
                      </box>
                    </Show>
                  </box>
                  <Show when={row.preferred && !home()}>
                    <text fg={text().feedback.success.base}>{"   优选"}</text>
                  </Show>
                </box>
              )}
            </For>
            <Show when={home() && current()}>
              <text fg={text().muted}>
                {current()?.kind === "four"
                  ? `四题 · 每题均值 · ${date()}${current()?.preferred ? " · 性价比优选" : ""}`
                  : current()?.kind === "five"
                    ? `五题 · 总分 ${current()?.displayScore}`
                    : current()?.kind === "performance"
                      ? "AgentSpeed · 近 7 天 · 各强度合计"
                      : "AgentSpeed · 近 7 天 · 强度使用量"}
                {discoveryDate()}
              </text>
            </Show>
            <Show when={(perf() || home()) && detail() && current()?.metrics}>
              {(get) => (
                <box flexDirection="column">
                  <text
                    fg={text().base}
                  >{`${current().harness}   工具成功率 ${get().success}   工具耗时 ${get().tool}   首字等待 ${get().wait}`}</text>
                  <text fg={text().muted}>{`工具调用 ${get().calls}   缓存命中 ${get().cache}`}</text>
                  <text fg={text().muted}>{`输出 ${get().output}   思考 ${get().reason}`}</text>
                </box>
              )}
            </Show>
            <Show when={!home() && detail() && delta()}>
              <text fg={text().base}>{delta()}</text>
            </Show>
          </Show>
          <Footer />
        </Show>
      </box>
    );
  }

  function Group(props: { rows: Row[] }) {
    return (
      <For each={props.rows}>
        {(row, i) => (
          <box flexDirection="column">
            <Show
              when={props.rows[i() - 1]?.model !== row.model || props.rows[i() - 1]?.harness !== row.harness}
            >
              <text fg={text().base}>
                <b>{row.name}</b>
                {row.harness && !row.kind ? ` · ${row.harness}` : ""}
              </text>
            </Show>
            <text fg={row.preferred ? text().feedback.success.base : text().base}>
              {row.kind === "performance"
                ? `${row.harness} · 性能 ${row.displayScore}`
                : row.kind === "usage"
                  ? `${row.harness} · ${row.effort} · ${row.requests?.toLocaleString("en-US")} 次`
                  : row.kind === "five"
                    ? `五题 ${row.effort} · ${row.displayScore}`
                    : compact(row)}
            </text>
          </box>
        )}
      </For>
    );
  }
  function Sidebar() {
    const visible = overview;
    return (
      <box
        width="100%"
        flexDirection="column"
        paddingY={1}
        onMouseUp={(event) => {
          // Opening on press lets the backdrop consume the same click's release.
          if (event.button !== MouseButton.LEFT) return;
          event.stopPropagation();
          open();
        }}
      >
        <box flexDirection="row">
          <text fg={text().base}>
            <b>AgentBar</b>
          </text>
          <text fg={text().muted}>{`    ${new Set(directory().map((r) => r.model)).size} 个模型`}</text>
        </box>
        <Show when={failed() || !directory().length}>
          <text fg={failed() ? text().feedback.error.base : text().muted}>{status()}</text>
        </Show>
        <Show when={visible().pinned.length || visible().latest.length}>
          <Show when={[...visible().pinned, ...visible().latest].some((r) => r.kind === "four")}>
            <text fg={text().muted}>{"强度        智商  分钟  美元"}</text>
          </Show>
          <Show when={visible().latest.length}>
            <text fg={text().feedback.info.base}>
              <b>最新</b>
            </text>
            <Group rows={visible().latest} />
          </Show>
          <Show when={visible().pinned.length}>
            <text fg={text().feedback.info.base}>
              <b>固定</b>
            </text>
            <Group rows={visible().pinned} />
          </Show>
        </Show>
        <Show when={archivedPins().length}>
          <text fg={text().muted}>{`历史固定 · ${archive().date}`}</text>
          <Show when={!visible().pinned.length && !visible().latest.length}>
            <text fg={text().muted}>强度 智商 分钟 美元</text>
          </Show>
          <Group rows={archivedPins()} />
        </Show>
        <Show when={performanceFailed() || archiveFailed() || usageCache()["7d"]?.failed}>
          <text fg={text().feedback.error.base}>
            {[
              performanceFailed() ? "性能" : "",
              archiveFailed() ? "历史" : "",
              usageCache()["7d"]?.failed ? "强度" : "",
            ]
              .filter(Boolean)
              .join("、")}
            刷新失败
          </text>
        </Show>
        <text
          fg={action()}
        >{`智力 ${board().four.length} · 性能 ${performance().rows.length} · 历史 ${archive().rows.length} ›`}</text>
      </box>
    );
  }
  ctx.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "codexbar.open",
        title: "AgentBar 模型评测",
        palette: true,
        slash: { name: "agentbar", aliases: ["codexbar"] },
        run: () => open(),
      },
    ],
  }));
  const dispose = ctx.ui.slot({ append: "sidebar.content", render: () => <Sidebar /> });
  void load();
  const interval = setInterval(load, refreshInterval());
  return () => {
    clearInterval(interval);
    for (const request of requests.values()) request.abort();
    dispose();
  };
}

// OpenCode namespaces existing sidebar preferences by this ID.
export default Plugin.define({ id: "omo-codexbar", setup });
