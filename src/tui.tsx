/** @jsxImportSource @opentui/solid */

import { Plugin } from "@opencode-ai/plugin/tui";
import { RGBA } from "@opentui/core";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createSignal, For, onCleanup, Show } from "solid-js";

const TREND_DATA_URL = "https://codexradar.com/data/intelligence-trends.json";
const FETCH_TIMEOUT = 20_000;
const IQ_TIE_TOLERANCE = 1.5;

type Config = {
  models: string[];
  efforts: string[];
  refreshInterval: number;
};

type ComboResult = {
  model: string;
  effort: string;
  iq: number;
  avgCost: number;
  avgMinutes: number;
};

type AggregatedResult = {
  iq: number;
  avgCost: number;
  avgMinutes: number;
  latestGradedAt?: string;
};

const DEFAULT_CONFIG: Config = {
  models: [
    "gpt-6-astra",
    "gpt-6.1-sol",
    "gpt-6-sol",
    "gpt-6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-luna",
  ],
  efforts: ["high", "xhigh", "max"],
  refreshInterval: 300,
};

// ── Config ───────────────────────────────────────────────
function readConfig(): Config {
  const dir = process.env.OPENCODE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".config", "opencode");
  for (const name of ["codexbar.json"]) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      return { ...DEFAULT_CONFIG, ...raw };
    } catch {}
  }
  return DEFAULT_CONFIG;
}

// ── Data Fetch ───────────────────────────────────────────
function finite(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return undefined;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export type TrendPoint = {
  model?: unknown;
  effort?: unknown;
  score?: unknown;
  started_at?: unknown;
  completed_at?: unknown;
};

/**
 * CodexRadar 2026-11 起将判分数据迁移到 intelligence-trends.json：
 * 按 `batches[].points[]`（model/effort/score/起止时间）发布，不再提供
 * 逐组合的 cost 字段。这里取每个 model|effort 在所有已完成批次中
 * 最新的一条（对齐旧 API“该组合最近一次判分”的语义）。
 */
export function extractTrendTable(data: any): Record<string, AggregatedResult> {
  const batches = Array.isArray(data?.batches) ? data.batches : [];
  const result: Record<string, AggregatedResult> = {};
  for (const batch of batches) {
    const points: TrendPoint[] = Array.isArray(batch?.points) ? batch.points : [];
    for (const point of points) {
      const iq = finite(point?.score);
      const model = typeof point?.model === "string" ? point.model : "";
      const effort = typeof point?.effort === "string" ? point.effort : "";
      if (iq === undefined || !model || !effort) continue;
      const completed = typeof point?.completed_at === "string"
        && Number.isFinite(Date.parse(point.completed_at))
        ? point.completed_at
        : undefined;
      let avgMinutes = 0;
      if (completed && typeof point?.started_at === "string"
        && Number.isFinite(Date.parse(point.started_at))) {
        const ms = Date.parse(completed) - Date.parse(point.started_at);
        if (Number.isFinite(ms) && ms > 0) avgMinutes = ms / 60_000;
      }
      const key = `${model}|${effort}`;
      const existing = result[key];
      const newer = completed !== undefined
        && (existing === undefined
          || existing.latestGradedAt === undefined
          || Date.parse(completed) > Date.parse(existing.latestGradedAt));
      if (existing === undefined || newer) {
        result[key] = {
          iq: Math.round(iq * 10) / 10,
          avgCost: 0,
          avgMinutes,
          latestGradedAt: completed ?? existing?.latestGradedAt,
        };
      }
    }
  }
  return result;
}

export function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "—";
  if (minutes >= 60) return `${(minutes / 60).toFixed(1)}h`;
  return `${minutes.toFixed(1)}m`;
}

export function latestTimestamp(results: AggregatedResult[]): string | undefined {
  let latest: string | undefined;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const result of results) {
    if (!result.latestGradedAt) continue;
    const time = Date.parse(result.latestGradedAt);
    if (Number.isFinite(time) && time > latestTime) {
      latest = result.latestGradedAt;
      latestTime = time;
    }
  }
  return latest;
}

export function formatDataTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).replaceAll("/", "-");
}

async function fetchTrendData(): Promise<any> {
  const res = await fetch(TREND_DATA_URL, {
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  if (!res.ok) throw new Error(`CodexRadar trends HTTP ${res.status}`);
  return res.json();
}

async function fetchTable(config: Config): Promise<Record<string, AggregatedResult>> {
  const table = extractTrendTable(await fetchTrendData());
  const wanted = new Set(
    config.models.flatMap((model) => config.efforts.map((effort) => `${model}|${effort}`)),
  );
  const result: Record<string, AggregatedResult> = {};
  for (const [key, value] of Object.entries(table)) {
    if (wanted.has(key)) result[key] = value;
  }
  if (Object.keys(result).length === 0) {
    throw new Error("No CodexRadar trend scores matched the configured models");
  }
  return result;
}

function rankResults(results: ComboResult[]): ComboResult[] {
  const byIQ = [...results].sort((a, b) => b.iq - a.iq);
  const ranked: ComboResult[] = [];
  for (let start = 0; start < byIQ.length;) {
    const anchorIQ = byIQ[start].iq;
    let end = start + 1;
    while (end < byIQ.length && anchorIQ - byIQ[end].iq <= IQ_TIE_TOLERANCE) end++;
    const group = byIQ.slice(start, end).sort((a, b) => {
      if (a.avgCost <= 0) return b.avgCost <= 0 ? b.iq - a.iq : 1;
      if (b.avgCost <= 0) return -1;
      return a.avgCost - b.avgCost || b.iq - a.iq;
    });
    ranked.push(...group);
    start = end;
  }
  return ranked;
}

// ── Colors ───────────────────────────────────────────────
const C = {
  header: RGBA.fromHex("#7aa2f7"),
  dim: RGBA.fromHex("#565f89"),
  good: RGBA.fromHex("#9ece6a"),
  mid: RGBA.fromHex("#e0af68"),
  bad: RGBA.fromHex("#f7768e"),
  bright: RGBA.fromHex("#c0caf8"),
  hiIQ: RGBA.fromHex("#7dcfff"),
};

function iqColor(iq: number): RGBA {
  if (iq >= 60) return C.good;
  if (iq >= 40) return C.mid;
  return C.bad;
}

function trendChar(curr: number, prev: number): { text: string; color: RGBA } {
  if (curr > prev + 1) return { text: "▲", color: C.good };
  if (curr < prev - 1) return { text: "▼", color: C.bad };
  return { text: "─", color: C.dim };
}

// ── Plugin ───────────────────────────────────────────────
async function setup(ctx) {
  const fg = RGBA.defaultForeground();
  const config = readConfig();
  let prevIQs: Record<string, number> = {};

  function Sidebar() {
    const [results, setResults] = createSignal<ComboResult[]>([]);
    const [lastUpdate, setLastUpdate] = createSignal<string>("");
    const [dataTime, setDataTime] = createSignal<string>("");
    const [failed, setFailed] = createSignal(false);
    const [tick, setTick] = createSignal(0);

    const load = async () => {
      try {
        const agg = await fetchTable(config);
        const combos: ComboResult[] = [];
        for (const model of config.models) {
          for (const effort of config.efforts) {
            const k = `${model}|${effort}`;
            const d = agg[k];
            if (!d) continue;
            combos.push({
              model,
              effort,
              iq: d.iq,
              avgCost: d.avgCost,
              avgMinutes: d.avgMinutes,
            });
          }
        }
        const ranked = rankResults(combos);
        const newPrev: Record<string, number> = {};
        for (const c of results()) newPrev[`${c.model}|${c.effort}`] = c.iq;
        prevIQs = newPrev;
        setResults(ranked);
        const latest = latestTimestamp(Object.values(agg));
        setDataTime(latest ? formatDataTime(latest) : "");
        setFailed(false);
        setLastUpdate(new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }));
      } catch {
        setFailed(true);
      }
    };

    void load();
    const refreshMs = (config.refreshInterval ?? 300) * 1000;
    const dataTimer = setInterval(load, refreshMs);
    const animTimer = setInterval(() => setTick((v) => v + 1), 1000);
    onCleanup(() => { clearInterval(dataTimer); clearInterval(animTimer); });

    // find best IQ for highlighting
    const bestIQ = () => results().reduce((best, result) => Math.max(best, result.iq), 0);

    // 标签列宽度按实际最长标签计算，避免新模型名超出固定宽度导致 IQ 列错位
    const labelWidth = () =>
      Math.max(10, ...results().map((r) => `${shortModel(r.model)} ${r.effort}`.length));
    // 新数据源（intelligence-trends）暂无 cost 字段；只有存在成本数据时才渲染 $ 列
    const hasCost = () => results().some((r) => r.avgCost > 0);

    return (
      <box width="100%" flexDirection="column" paddingTop={1} paddingBottom={1} paddingLeft={1} paddingRight={1}>
        <text fg={C.header}>CodexBar</text>
        <Show when={lastUpdate()}>
          <text fg={C.dim}>
            {dataTime() ? `最新判分 ${dataTime()} · 刷新 ${lastUpdate()}` : `刷新 ${lastUpdate()}`}
          </text>
        </Show>
        <Show
          when={results().length > 0}
          fallback={<text fg={C.dim}>{failed() ? "⚠ 获取失败，将重试" : "加载中…"}</text>}
        >
          <text fg={C.dim}>
            {`${"model/eff".padEnd(labelWidth())}${"IQ".padStart(6)}${hasCost() ? ` ${"$".padStart(7)}` : ""} ${"time".padStart(7)}`}
          </text>
          <For each={results()}>
            {(r) => {
              const key = `${r.model}|${r.effort}`;
              const prev = prevIQs[key] ?? r.iq;
              const trend = () => trendChar(r.iq, prev);
              const isTop = r.iq >= bestIQ() && r.iq > 0;
              const label = `${shortModel(r.model)} ${r.effort}`;
              const costStr = r.avgCost > 0 ? `$${r.avgCost.toFixed(2)}` : "—";
              const durationStr = formatDuration(r.avgMinutes);
              const line = hasCost()
                ? `${label.padEnd(labelWidth())}${r.iq.toFixed(1).padStart(6)} ${costStr.padStart(7)} ${durationStr.padStart(7)}`
                : `${label.padEnd(labelWidth())}${r.iq.toFixed(1).padStart(6)} ${durationStr.padStart(7)}`;
              const nameColor = isTop ? fg : C.dim;
              return (
                <box width="100%" flexDirection="row">
                  <text fg={nameColor}>{line}</text>
                  <text fg={trend().color}> {trend().text}</text>
                </box>
              );
            }}
          </For>
        </Show>
      </box>
    );
  }

  const disposeSidebar = ctx.ui.slot({
    append: "sidebar.content",
    render: () => <Sidebar />,
  });

  return () => {
    try { disposeSidebar?.(); } catch {}
  };
}

export function shortModel(m: string): string {
  return m.replace(/^gpt-/, "").replace(/^deepseek-/, "ds-");
}
function pad(s: string, w: number): string {
  return s.length >= w ? s.slice(0, w) : s + " ".repeat(w - s.length);
}

export default Plugin.define({ id: "omo-codexbar", setup });
