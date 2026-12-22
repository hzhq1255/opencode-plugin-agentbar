import { expect, test } from "bun:test";
import {
  compact,
  compare,
  recordDiscovery,
  catalog,
  representatives,
  type Settings,
  matchesModel,
  numeric,
  parseArchive,
  parseBoard,
  parsePerformance,
  parseUsage,
  sidebar,
} from "./benchmark";

test("performance uses per-harness scores and request thresholds", () => {
  const part = (source: string, n: number, score: number | null) => ({
    source,
    stats: { n },
    pooled: {
      score,
      components: {
        S: { measure: 0.985 },
        U: { measure: 750 },
        L: { measure: 0 },
        R: null,
        T: { measure: 12.3 },
        N: { measure: 5 },
        H: { measure: 0.9 },
      },
    },
  });
  const data = {
    contract: "deng-perf-score/1",
    scope: "codex-cc-native-models-v3",
    period: "7d",
    referenceScore: 1000,
    enabled: true,
    asOf: "2026-12-22T07:33:00Z",
    models: [
      {
        id: "deepseek-flash",
        bySource: [
          part("codex", 1000, 1642.2),
          part("claudeCode", 2000, 2255.9),
          part("other", 999, 3000),
          part("missing", 1000, null),
        ],
      },
    ],
  };
  const { rows } = parsePerformance(data);
  expect(rows.map((r) => [r.harness, r.displayScore, r.requests])).toEqual([
    ["Codex", "1642.2", 1000],
    ["Claude Code", "2255.9", 2000],
  ]);
  expect(rows[0].metrics).toEqual({
    success: "98.5%",
    tool: "0.75s",
    wait: "0.00s",
    reason: "—",
    output: "12.3 tok/s",
    calls: "5.0 次/活跃分钟",
    cache: "90.0%",
  });
  expect(rows.filter((r) => matchesModel(r, "deepseek claude code"))).toEqual([rows[1]]);
  expect(sidebar(rows, { pins: [rows[1].key], latest: 0, discovered: [] }).pinned).toEqual([rows[1]]);
  expect(compare(rows[0], rows[1], 7, false)).toBeGreaterThan(0);
  expect(() => parsePerformance({ ...data, enabled: false })).toThrow();
  expect(() => parsePerformance({ ...data, period: "24h" })).toThrow();
});

test("usage groups requests per harness before search and separates unknowns", () => {
  const item = {
    model: "future",
    source: "opencode",
    effort: "off",
    requests: 2,
    origin: "test",
    evidence: "recorded",
  };
  const data = {
    contract: "deng-effort-usage/1",
    source: "all",
    window: "7d",
    asOf: "2026-12-22T07:00:00Z",
    items: [
      item,
      { ...item, evidence: "selected", requests: 1 },
      { ...item, effort: "new", requests: 1 },
      { ...item, evidence: "unknown", requests: 20 },
      { ...item, source: null },
      { ...item, source: "codex", effort: "unknown" },
    ],
  };
  const { rows } = parseUsage(data, "7d");
  expect(rows.filter((r) => matchesModel(r, "opencode off")).map((r) => [r.requests, r.share])).toEqual([
    [3, 0.75],
  ]);
  expect(rows.find((r) => r.effort === "new")?.share).toBe(0.25);
  expect(rows.find((r) => r.harness === "混合来源")?.requests).toBe(2);
  expect(rows.find((r) => r.harness === "Codex")?.known).toBe(0);
  expect(rows.filter((r) => r.effort === "未知").every((r) => r.share === undefined)).toBe(true);
  expect(() => parseUsage(data, "24h")).toThrow();
  expect(() => parseUsage({ ...data, items: [{ ...item, requests: -1 }] }, "7d")).toThrow();
});

test("archive pins are isolated by source and harness", () => {
  const point = { model: "claude-opus-5-5", effort: "medium", iq: 135, average_minutes: 3 };
  const archive = parseArchive({
    source_updated_at: "2026-10-01T23:00:27+08:00",
    points: ["codex", "dsh"].map((harness) => ({ ...point, harness })),
  });
  expect(archive.date).toBe("2026-10-01");
  expect(archive.rows[0].name).toBe("Claude Opus 5.5");
  expect(archive.rows[0].cost).toBeUndefined();
  const pins = ["claude-opus-5-5:medium", "archive:dsh:claude-opus-5-5:medium"];
  expect(sidebar(archive.rows, { pins, discovered: [], latest: 0 }).pinned).toEqual([archive.rows[1]]);
  expect(() => parseArchive({ points: [] })).toThrow();
});

const data = {
  protocol: "codex-four-weighted-150-v2",
  round_id: "round-20261221",
  full_cohort_frontiers: { composite: ["a"] },
  rows: [
    {
      id: "a",
      model: "astra",
      effort: "medium",
      score150: 125.54,
      chart_metrics: { end_to_end_minutes_per_task: 3.248, api_equivalent_usd_per_task: 0.3378585 },
    },
    {
      id: "b",
      model: "astra",
      effort: "persistent",
      score150: 126.83,
      chart_metrics: { end_to_end_minutes_per_task: 27.42, api_equivalent_usd_per_task: 5.3212 },
    },
    {
      id: "c",
      model: "future",
      effort: "new",
      score150: 110,
      chart_metrics: { api_equivalent_usd_per_task: null },
    },
  ],
};
const html = `<script data-mtr-payload>${JSON.stringify(data)}</script>
<script data-two-task-payload>{"model_names":{"astra":"GPT-6.3 Astra"}}</script>
<div data-cir-panel="total"><button data-cir-setting="astra:medium"><span class="cir-sr">Astra MEDIUM · 137.07 · 1.92刀 · 17.14分钟</span></button></table>`;
const { four, five } = parseBoard(html);

test("filter combines model fragments and exact effort labels", () => {
  expect(matchesModel({ ...four[0], effort: "high" }, "Astra high")).toBe(true);
  expect(matchesModel({ ...four[0], effort: "xhigh" }, "Astra high")).toBe(false);
  expect(matchesModel(four[0], "medium 6.3")).toBe(true);
});

test("keeps the official totals separate from per-task economics", () => {
  expect(four[0]).toMatchObject({
    name: "GPT-6.3 Astra",
    score: 125.54,
    cost: 0.3378585,
    minutes: 3.248,
    preferred: true,
  });
  expect(five[0]).toMatchObject({ score: 137.07, cost: 1.92, minutes: 17.14, preferred: false });
  expect(four[2].effort).toBe("new");
});
test("invalid source cannot replace a working board", () => {
  expect(() => parseBoard("")).toThrow();
  expect(() => parseBoard(html.replace("weighted-150-v2", "unknown"))).toThrow();
});
test("new models precede previous discoveries; pins preserve order and exclude duplicate suggestions", () => {
  const settings = { pins: ["astra:persistent", "astra:medium"], latest: 2, discovered: ["astra"] };
  recordDiscovery(four, settings, 100);
  expect(settings.discovered).toEqual(["future", "astra"]);
  expect(sidebar(four, settings)).toEqual({ pinned: [four[1], four[0]], latest: [four[2]] });
  expect(sidebar(four, { ...settings, latest: 0 }).latest).toEqual([]);
});
test("overview preserves previous discovery order and separates measured records", () => {
  const settings: Settings = { pins: [], latest: 4, discovered: ["astra"] };
  const usage = parseUsage(
    {
      contract: "deng-effort-usage/1",
      source: "all",
      window: "7d",
      asOf: "2026-12-22",
      items: ["astra", "gemini-4-neon", "claude-opus-5-5"].map((model, i) => ({
        model,
        source: "opencode",
        effort: "high",
        evidence: "recorded",
        origin: "test",
        requests: i + 1,
      })),
    },
    "7d",
  );
  const rows = catalog({ four, five, round: "test" }, [], usage.rows);
  recordDiscovery(rows, settings, 100);
  expect(settings.discovered).toEqual(["claude-opus-5-5", "gemini-4-neon", "future", "astra"]);
  const added = { ...rows.at(-1)!, harness: "Pi", key: "usage:pi:astra:high" };
  recordDiscovery([added, ...rows], settings, 200);
  expect(settings.firstSeen).toEqual({ "claude-opus-5-5": 100, "gemini-4-neon": 100, future: 100 });
  expect(representatives(rows, settings)).toHaveLength(4);
  settings.preferredHarness = "OpenCode";
  const selected = representatives(rows, settings).find((r) => r.model === "astra")!;
  expect(selected.harness).toBe("OpenCode");
  expect(selected.score).toBeUndefined();
  settings.pins = [selected.key];
  expect(sidebar(rows, settings).latest.some((r) => r.model === "astra")).toBe(false);
  expect(sidebar(rows, settings).pinned).toEqual([selected]);
  for (const reverse of [true, false]) expect(compare(selected, rows[0], 0, reverse)).toBeGreaterThan(0);
});
test("missing costs sort last in both directions and never appear free", () => {
  expect(numeric(four[2].cost, 2)).toBe("—");
  expect(numeric(0.003, 2)).toBe("<0.01");
  for (const reverse of [true, false])
    expect([...four].sort((a, b) => compare(a, b, 2, reverse)).at(-1)).toBe(four[2]);
});
test("compact columns fit the sidebar including persistent", () => {
  expect(compact(four[1])).toBe("persistent 126.8  27.4  5.32");
  expect(compact(four[0]).length).toBe(28);
});
