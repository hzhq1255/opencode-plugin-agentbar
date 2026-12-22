import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  compact,
  compare,
  releaseDates,
  parseGemini,
  representatives,
  type Settings,
  matchesModel,
  numeric,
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
  expect(sidebar(rows, { pins: [rows[1].key], latest: 0 }).pinned).toEqual([rows[1]]);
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
<div data-cir-panel="total">五题总分 /150<button data-cir-setting="astra:medium"><span class="cir-sr">Astra MEDIUM · 137.07 · 1.92刀 · 17.14分钟</span></button></table>`;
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
  expect(five[0]).toMatchObject({
    score: 137.07,
    cost: 1.92 / 5,
    minutes: 17.14 / 5,
    preferred: false,
    harness: "Codex",
    key: four[0].key,
  });
  expect(parseBoard(html.replace("五题总分", "四题总分")).five).toHaveLength(0);
  expect(four[2].effort).toBe("new");
});
test("invalid source cannot replace a working board", () => {
  expect(() => parseBoard("")).toThrow();
  expect(() => parseBoard(html.replace("weighted-150-v2", "unknown"))).toThrow();
});
test("latest orders by release, breaks ties by id and skips unknown and pinned combinations", () => {
  const settings = { pins: ["astra:persistent", "astra:medium"], latest: 2 };
  const rows = four.map((r) => ({ ...r, released: "2026-12-03" }));
  const other = (model: string, released?: string) => ({
    ...four[0],
    model,
    key: model + ":medium",
    released,
  });
  const list = [
    other("missing"),
    other("old", "2026-12-01"),
    other("z", "2026-12-02"),
    other("a", "2026-12-02"),
    ...rows,
  ];
  expect(sidebar(list, settings)).toEqual({ pinned: [rows[1], rows[0]], latest: [rows[2], list[3]] });
  expect(sidebar(list, { ...settings, latest: 5 }).latest).toHaveLength(4);
  expect(sidebar(list, { ...settings, latest: 0 }).latest).toEqual([]);
});
test("latest vendor keeps the representative when only another effort is pinned", () => {
  const medium = { ...four[0], model: "gpt-6.3-astra", key: "gpt-6.3-astra:medium", released: "2026-12-11" };
  const high = { ...medium, key: "gpt-6.3-astra:high", effort: "high" };
  const google = { ...medium, key: "gemini-helium:medium", model: "gemini-helium", released: "2026-12-18" };
  const rows = [google, high, medium];
  const settings = { pins: [high.key], latest: 1 };
  expect(sidebar(rows, settings).latest).toEqual([google]);
  expect(sidebar(rows, { ...settings, latestVendor: "OpenAI" })).toEqual({
    latest: [medium],
    pinned: [high],
  });
});
test("release dates exclude reseller dates, impossible days and upcoming models", () => {
  const dates = releaseDates(
    {
      google: {
        models: {
          a: { id: "gemini-helium", release_date: "2026-12-18" },
          b: { id: "gemini-next", release_date: "2026-12-24" },
          c: { id: "gemini-bad", release_date: "2026-02-30" },
        },
      },
      opencode: { models: { a: { id: "gemini-helium", release_date: "2026-12-19" } } },
    },
    "2026-12-22",
  );
  expect([...dates]).toEqual([["gemini-helium", "2026-12-18"]]);
});
test("performance pins do not hide task scores", () => {
  const settings: Settings = { pins: ["performance:codex:astra"], latest: 4 };
  const row = { ...four[0], released: "2026-12-01" };
  expect(sidebar([row], settings)).toEqual({ pinned: [], latest: [row] });
  settings.preferredHarness = "Pi";
  const added = { ...four[1], harness: "Pi" };
  expect(representatives([...four, added], settings)).toContain(added);
});
const tasks = ["pelican", "pompeii", "combined", "candy"].map((id) => ({ id }));
const raw = JSON.stringify({
  schema: 1,
  round: { id: "a", state: "complete", score_max: 150 },
  tasks,
  catalog: { harness: "Antigravity CLI" },
  models: [{ id: "gemini-4-neon", variants: [{ id: "n", effort: "medium", score: 137.4 }] }],
});
const metrics = {
  schema: "gemini-iq-metrics/1",
  round_id: "a",
  score_source_sha256: createHash("sha256").update(raw).digest("hex"),
  items: tasks.map(({ id }, i) => ({
    variant_id: "n",
    task_id: id,
    duration_seconds: 60 * (i + 1),
    api_equivalent_usd: 0.5,
  })),
};
test("Gemini four-task averages require complete per-field measurements", () => {
  expect(parseGemini(raw, metrics)[0]).toMatchObject({
    score: 137.4,
    minutes: 2.5,
    cost: 0.5,
    harness: "Antigravity CLI",
  });
  const items = metrics.items.map((t, i) => (i ? t : { ...t, duration_seconds: 0 }));
  expect(parseGemini(raw, { ...metrics, items })[0]).toMatchObject({ minutes: undefined, cost: 0.5 });
});
test("Gemini five uses the published score and means of five matching measurements", () => {
  const extra = {
    schema: 1,
    formal: true,
    parent: "a",
    fourScoreSha256: metrics.score_source_sha256,
    weights: { nailong: 90 },
    progress: { total: 1, graded: 1 },
    rows: [{ model: "gemini-4-neon", effort: "medium", total: 142, nailong: { seconds: 300, usd: 1 } }],
  };
  expect(parseGemini(raw, metrics, extra)[0]).toMatchObject({
    score: 142,
    minutes: 3,
    cost: 0.6,
    key: parseGemini(raw, metrics)[0].key,
  });
  for (const change of [
    { formal: false },
    { parent: "b" },
    { fourScoreSha256: "wrong" },
    { progress: { total: 1, graded: 0 } },
  ])
    expect(() => parseGemini(raw, metrics, { ...extra, ...change })).toThrow();
});
test("Gemini refuses stale metrics even with a matching round id", () => {
  expect(() => parseGemini(raw + " ", metrics)).toThrow();
  expect(() => parseGemini(raw, { ...metrics, round_id: "b" })).toThrow();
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
