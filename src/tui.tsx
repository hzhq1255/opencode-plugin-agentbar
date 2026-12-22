/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode-ai/plugin/tui";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  columns,
  compact,
  compare,
  discover,
  numeric,
  parseBoard,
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
  const { dialog } = ctx.ui;
  const save = (change: (draft: Settings) => void) =>
    update(change).catch(() => {
      ctx.ui.toast.show({ message: "CodexBar 设置保存失败", variant: "error" });
    });
  let request: AbortController | undefined;
  async function load() {
    if (request) return;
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
  const tabs = ["全部", "已固定", "最新发现", "优选"];

  function open(query = "") {
    dialog.show(() => <Ranking query={query} />);
    dialog.set({ size: "xlarge", centered: true });
  }
  function Ranking(props: { query: string }) {
    const [tab, setTab] = createSignal(0);
    const [five, setFive] = createSignal(false);
    const [column, setColumn] = createSignal(0);
    const [reverse, setReverse] = createSignal(false);
    const [index, setIndex] = createSignal(0);
    const [detail, setDetail] = createSignal("");
    let previous = 0;
    const rows = createMemo(() => {
      const all = five() ? board().five : board().four;
      if (detail()) return all.filter((r) => r.model === detail());
      const filtered = all.filter((r) =>
        `${r.name} ${r.model} ${r.effort}`.toLowerCase().includes(props.query.toLowerCase()),
      );
      if (tab() === 1) return sidebar(filtered, settings).pinned;
      if (tab() === 2)
        return filtered.sort(
          (a, b) => settings.discovered.indexOf(a.model) - settings.discovered.indexOf(b.model),
        );
      return filtered
        .filter((r) => tab() !== 3 || r.preferred)
        .sort((a, b) => compare(a, b, column(), reverse()));
    });
    const selected = () => Math.max(0, Math.min(index(), rows().length - 1));
    const current = () => rows()[selected()];
    const page = Math.max(1, Math.min(14, ctx.renderer.height - 13));
    const offset = () => Math.floor(selected() / page) * page;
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
    function sort(step: number) {
      if (detail()) return;
      setTab(0);
      setIndex(0);
      setReverse(false);
      let next = (column() + step + columns.length) % columns.length;
      if (five() && next === 3) next += step;
      setColumn(next);
    }
    function switchTab() {
      setDetail("");
      setTab((tab() + 1) % (five() ? 3 : 4));
      setIndex(0);
    }
    async function search() {
      const text = await dialog.prompt({ title: "搜索模型或强度", value: props.query });
      open(text?.trim() ?? props.query);
    }
    const actions: Record<string, () => void> = {
      up: () => move(-1),
      down: () => move(1),
      left: () => sort(-1),
      right: () => sort(1),
      "shift+up": () => reorder(-1),
      "shift+down": () => reorder(1),
      space: () => pin(),
      return: () => inspect(),
      escape: back,
      tab: switchTab,
      s: () => {
        setReverse(!reverse());
        setIndex(0);
      },
      "/": search,
      n: () => {
        void save((draft) => {
          draft.latest = (draft.latest + 1) % 6;
        });
      },
      b: () => {
        if (board().five.length) {
          setFive(!five());
          setDetail("");
          setTab(0);
          setColumn(0);
          setIndex(0);
          setReverse(false);
        }
      },
    };
    ctx.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      commands: Object.entries(actions).map(([bind, run]) => ({ bind, run: () => run() })),
    }));
    const order = () => `${columns[column()]}${(column() === 0 || column() === 3) !== reverse() ? "↓" : "↑"}`;
    const title = () => (detail() ? current()?.name : `${tab() === 0 ? order() : ""} ${props.query}`);
    const delta = () => {
      const base = rows().find((r) => r.effort === "medium"),
        row = current();
      if (!base || !row || base === row) return "";
      const diff = (x?: number, y?: number) =>
        x === undefined || y === undefined ? "—" : `${x > y ? "+" : ""}${(x - y).toFixed(2)}`;
      return `相比 medium    智商 ${diff(row.score, base.score)}    分钟 ${diff(row.minutes, base.minutes)}    美元 ${diff(row.cost, base.cost)}`;
    };
    return (
      <box flexDirection="column" paddingX={2} paddingBottom={1}>
        <text>
          <b>
            CodexBar {five() ? "五题合计" : `四题 · 每题均值 ${date()}`} {title()}
          </b>{" "}
          {rows().length ? selected() + 1 : 0}/{rows().length} {failed() ? "刷新失败" : ""}
        </text>
        <Show when={!detail()}>
          <box flexDirection="row" gap={3}>
            <For each={tabs.slice(0, five() ? 3 : 4)}>
              {(name, i) => (
                <box
                  onMouseDown={() => {
                    setTab(i());
                    setIndex(0);
                  }}
                >
                  <text>{tab() === i() ? `● ${name}` : name}</text>
                </box>
              )}
            </For>
            <box onMouseDown={search}>
              <text>搜索</text>
            </box>
          </box>
        </Show>
        <text>
          {"      模型                 强度          智商    分钟     美元   " + (five() ? "" : "性价比")}
        </text>
        <For
          each={rows().slice(offset(), offset() + page)}
          fallback={<text>{board().four.length ? "暂无匹配档位" : status()}</text>}
        >
          {(row) => (
            <box
              flexDirection="row"
              onMouseDown={() => {
                setIndex(rows().indexOf(row));
                pin(row);
              }}
            >
              <text>{`${current() === row ? "›" : " "} ${settings.pins.includes(row.key) ? "[x]" : "[ ]"} ${row.name.padEnd(20)} ${row.effort.padEnd(10)} ${row.displayScore.padStart(6)} ${numeric(row.minutes, 2).padStart(7)} ${numeric(row.cost, 3).padStart(8)}   ${row.preferred ? "优选" : ""}`}</text>
            </box>
          )}
        </For>
        <Show when={detail() && delta()}>
          <text>{delta()}</text>
        </Show>
        <text>{`CodexRadar · 满分 150 · API 等价费用    已固定 ${settings.pins.length}    最新展示 ${settings.latest}`}</text>
        <box flexDirection="row" gap={3}>
          <box onMouseDown={() => inspect()}>
            <text>{detail() ? "返回" : "详情"}</text>
          </box>
          <box onMouseDown={() => pin()}>
            <text>{settings.pins.includes(current()?.key) ? "取消固定" : "固定"}</text>
          </box>
          <Show when={board().five.length}>
            <box onMouseDown={() => actions.b()}>
              <text>{five() ? "四题榜" : "五题榜"}</text>
            </box>
          </Show>
          <box onMouseDown={() => actions.n()}>
            <text>最新数量</text>
          </box>
        </box>
      </box>
    );
  }

  function Group(props: { rows: Row[] }) {
    return (
      <For each={props.rows}>
        {(row, i) => (
          <box flexDirection="column">
            <Show when={props.rows[i() - 1]?.model !== row.model}>
              <text>
                <b>{row.name}</b>
              </text>
            </Show>
            <text fg={row.preferred ? "#42bf84" : undefined}>{compact(row)}</text>
          </box>
        )}
      </For>
    );
  }
  function Sidebar() {
    const visible = createMemo(() => sidebar(board().four, settings));
    return (
      <box width="100%" flexDirection="column" paddingY={1} onMouseDown={() => open()}>
        <text>
          <b>CodexBar</b>
          {`    四题   ${date()}`}
        </text>
        <Show when={failed() || !board().four.length}>
          <text>{status()}</text>
        </Show>
        <Show when={visible().pinned.length || visible().latest.length}>
          <text>{"强度        智商  分钟  美元"}</text>
          <Group rows={visible().pinned} />
          <Show when={visible().latest.length}>
            <text>最新发现</text>
            <Group rows={visible().latest} />
          </Show>
        </Show>
        <text>{`全部模型  ${board().four.length} 档  ›`}</text>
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
    dispose();
  };
}

export default Plugin.define({ id: "omo-codexbar", setup });
