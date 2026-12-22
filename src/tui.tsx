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
  discover,
  matchesModel,
  numeric,
  parseBoard,
  parseArchive,
  sidebar,
  type Board,
  type Row,
  type Settings,
} from "./benchmark.js";

function refreshInterval() {
  const dir = process.env.OPENCODE_CONFIG_DIR || join(homedir(), ".config", "opencode");
  try {
    const { refreshInterval } = JSON.parse(readFileSync(join(dir, "codexbar.json"), "utf8"));
    if (Number.isFinite(refreshInterval) && refreshInterval > 0) return refreshInterval * 1000;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.warn("CodexBar: 无法读取刷新间隔，使用 300 秒");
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
      ctx.ui.toast.show({ message: "CodexBar 设置保存失败", variant: "error" });
    });
  let archiveRequest: AbortController | undefined;
  async function loadArchive() {
    if (archiveRequest) return;
    archiveRequest = new AbortController();
    const timer = setTimeout(() => archiveRequest?.abort(), 20000);
    try {
      const result = await fetch("https://codexradar.com/data/intelligence-efficiency.json", {
        signal: archiveRequest.signal,
      });
      if (!result.ok) throw new Error(String(result.status));
      setArchive(parseArchive(await result.json()));
      setArchiveFailed(false);
    } catch {
      setArchiveFailed(true);
    } finally {
      clearTimeout(timer);
      archiveRequest = undefined;
    }
  }
  let request: AbortController | undefined;
  async function load() {
    if (request) return;
    void loadArchive();
    request = new AbortController();
    const timer = setTimeout(() => request?.abort(), 20000);
    try {
      const response = await fetch("https://codexradar.com/", { signal: request.signal });
      if (!response.ok) throw new Error(String(response.status));
      const next = parseBoard(await response.text());
      setBoard(next);
      setFailed(false);
      if (next.four.some((r) => !settings.discovered.includes(r.model))) {
        await save((draft) => {
          draft.discovered = discover(next.four, draft.discovered);
        });
      }
    } catch {
      setFailed(true);
    } finally {
      clearTimeout(timer);
      request = undefined;
    }
  }
  const status = () => (failed() ? "刷新失败" : "加载中…");
  const date = () => board().round.replace(/^.*(\d{4})(\d{2})(\d{2})$/, "$2/$3");
  const tabs = ["全部", "固定", "最新", "性价比优选"];

  type Source = "four" | "five" | "archive";
  function open() {
    dialog.show(() => <Ranking />);
    dialog.set({ size: "xlarge", centered: true });
  }
  function Ranking() {
    const [tab, setTab] = createSignal(0);
    const [source, setSource] = createSignal<Source>("four");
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
    const all = () => (historical() ? archive().rows : source() === "five" ? board().five : board().four);
    const sections = createMemo(() => sidebar(all(), settings));
    const sources = () =>
      (["four", "five", "archive"] as Source[]).filter((s) => s !== "five" || board().five.length);
    const groups = () => historical() ? [0, 1] : source() === "five" ? [0, 2, 1] : [0, 2, 1, 3];
    const error = () => (historical() ? archiveFailed() : failed());
    const [column, setColumn] = createSignal(0);
    const [reverse, setReverse] = createSignal(false);
    const [index, setIndex] = createSignal(0);
    const [detail, setDetail] = createSignal("");
    let previous = 0;
    const rows = createMemo(() => {
      if (detail()) return all().filter((r) => r.model === detail());
      if (tab() === 1) return sections().pinned.filter((r) => matchesModel(r, query()));
      if (tab() === 2)
        return sections().latest.flatMap(({ model }) =>
          all().filter((r) => r.model === model && matchesModel(r, query())),
        );
      const filtered = all().filter((r) => matchesModel(r, query()));
      return filtered
        .filter((r) => tab() !== 3 || r.preferred)
        .sort((a, b) => compare(a, b, column(), reverse()));
    });
    const selected = () => Math.max(0, Math.min(index(), rows().length - 1));
    const current = () => rows()[selected()];
    const page = Math.max(1, Math.min(14, ctx.renderer.height - 16));
    const offset = () => Math.floor(selected() / page) * page;
    function turnPage(direction: -1 | 1) {
      const target = offset() + direction * page;
      if (target >= 0 && target < rows().length) setIndex(target);
    }
    function move(step: number) {
      setIndex(Math.max(0, Math.min(rows().length - 1, selected() + step)));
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
      setSource(next);
      setDetail("");
      setTab(0);
      setColumn(0);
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
      let next = (column() + step + columns.length) % columns.length;
      if (source() !== "four" && next === 3) next += step;
      setColumn(next);
    }
    function switchTab() {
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
      left: () => sort(-1),
      right: () => sort(1),
      "shift+up": () => reorder(-1),
      "shift+down": () => reorder(1),
      space: () => pin(),
      return: () => inspect(),
      escape: () => (preferences() ? setPreferences(false) : back()),
      tab: switchTab,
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
    const order = () => `${columns[column()]}${(column() === 0 || column() === 3) !== reverse() ? "↓" : "↑"}`;
    const title = () => (detail() ? current()?.name : "");
    const labels = { four: "四题 · 每题均值", five: "五题 · 合计", archive: "多厂商 · 历史" };
    const basis = () =>
      historical() ? `${archive().date} · 历史均值` : source() === "five" ? "五题总分" : date();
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
      const placeholder = () => (help() ? "搜索命令或按键" : "搜索模型或强度");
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
    const keyNames: Record<string, string> = { return: "enter", escape: "esc", pageup: "pgup", pagedown: "pgdn" };
    const helpRows = createMemo(() => {
      const items: { name: string; keys: string[] }[] = [];
      function group(title: string, entries: [string, string[]][]) {
        const found = entries.filter(([name, keys]) =>
          matches([title, name, ...keys, ...keys.map((k) => keyNames[k])].join(" ")),
        );
        if (found.length)
          items.push({ name: title, keys: [] }, ...found.map(([name, keys]) => ({ name, keys })));
      }
      group("导航", [
        ["上一档 / 下一档", ["up", "down"]],
        ["上一页 / 下一页", ["pageup", "pagedown"]],
        [detail() ? "返回榜单" : "查看模型详情", ["return"]],
        ["切换分组", ["tab"]],
        ["切换榜单", ["b"]],
        ["返回", ["escape", "?"]],
      ]);
      group("搜索与排序", [
        ["搜索模型或强度", ["/"]],
        ["切换排序列", ["left", "right"]],
        ["反转排序", ["s"]],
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
              <b>CodexBar · 快捷键</b>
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
              <Show when={current()}>
                <Show when={!detail()}>
                  <Command icon="↵" label="对比强度" run={actions.return} />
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
          <Show when={!editing() && rows().length > page}>
            <box flexDirection="row" gap={2}>
              <Show when={offset() > 0}>
                <Command icon={keyNames.pageup} label="上一页" run={actions.pageup} />
              </Show>
              <text fg={text().muted}>{`${offset() / page + 1}/${Math.ceil(rows().length / page)}`}</text>
              <Show when={offset() + page < rows().length}>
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
                CodexBar · {basis()} {title()}
              </b>
              {`   ${rows().length} 档`}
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
              <Button label="完成" run={() => setPreferences(false)} />
            </box>
          </Show>
          <box flexDirection="row" gap={3} flexWrap="wrap">
            <text fg={text().muted}>榜单</text>
            <For each={sources()}>
              {(s) => <Option label={labels[s]} active={source() === s} run={() => selectSource(s)} />}
            </For>
          </box>
          <Show when={!detail()}>
            <box flexDirection="row" gap={3} flexWrap="wrap">
              <text fg={text().muted}>视图</text>
              <For each={groups()}>
                {(id) => (
                  <Option
                    label={
                      id === 1
                        ? `${tabs[id]} ${sections().pinned.length} 档`
                        : id === 2
                          ? `${tabs[id]} ${sections().latest.length} 个`
                          : tabs[id]
                    }
                    active={tab() === id}
                    run={() => {
                      setTab(id);
                      setIndex(0);
                    }}
                  />
                )}
              </For>
            </box>
            <Filter />
          </Show>
          <box flexDirection="row">
            <text fg={text().muted}>{" 固定 "}</text>
            <For each={source() === "four" ? [4, 5, 0, 1, 2, 3] : [4, 5, 0, 1, 2]}>
              {(col, i) => (
                <box
                  width={[23, 11, 11, 8, 11, 9][i()]}
                  onMouseUp={(e) => {
                    if (e.button === MouseButton.LEFT) sortBy(col);
                  }}
                >
                  <text fg={text().muted}>
                    {col === 0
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
              <text fg={text().base}>{all().length ? "暂无匹配档位" : error() ? "刷新失败" : "加载中…"}</text>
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
                  <text
                    fg={current() === row ? action() : text().base}
                  >{`${(row.name.length > 22 ? row.name.slice(0, 21) + "…" : row.name).padEnd(22)} ${row.effort.padEnd(10)} ${row.displayScore.padStart(8)}   ${numeric(row.minutes, 2).padStart(7)} ${numeric(row.cost, 3).padStart(8)}`}</text>
                </box>
                <Show when={row.preferred}>
                  <text fg={text().feedback.success.base}>{"   优选"}</text>
                </Show>
              </box>
            )}
          </For>
          <Show when={detail() && delta()}>
            <text fg={text().base}>{delta()}</text>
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
            <Show when={props.rows[i() - 1]?.model !== row.model}>
              <text fg={text().base}>
                <b>{row.name}</b>
              </text>
            </Show>
            <text fg={row.preferred ? text().feedback.success.base : text().base}>{compact(row)}</text>
          </box>
        )}
      </For>
    );
  }
  function Sidebar() {
    const visible = createMemo(() => sidebar(board().four, settings));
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
            <b>CodexBar</b>
          </text>
          <text fg={text().muted}>{`    四题   ${date()}`}</text>
        </box>
        <Show when={failed() || !board().four.length}>
          <text fg={failed() ? text().feedback.error.base : text().muted}>{status()}</text>
        </Show>
        <Show when={visible().pinned.length || visible().latest.length}>
          <text fg={text().muted}>{"强度        智商  分钟  美元"}</text>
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
        <text fg={action()}>{`四题 ${board().four.length} 档 · 多厂商历史 ${archive().rows.length} ›`}</text>
      </box>
    );
  }
  ctx.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "codexbar.open",
        title: "CodexBar 模型跑分",
        palette: true,
        slash: { name: "codexbar" },
        run: () => open(),
      },
    ],
  }));
  const dispose = ctx.ui.slot({ append: "sidebar.content", render: () => <Sidebar /> });
  void load();
  const interval = setInterval(load, refreshInterval());
  return () => {
    clearInterval(interval);
    request?.abort();
    archiveRequest?.abort();
    dispose();
  };
}

export default Plugin.define({ id: "omo-codexbar", setup });
