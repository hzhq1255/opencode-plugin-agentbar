/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode-ai/plugin/tui";
import { useTerminalDimensions } from "@opentui/solid";
import { MouseButton } from "@opentui/core";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  compact,
  detailRows,
  hasEffort,
  migratePins,
  isNew,
  usageSummaries,
  usageEfforts,
  compare,
  parseGemini,
  releaseDates,
  joinBenchmarks,
  sameGroup,
  columns,
  field,
  descending,
  type Column,
  vendor,
  matchesModel,
  numeric,
  parseBoard,
  parsePerformance,
  parseUsage,
  readIntervals,
  usageDue,
  type UsageWindow,
  performanceUrl,
  sidebar,
  type Board,
  type Row,
  type Settings,
} from "./benchmark.js";

function setup(ctx: Plugin.Context) {
  const [settings, update] = ctx.storage.store<Settings>("sidebar", {
    initial: { pins: [] },
  });
  const [board, setBoard] = createSignal<Board>({ round: "", four: [], five: [] });
  const [failed, setFailed] = createSignal(false);
  const [gemini, setGemini] = createSignal<Row[]>([]);
  const [geminiFive, setGeminiFive] = createSignal<Row[]>([]);
  const [fiveFailed, setFiveFailed] = createSignal(false);
  const five = () => settings.taskSet !== "four";
  const taskLabel = () => (five() ? "五题" : "四题");
  const [geminiFailed, setGeminiFailed] = createSignal(false);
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
  let disposed = false;
  async function loadSource(
    url: string,
    consume: (response: Response, signal: AbortSignal) => Promise<void>,
    failure: (value: boolean) => void,
    retry = true,
  ): Promise<void> {
    if (disposed || requests.has(url)) return;
    const controller = new AbortController();
    requests.set(url, controller);
    let timeout = false;
    const timer = setTimeout(() => {
      timeout = true;
      controller.abort();
    }, 20000);
    let result: Response | undefined;
    try {
      result = await fetch(url, { signal: controller.signal });
      if (!result.ok) throw new Error(String(result.status));
      await consume(result, controller.signal);
      failure(false);
    } catch (error) {
      if (disposed) return;
      if (retry && (timeout || !result || result.status >= 500)) {
        clearTimeout(timer);
        requests.delete(url);
        await loadSource(url, consume, failure, false);
        return;
      }
      console.warn(
        `AgentBar ${new URL(url).pathname}: ${timeout ? "超时" : (result?.status ?? "网络错误")} ${error instanceof Error ? error.name : ""}`,
      );
      failure(true);
    } finally {
      clearTimeout(timer);
      requests.delete(url);
    }
  }
  const dir = process.env.OPENCODE_CONFIG_DIR || join(homedir(), ".config", "opencode");
  const intervals = readIntervals((file) => readFileSync(join(dir, file), "utf8"));
  type UsageState = { data?: ReturnType<typeof parseUsage>; failed: boolean; updated?: number };
  const [usageCache, setUsageCache] = createSignal<Partial<Record<UsageWindow, UsageState>>>({});
  const [dates, setDates] = createSignal(new Map<string, string>());
  const [datesFailed, setDatesFailed] = createSignal(false);
  const assessments = createMemo(() => {
    const rows = five() ? [...geminiFive(), ...board().five] : [...gemini(), ...board().four];
    return rows.map((row) => ({ ...row, released: dates().get(row.model) }));
  });
  const speeds = createMemo(() =>
    performance().rows.map((row) => ({ ...row, released: dates().get(row.model) })),
  );
  const directory = createMemo<Row[]>(() => [
    ...assessments(),
    ...usageEfforts(assessments(), usageCache()["7d"]?.data?.rows ?? [], usageCache()["24h"]?.data?.rows).map(
      (row) => ({ ...row, released: dates().get(row.model) }),
    ),
    ...speeds(),
    ...usageSummaries(usageCache()["7d"]?.data?.rows ?? [], speeds()).map((row) => ({
      ...row,
      released: dates().get(row.model),
    })),
  ]);
  const table = createMemo(() => joinBenchmarks(directory(), settings.preferredHarness));
  const followed = createMemo(() => sidebar(table(), settings));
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
    if (!refresh && !cached?.failed && !usageDue(cached?.updated, intervals[period])) return;
    const store = (state: UsageState) => setUsageCache((prev) => ({ ...prev, [period]: state }));
    store({ ...cached, failed: false });
    return loadSource(
      `https://speed-api.codexradar.com/api/agent-speed/public/effort-usage?source=all&window=${period}`,
      async (response) => {
        store({ data: parseUsage(await response.json(), period), failed: false, updated: Date.now() });
      },
      (failed) => {
        if (failed) store({ ...cached, failed: true });
      },
    );
  }
  function loadDates() {
    return loadSource(
      "https://models.dev/api.json",
      async (response) => {
        setDates(releaseDates(await response.json()));
      },
      setDatesFailed,
    );
  }
  function loadPerformance() {
    return loadSource(
      performanceUrl,
      async (response) => {
        setPerformance(parsePerformance(await response.json()));
      },
      setPerformanceFailed,
    );
  }
  async function loadTasks(catalog?: Promise<void>) {
    const tasks = loadSource(
      "https://codexradar.com/",
      async (response) => {
        const next = parseBoard(await response.text());
        setBoard(next);
      },
      setFailed,
    );
    const google = loadSource(
      "https://geminiradar.com/",
      async (page, signal) => {
        async function read(path: string) {
          const response = await fetch(`https://geminiradar.com${path}`, { signal });
          if (!response.ok) throw new Error(String(response.status));
          return response.text();
        }
        const entry = (await page.text()).match(/src=["'](\/assets\/home-[\da-f]+\.js)["']/)?.[1];
        if (!entry) throw new Error("Gemini 页面入口缺失");
        const [raw, script] = await Promise.all([read("/model-iq-data.json"), read(entry)]);
        const path = script.match(/\/assets\/model-iq-metrics-[\da-f]+\.json/)?.[0];
        if (!path) throw new Error("Gemini 逐题指标缺失");
        const metrics = JSON.parse(await read(path));
        setGemini(parseGemini(raw, metrics));
        await loadSource(
          "https://geminiradar.com/model-iq-nailong.json",
          async (response) => {
            setGeminiFive(parseGemini(raw, metrics, await response.json()));
          },
          setFiveFailed,
        );
      },
      setGeminiFailed,
    );
    await Promise.all([tasks, google, catalog]);
    if (!disposed && settings.latest !== undefined && !taskError() && dates().size && assessments().length) {
      const pins = migratePins(assessments(), settings);
      await save((draft) => {
        draft.pins = pins;
        delete draft.latest;
        delete draft.latestVendor;
      });
    }
  }
  const taskError = () =>
    [
      failed() || (five() && board().round && !board().five.length) ? "Codex" : "",
      geminiFailed() || (five() && fiveFailed()) ? "Gemini" : "",
    ]
      .filter(Boolean)
      .join("、");
  const date = () => board().round.replace(/^.*(\d{4})(\d{2})(\d{2})$/, "$2/$3");
  function open(target?: Row) {
    dialog.show(() => <Ranking target={target} />);
    dialog.set({ size: "xlarge", centered: true });
  }
  function Ranking(props: { target?: Row }) {
    const narrow = ctx.renderer.width < 114;
    const tabs = ["全部", "已关注", "有评测", "NEW", "性价比优选"];
    const groups = () => (directory().some((r) => r.preferred) ? [0, 1, 2, 3, 4] : [0, 1, 2, 3]);
    const [tab, setTab] = createSignal(props.target ? 1 : 0);
    const [harness, setHarness] = createSignal("");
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
    const [period, setPeriod] = createSignal<UsageWindow>("7d");
    const [column, setColumn] = createSignal<Column>();
    const [reverse, setReverse] = createSignal(false);
    const [index, setIndex] = createSignal(0);
    const [detail, setDetail] = createSignal<Row>();
    const [detailKey, setDetailKey] = createSignal("");
    const list = createMemo(() => {
      const filtered = (tab() === 1 ? followed() : table()).filter(
        (r) =>
          (!harness() || r.harness === harness()) &&
          (!brand() || vendor(r.model) === brand()) &&
          (!effort() || r.effort === effort()) &&
          (tab() !== 2 || r.score !== undefined) &&
          (tab() !== 3 || isNew(r.released)) &&
          (tab() !== 4 || r.preferred) &&
          matchesModel(r, query()),
      );
      const col = column();
      if (col) return filtered.sort((a, b) => compare(a, b, col, reverse()));
      return reverse() ? filtered.reverse() : filtered;
    });
    const rows = createMemo(() => {
      const target = detail();
      if (!target) return list();
      return detailRows(table(), target);
    });
    const count = () => rows().length;
    const selected = () => {
      const pos = detail() ? rows().findIndex((r) => r.key === detailKey()) : -1;
      return pos >= 0 ? pos : Math.max(0, Math.min(index(), count() - 1));
    };
    const current = () => rows()[selected()];
    const usageState = () => usageCache()[period()];
    const distribution = createMemo(() => {
      const target = detail();
      return new Map(
        (usageState()?.data?.rows ?? [])
          .filter((item) => target && item.effort !== "未知" && sameGroup(item, target))
          .map((item) => [item.effort, item]),
      );
    });
    const hasTasks = () => !!detail() && rows().some((row) => row.score !== undefined);
    const terminal = useTerminalDimensions();
    const usageSize = () =>
      Math.max(
        2,
        Math.min(14, terminal().height - (hasTasks() ? 15 : 13) - (terminal().height >= 30 ? 3 : 0)),
      );
    function chooseWindow(next: UsageWindow) {
      setPeriod(next);
      void loadUsage(next);
    }
    const pageSize = () =>
      detail() ? usageSize() : Math.max(1, Math.min(14, ctx.renderer.height - (narrow ? 18 : 15)));
    const offset = () => Math.floor(selected() / pageSize()) * pageSize();
    function turnPage(direction: number) {
      const next = offset() + direction * pageSize();
      if (next >= 0 && next < count()) selectRow(next);
    }
    function selectRow(next: number) {
      setIndex(next);
      if (detail()) setDetailKey(rows()[next]?.key ?? "");
    }
    function move(step: number) {
      selectRow(Math.max(0, Math.min(count() - 1, selected() + step)));
    }
    function pin(row = current()) {
      if (!row || !hasEffort(row)) return;
      void save((draft) => {
        const i = draft.pins.indexOf(row.key);
        if (i < 0) draft.pins.push(row.key);
        else draft.pins.splice(i, 1);
      });
    }
    function reorder(step: number) {
      if (tab() !== 1 || detail() || column() || reverse()) return;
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
    let previous = 0;
    function back() {
      const target = detail();
      if (!target) return dialog.clear();
      setDetail(undefined);
      const pos = list().findIndex((r) => r.key === target.key);
      setIndex(pos < 0 ? previous : pos);
    }
    function inspect(row = current()) {
      if (detail()) return back();
      if (!row) return;
      previous = selected();
      setPreferences(false);
      setDetailKey(row.key);
      setDetail(row);
      selectRow(
        Math.max(
          0,
          rows().findIndex((r) => r.key === row.key),
        ),
      );
      void loadUsage(period());
    }
    function chooseTab(id: number) {
      setTab(id);
      setColumn(undefined);
      setReverse(false);
      setIndex(0);
    }
    function switchTab() {
      if (detail()) return chooseWindow(period() === "7d" ? "24h" : "7d");
      const ids = groups();
      chooseTab(ids[(ids.indexOf(tab()) + 1) % ids.length]);
    }
    function sortBy(col: Column) {
      if (detail()) return;
      setReverse(column() === col ? !reverse() : false);
      setColumn(col);
      setIndex(0);
    }
    function sort(step: number) {
      if (detail()) return chooseWindow(step < 0 ? "7d" : "24h");
      const order = [undefined, ...visibleCols];
      setColumn(order[(order.indexOf(column()) + step + order.length) % order.length]);
      setReverse(false);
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
      left: () => sort(-1),
      right: () => sort(1),
      j: () => detail() && turnPage(1),
      k: () => detail() && turnPage(-1),
      "shift+up": () => reorder(-1),
      "shift+down": () => reorder(1),
      space: () => pin(),
      return: () => inspect(),
      escape: () => (preferences() ? setPreferences(false) : back()),
      tab: switchTab,
      v: () => {
        if (!detail()) {
          setBrand(nextChoice(brands(), brand()));
          setIndex(0);
        }
      },
      e: () => {
        if (!detail()) {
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
          setHarness(nextChoice(tools(), harness()));
          setIndex(0);
        }
      },
      s: () => {
        if (detail()) return;
        setReverse(!reverse());
        setIndex(0);
      },
      "/": search,
      n: () => {
        if (detail()) back();
        setPreferences(!preferences());
      },
      t: () => {
        if (!preferences()) return;
        const next = five() ? "four" : "five";
        void save((draft) => {
          draft.taskSet = next;
        });
        if (tab() === 4) chooseTab(0);
        setIndex(0);
      },
    };
    const helpHeight = () => Math.max(3, terminal().height - 10);
    function slide(step: number) {
      setScroll((v) => Math.max(0, Math.min(v + step, helpRows().length - helpHeight())));
    }
    const helpActions: Record<string, () => void> = {
      n: () => invoke("n"),
      p: () => invoke("p"),
      t: () => invoke("t"),
      v: () => {
        if (!detail()) invoke("v");
      },
      e: () => {
        if (!detail()) invoke("e");
      },
      h: () => {
        if (!detail()) invoke("h");
      },
      "?": toggleHelp,
      escape: toggleHelp,
      return: () => invoke("return"),
      "/": search,
      up: () => slide(-1),
      down: () => slide(1),
      j: () => slide(1),
      k: () => slide(-1),
      pageup: () => slide(-helpHeight()),
      pagedown: () => slide(helpHeight()),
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
      const placeholder = () => (help() ? "搜索命令或按键" : "搜索模型、Harness 或强度");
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
    const keyLabel = (key: string) =>
      ["p", "t"].includes(key) && !preferences() ? `n → ${key}` : (keyNames[key] ?? key);
    const helpRows = createMemo(() => {
      const items: { name: string; keys: string[] }[] = [];
      function group(title: string, entries: [string, string[]][]) {
        const found = entries.filter(([name, keys]) =>
          matches([title, name, ...keys, ...keys.map(keyLabel)].join(" ")),
        );
        if (found.length)
          items.push({ name: title, keys: [] }, ...found.map(([name, keys]) => ({ name, keys })));
      }
      const primary: [string, string[]][] = [];
      if (detail()) {
        if (count() > 1) primary.push(["选择思考强度", ["up", "down"]]);
        if (count() > usageSize()) primary.push(["强度表上一页 / 下一页", ["k", "j", "pageup", "pagedown"]]);
        if (count())
          primary.push(
            ["分布：7 天 / 24 小时", ["left", "right"]],
            ["切换分布时间", ["tab"]],
            ["关注 / 取消关注", ["space"]],
          );
        primary.push(["返回原列表", ["escape", "return"]]);
        group("组合详情", primary);
        group("其他", [
          ["返回列表搜索", ["/"]],
          ["返回列表设置", ["n"]],
          ["关闭帮助", ["?"]],
        ]);
        return items;
      }
      primary.push(["切换厂商", ["v"]], ["切换 Harness（工具）", ["h"]], ["切换思考强度", ["e"]]);
      primary.push(
        ["查看详情", ["return"]],
        [preferences() ? "关闭设置" : "设置", ["n"]],
        ["切换评测集 · 五题 / 四题", ["t"]],
        ["切换首选 Harness（工具）", ["p"]],
      );
      group("模型总览", primary);
      group("导航", [
        ["上一行 / 下一行", ["up", "down"]],
        ["上一页 / 下一页", ["pageup", "pagedown"]],
        ["切换视图", ["tab"]],
        ["关闭帮助", ["escape", "?"]],
      ]);
      group("搜索与排序", [
        ["搜索模型、Harness 或强度", ["/"]],
        ["切换排序列", ["left", "right"]],
        ["反转排序", ["s"]],
      ]);
      group("侧边栏", [
        ["关注 / 取消关注", ["space"]],
        ["已关注 · 手动顺序上移 / 下移", ["shift+up", "shift+down"]],
      ]);
      return items;
    });
    function invoke(key: string) {
      toggleHelp();
      if (["p", "t"].includes(key)) {
        if (detail()) back();
        setPreferences(true);
      }
      if (key === "?" || (key === "escape" && !detail())) return;
      if (key.startsWith("shift+") && (tab() !== 1 || detail())) {
        setDetail(undefined);
        chooseTab(1);
        return;
      }
      if (["s", "/"].includes(key) && detail()) back();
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
            each={helpRows().slice(scroll(), scroll() + helpHeight())}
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
                            <b>{keyLabel(key)}</b>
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
          <Show when={helpRows().length > helpHeight()}>
            <box flexDirection="row" gap={2}>
              <Show when={scroll() > 0}>
                <Button label="pgup 上一页" run={helpActions.pageup} />
              </Show>
              <text
                fg={text().muted}
              >{`${scroll() + 1}–${Math.min(scroll() + helpHeight(), helpRows().length)} / ${helpRows().length}`}</text>
              <Show when={scroll() + helpHeight() < helpRows().length}>
                <Button label="pgdn 下一页" run={helpActions.pagedown} />
              </Show>
            </box>
          </Show>
        </box>
      );
    }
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
      const mode = () => (editing() ? "搜索" : preferences() ? "设置" : detail() ? "详情" : tabs[tab()]);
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
              <Show when={current()}>
                <Show when={!detail()}>
                  <Command icon="↵" label="详情" run={actions.return} />
                </Show>
                <Show when={current()?.effort}>
                  <Command
                    icon={settings.pins.includes(current()?.key) ? "☑" : "☐"}
                    label={`${settings.pins.includes(current()?.key) ? "取消关注" : "关注"}${detail() ? ` ${current()?.effort}` : ""}`}
                    run={actions.space}
                  />
                </Show>
                <Show when={detail()}>
                  <Command icon="tab" label="分布" run={actions.tab} />
                </Show>
              </Show>
              <Show
                when={tab() === 1 && !detail() && rows().length > 1 && !column() && !reverse()}
                fallback={
                  <Show when={!detail()}>
                    <Command icon="/" label="搜索" run={actions["/"]} />
                  </Show>
                }
              >
                <Show when={selected() > 0}>
                  <Command icon="⇧↑" label="上移" run={actions["shift+up"]} />
                </Show>
                <Show when={selected() < rows().length - 1}>
                  <Command icon="⇧↓" label="下移" run={actions["shift+down"]} />
                </Show>
              </Show>
              <Command icon="?" label="帮助" run={toggleHelp} />
            </Show>
          </box>
          <Show when={!detail() && !editing() && count() > pageSize()}>
            <box flexDirection="row" gap={2}>
              <Show when={offset() > 0}>
                <Command icon={keyNames.pageup} label="上一页" run={actions.pageup} />
              </Show>
              <text
                fg={text().muted}
              >{`${offset() / pageSize() + 1}/${Math.ceil(count() / pageSize())}`}</text>
              <Show when={offset() + pageSize() < count()}>
                <Command icon={keyNames.pagedown} label="下一页" run={actions.pagedown} />
              </Show>
            </box>
          </Show>
        </box>
      );
    }
    if (props.target) inspect(props.target);
    const tiny = ctx.renderer.width < 80;
    const widths = tiny
      ? [10, 0, 8, 7, 6, 7, 7, 6, 5]
      : narrow
        ? [18, 9, 8, 7, 6, 7, 7, 6, 6]
        : [23, 18, 11, 9, 9, 9, 9, 8, 8];
    const visibleCols = columns.filter((_, i) => widths[i] > 0);
    const width = (col: Column) => widths[columns.indexOf(col)];
    const clip = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1) + "…");
    const format = (r: Row, col: Column) => {
      const v = field(r, col);
      if (v === undefined) return "-";
      if (typeof v === "string")
        return clip(v, width(col) - 1 - (col === "模型" && isNew(r.released) ? 4 : 0));
      const digits = col === "美元" ? 3 : col === "性能" || col === "TPS" ? 1 : 2;
      for (let d = digits; d >= 0; d--) {
        const s = numeric(v, d);
        if (s.length < width(col)) return s;
      }
      return v.toExponential(0);
    };
    const error = () =>
      [
        taskError(),
        performanceFailed() ? "性能" : "",
        usageState()?.failed ? "强度" : "",
        datesFailed() ? "发布日期" : "",
      ]
        .filter(Boolean)
        .join("、");
    function Controls() {
      return (
        <>
          <Show when={preferences()}>
            <box flexDirection="row" gap={2} flexWrap="wrap">
              <Button label={`t 评测集 ${taskLabel()}`} run={actions.t} />
              <Button label={`p 首选工具 ${settings.preferredHarness || "自动"}`} run={actions.p} />
              <Button label="完成" run={actions.n} />
            </box>
          </Show>
          <box flexDirection="row" gap={2} flexWrap="wrap">
            <For each={groups()}>
              {(id) => (
                <Option
                  label={id === 1 ? `已关注 ${followed().length}` : tabs[id]}
                  active={tab() === id}
                  run={() => chooseTab(id)}
                />
              )}
            </For>
          </box>
          <box flexDirection="row" gap={1} flexWrap="wrap">
            <Button label={`v 厂商 ${brand() || "全部"}`} run={actions.v} />
            <Button label={`h Harness ${harness() || "全部"}`} run={actions.h} />
            <Button label={`e 强度 ${effort() || "全部"}`} run={actions.e} />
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
          <Filter />
        </>
      );
    }
    function Table() {
      return (
        <>
          <box flexDirection="row">
            <text width={narrow ? 4 : 6} fg={text().muted}>
              {narrow ? "关注" : " 关注 "}
            </text>
            <For each={visibleCols}>
              {(col) => (
                <box
                  width={width(col)}
                  onMouseUp={(e) => {
                    if (e.button === MouseButton.LEFT) sortBy(col);
                  }}
                >
                  <text fg={!detail() && column() === col ? barAccent() : text().muted}>
                    {col}
                    {!detail() && column() === col ? (descending(col) !== reverse() ? "↓" : "↑") : ""}
                  </text>
                </box>
              )}
            </For>
          </box>
          <For
            each={rows().slice(offset(), offset() + pageSize())}
            fallback={
              <text fg={text().muted}>
                {directory().length ? "暂无匹配记录" : error() ? "刷新失败" : "加载中…"}
              </text>
            }
          >
            {(row, i) => (
              <box
                flexDirection="row"
                backgroundColor={current() === row ? ctx.theme.background.raised.high : undefined}
              >
                <box
                  width={narrow ? 4 : 6}
                  onMouseUp={(e) => {
                    if (e.button === MouseButton.LEFT) {
                      setIndex(offset() + i());
                      pin(row);
                    }
                  }}
                >
                  <text
                    fg={action()}
                  >{`${current() === row ? "›" : " "}${narrow ? "" : " "}${!hasEffort(row) ? "" : settings.pins.includes(row.key) ? "[x]" : "[ ]"}`}</text>
                </box>
                <box
                  flexDirection="row"
                  onMouseUp={(e) => {
                    if (e.button !== MouseButton.LEFT) return;
                    if (row === current() && !detail()) inspect(row);
                    else setIndex(offset() + i());
                  }}
                >
                  <For each={visibleCols}>
                    {(col) => (
                      <box flexDirection="row" width={width(col)}>
                        <text
                          fg={
                            field(row, col) === undefined
                              ? text().muted
                              : col === "智商" && row.preferred
                                ? text().feedback.success.base
                                : text().base
                          }
                        >
                          {format(row, col)}
                        </text>
                        <Show when={col === "模型" && isNew(row.released)}>
                          <text fg={text().feedback.success.base}> NEW</text>
                        </Show>
                      </box>
                    )}
                  </For>
                </box>
              </box>
            )}
          </For>
        </>
      );
    }
    const sourceLabel = (row: Row) =>
      row.score !== undefined && row.effort
        ? `${row.taskDate ? "GeminiRadar" : "CodexRadar · 工具按批次推断"} · ${row.taskDate || date()}${row.preferred ? " · 性价比优选" : ""}`
        : row.speed?.metrics
          ? "AgentSpeed"
          : "仅使用统计";
    function Details() {
      const taskColumns = columns.slice(3, 6);
      const speed = () => current()?.speed ?? table().find((r) => r.key === detail()?.key)?.speed;
      const wide = () => terminal().width >= 114;
      const compact = () => terminal().width < 80;
      const space = () => (terminal().height >= 30 ? 1 : 0);
      const width = () => Math.min(112, terminal().width - 6);
      const labelWidth = () => (wide() ? 18 : compact() ? 10 : 13);
      const cell = () => (wide() ? 12 : compact() ? 7 : 9);
      const countWidth = () => (wide() ? 16 : compact() ? 10 : 11);
      const gutter = 2;
      const barWidth = () => Math.max(0, width() - labelWidth() - countWidth() - 8 - gutter - 5 - 3 * cell());
      const page = () => offset() / usageSize() + 1;
      const pages = () => Math.ceil(count() / usageSize());
      const status = () =>
        usageState()?.failed
          ? "刷新失败"
          : !usageState()?.data
            ? "加载中…"
            : !distribution().size
              ? "暂无记录"
              : "";
      function shareBar(share = 0) {
        if (!barWidth()) return "";
        const units = Math.max(share > 0 ? 1 : 0, Math.round(share * barWidth() * 8));
        return "█".repeat(Math.floor(units / 8)) + "▏▎▍▌▋▊▉".charAt((units % 8) - 1);
      }
      const delta = () => {
        const row = current(),
          base = rows().find((r) => r.effort === "medium");
        if (row?.score === undefined || base?.score === undefined) return "";
        if (row === base) return "medium 是比较基准，选择其他强度查看差值";
        const diff = (x?: number, y?: number, places = 2) =>
          x === undefined || y === undefined ? "-" : `${x > y ? "+" : ""}${(x - y).toFixed(places)}`;
        return `${row.effort} 比 medium  ${diff(row.score, base.score)} 分  ${diff(row.minutes, base.minutes)} 分钟  ${diff(row.cost, base.cost, 3)} 美元`;
      };
      const rate = (value: string) => (compact() ? value.replace(" tok/s", "t/s") : value);
      const metricWidth = (i: number) =>
        compact() ? [20, 16, width() - 36][i % 3] : Math.floor(width() / 3);
      return (
        <box flexDirection="column" width={width()}>
          <box flexDirection="row" justifyContent="space-between">
            <text fg={text().base}>
              <b>
                {detail()?.name} · {detail()?.harness}
              </b>
            </text>
            <Show when={!compact() && detail()?.released}>
              <text fg={text().muted}>发布 {detail()?.released}</text>
            </Show>
          </box>
          <Show
            when={current()}
            fallback={<text fg={text().muted}>强度分布 · {status() || "暂无记录"}</text>}
          >
            <box flexDirection="row" justifyContent="space-between" marginTop={space()}>
              <text fg={barAccent()}>
                <b>{taskLabel()}评测 · 每题均值</b>
              </text>
              <box flexDirection="row" gap={2}>
                <text fg={barAccent()}>
                  <b>强度分布{status() ? ` · ${status()}` : ""}</b>
                </text>
                <Option label="7 天" active={period() === "7d"} run={() => chooseWindow("7d")} />
                <Option label="24 小时" active={period() === "24h"} run={() => chooseWindow("24h")} />
              </box>
            </box>
            <box flexDirection="row">
              <text width={5} fg={text().muted}>
                关注
              </text>
              <text width={labelWidth()} fg={text().muted}>
                强度
              </text>
              <For each={taskColumns}>
                {(col) => (
                  <text width={cell()} fg={text().muted}>
                    {col}
                  </text>
                )}
              </For>
              <text fg={text().muted}>
                {" ".repeat(barWidth() + gutter)}已知占比{" ".repeat(countWidth() - 6)}请求数
              </text>
            </box>
            <For each={rows().slice(offset(), offset() + usageSize())}>
              {(row, i) => {
                const item = () => distribution().get(row.effort);
                const active = () => current() === row;
                const ink = () => (active() ? barAccent() : text().base);
                const share = () => {
                  const value = item()?.share;
                  return value === undefined ? "-" : `${numeric(value * 100, 1)}%`;
                };
                const select = () => selectRow(offset() + i());
                return (
                  <box
                    flexDirection="row"
                    backgroundColor={active() ? ctx.theme.background.raised.high : undefined}
                  >
                    <box
                      width={5}
                      onMouseUp={(e) => {
                        if (e.button === MouseButton.LEFT) {
                          select();
                          pin(row);
                        }
                      }}
                    >
                      <text fg={action()}>
                        {`${active() ? "›" : " "}${settings.pins.includes(row.key) ? "[x]" : "[ ]"}`}
                      </text>
                    </box>
                    <box
                      flexDirection="row"
                      onMouseUp={(e) => {
                        if (e.button === MouseButton.LEFT) select();
                      }}
                    >
                      <text width={labelWidth()} fg={ink()}>
                        {clip(row.effort, labelWidth())}
                      </text>
                      <For each={taskColumns}>
                        {(col) => {
                          const value = () => format(row, col);
                          return (
                            <text width={cell()} fg={value() === "-" ? text().muted : ink()}>
                              {value()}
                            </text>
                          );
                        }}
                      </For>
                      <text width={barWidth() + gutter} fg={barAccent()}>
                        {" ".repeat(gutter)}
                        {shareBar(item()?.share)}
                      </text>
                      <text fg={share() === "-" ? text().muted : ink()}>{share().padStart(8)}</text>
                      <text fg={item()?.requests === undefined ? text().muted : ink()}>
                        {(item()?.requests.toLocaleString("en-US") ?? "-").padStart(countWidth())}
                      </text>
                    </box>
                  </box>
                );
              }}
            </For>
            <Show when={pages() > 1}>
              <box flexDirection="row" gap={2}>
                <Show when={page() > 1}>
                  <Button label="k 上一页" run={actions.k} />
                </Show>
                <text fg={text().muted}>
                  {page()}/{pages()}
                </text>
                <Show when={page() < pages()}>
                  <Button label="j 下一页" run={actions.j} />
                </Show>
              </box>
            </Show>
            <Show when={current()}>
              {(base) => (
                <box
                  flexDirection={wide() ? "row" : "column"}
                  justifyContent="space-between"
                  marginTop={space()}
                >
                  <Show when={delta()}>
                    <text fg={text().base}>{delta()}</text>
                  </Show>
                  <text fg={text().muted}>
                    {base().score !== undefined ? sourceLabel(base()) : "该强度暂无评测"}
                  </text>
                </box>
              )}
            </Show>
          </Show>
          <box flexDirection="column" marginTop={space()}>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={barAccent()}>
                <b>运行性能 · 近 7 天 · 同模型同工具各强度共享</b>
              </text>
              <Show when={!compact()}>
                <text fg={text().muted}>AgentSpeed</text>
              </Show>
            </box>
            <Show when={performanceFailed()}>
              <text fg={text().muted}>性能刷新失败</text>
            </Show>
            <Show
              when={speed()?.metrics}
              fallback={
                <Show when={!performanceFailed()}>
                  <text fg={text().muted}>
                    {!performance().date ? "加载中…" : "暂无达标性能（需 1,000 次有效请求）"}
                  </text>
                </Show>
              }
            >
              {(metrics) => (
                <box flexDirection="row" flexWrap="wrap">
                  <For
                    each={[
                      `性能分 ${speed()?.displayScore}`,
                      `首字 ${metrics().wait}`,
                      `缓存命中 ${metrics().cache}`,
                      `工具成功率 ${metrics().success}`,
                      `输出 ${rate(metrics().output)}`,
                      `工具耗时 ${metrics().tool}`,
                      `有效请求 ${speed()?.requests?.toLocaleString("en-US")}`,
                      `思考 ${rate(metrics().reason)}`,
                      `调用 ${metrics().calls}`,
                    ]}
                  >
                    {(value, i) => (
                      <text width={metricWidth(i())} fg={text().base}>
                        {value.replace("—", "-")}
                      </text>
                    )}
                  </For>
                </box>
              )}
            </Show>
          </box>
        </box>
      );
    }
    return (
      <box flexDirection="column" paddingX={narrow ? 0 : 1} paddingBottom={1}>
        <Show when={!help()} fallback={<Help />}>
          <Show when={!detail()} fallback={<Details />}>
            <box flexDirection="row" justifyContent="space-between" flexWrap="wrap">
              <text fg={text().base}>
                <b>AgentBar · 模型总览 · {taskLabel()}</b>
                {`   ${count()} 组`}
                {error() ? `  ${error()}刷新失败` : ""}
              </text>
              <Button label="n 设置" run={actions.n} active={preferences()} />
            </box>
            <Controls />
            <Table />
            <Show when={current()}>
              {(r) => (
                <box flexDirection="column">
                  <text
                    fg={text().base}
                  >{`${r().name} · ${r().harness || "-"}${r().effort ? ` · ${r().effort}` : ""}   ${sourceLabel(r())}   发布 ${r().released || "-"}`}</text>
                  <text fg={text().muted}>性能、首字、TPS：同模型同 Harness 各强度汇总 · 近 7 天</text>
                </box>
              )}
            </Show>
          </Show>
          <Footer />
        </Show>
      </box>
    );
  }
  const runtime = () => settings.sidebarView === "runtime";
  function SidebarLine(props: { row?: Row }) {
    const cells = () => {
      const row = props.row;
      if (!row)
        return runtime() ? ["强度", "性能", "首字s", "TPS", "占比"] : ["强度", "智商", "分钟", "美元"];
      const share =
        runtime() && row.effort
          ? usageCache()["7d"]?.data?.rows.find((item) => sameGroup(item, row) && item.effort === row.effort)
              ?.share
          : undefined;
      return compact(row, runtime(), share);
    };
    const colors = () => {
      const [cyan, green, yellow, orange, purple] =
        ctx.themeMode === "light"
          ? ["#076678", "#79740e", "#b57614", "#af3a03", "#8f3f71"]
          : ["#83a598", "#b8bb26", "#fabd2f", "#fe8019", "#d3869b"];
      return runtime() ? [cyan, purple, yellow, green, orange] : [cyan, green, yellow, orange];
    };
    return (
      <box flexDirection="row" gap={1}>
        <For each={cells()}>
          {(value, i) => {
            const width = () => (runtime() ? [10, 4, 5, 3, 6] : [10, 6, 6, 7])[i()];
            const length = value.replace(/[^\x00-\x7f]/g, "  ").length;
            return (
              <text width={width()} fg={!props.row || value === "-" ? text().muted : colors()[i()]}>
                {i() ? " ".repeat(Math.max(0, width() - length)) + value : value}
              </text>
            );
          }}
        </For>
      </box>
    );
  }
  function Group(props: { rows: Row[] }) {
    return (
      <For each={props.rows}>
        {(row, i) => {
          const previous = () => props.rows[i() - 1];
          return (
            <box
              flexDirection="column"
              onMouseUp={(e) => {
                if (e.button === MouseButton.LEFT) {
                  e.stopPropagation();
                  open(row);
                }
              }}
            >
              <Show when={previous()?.model !== row.model || previous()?.harness !== row.harness}>
                <box flexDirection="row" flexWrap="wrap">
                  <text fg={text().base}>
                    <b>{row.name}</b>
                  </text>
                  <text fg={text().muted}>{` · ${row.harness || "未披露"}`}</text>
                </box>
              </Show>
              <SidebarLine row={row} />
            </box>
          );
        }}
      </For>
    );
  }
  function Sidebar() {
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
        <box flexDirection="row" justifyContent="space-between">
          <text fg={text().base}>
            <b>AgentBar</b>
          </text>
          <box flexDirection="row" gap={2}>
            <box
              onMouseUp={(event) => {
                if (event.button !== MouseButton.LEFT) return;
                event.stopPropagation();
                void save((draft) => {
                  draft.sidebarView = runtime() ? "tasks" : "runtime";
                });
              }}
            >
              <text fg={action()}>{runtime() ? "运行 ▾" : "任务 ▾"}</text>
            </box>
            <text fg={text().muted}>{runtime() ? "七天 ›" : `${taskLabel()} ›`}</text>
          </box>
        </box>
        <Show when={taskError() || !directory().length}>
          <text fg={taskError() ? text().feedback.error.base : text().muted}>
            {taskError() ? `${taskError()} 刷新失败` : "加载中…"}
          </text>
        </Show>
        <Show when={performanceFailed() || usageCache()["7d"]?.failed}>
          <text fg={text().feedback.error.base}>
            {[performanceFailed() ? "性能" : "", usageCache()["7d"]?.failed ? "强度" : ""]
              .filter(Boolean)
              .join("、")}
            刷新失败
          </text>
        </Show>
        <Show when={!settings.pins.some((key) => !key.startsWith("performance:"))}>
          <text fg={text().muted}>暂无关注</text>
        </Show>
        <Show when={followed().length}>
          <SidebarLine />
        </Show>
        <Group rows={followed()} />
      </box>
    );
  }
  ctx.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "codexbar.open",
        title: "AgentBar 模型总览",
        palette: true,
        slash: { name: "agentbar", aliases: ["codexbar"] },
        run: () => open(),
      },
    ],
  }));
  const dispose = ctx.ui.slot({ append: "sidebar.content", render: () => <Sidebar /> });
  void loadTasks(loadDates());
  void loadPerformance().then(() => {
    if (!disposed) void loadUsage("7d");
  });
  const timers = [
    setInterval(() => void loadTasks(), intervals.tasks),
    setInterval(loadDates, intervals.dates),
    setInterval(loadPerformance, intervals.performance),
    setInterval(() => void loadUsage("7d", true), intervals["7d"]),
  ];
  return () => {
    disposed = true;
    for (const timer of timers) clearInterval(timer);
    for (const request of requests.values()) request.abort();
    dispose();
  };
}

// OpenCode namespaces existing sidebar preferences by this ID.
export default Plugin.define({ id: "omo-codexbar", setup });
