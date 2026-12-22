export type Row = {
  key: string;
  model: string;
  name: string;
  effort: string;
  score?: number;
  kind?: "four" | "five" | "performance" | "usage";
  displayScore: string;
  minutes?: number;
  cost?: number;
  preferred: boolean;
  harness?: string;
  requests?: number;
  metrics?: ReturnType<typeof performanceMetrics>;
};

export type Board = { round: string; four: Row[]; five: Row[] };
export type Settings = {
  pins: string[];
  discovered: string[];
  latest: number;
  firstSeen?: Record<string, number>;
  preferredHarness?: string;
};

function metric(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function label(value: unknown) {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim() : "";
}

function modelName(model: string) {
  const brands: Record<string, string> = {
    gpt: "GPT",
    glm: "GLM",
    deepseek: "DeepSeek",
    dsh: "DSH",
    hy4: "HY4",
  };
  return model
    .replace(/^claude-([a-z]+)-(\d+)-(\d+)$/, "claude-$1-$2.$3")
    .split("-")
    .map((word) => brands[word] ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
    .replace(/^GPT (\d)/, "GPT-$1");
}

export function parseArchive(data: { source_updated_at?: string; points?: Record<string, unknown>[] }) {
  const date = data?.source_updated_at?.slice(0, 10);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(data.points))
    throw new Error("历史榜格式异常");
  const rows: Row[] = [];
  for (const point of data.points) {
    const id = label(point.model),
      harness = label(point.harness),
      effort = label(point.effort);
    const score = metric(point.iq);
    if (!id || !harness || !effort || score === undefined || score > 150) continue;
    const model = `archive:${harness}:${id}`;
    rows.push({
      model,
      key: `${model}:${effort}`,
      name: modelName(id),
      harness: harnessName(harness),
      effort,
      score,
      displayScore: score.toFixed(2),
      minutes: metric(point.average_minutes),
      cost: metric(point.average_price_usd),
      preferred: false,
    });
  }
  if (!rows.length) throw new Error("历史榜为空");
  return { date, rows };
}

function harnessName(id: string) {
  const names: Record<string, string> = {
    codex: "Codex",
    claudeCode: "Claude Code",
    opencode: "OpenCode",
    dsh: "DSH",
    claudeDesktop: "Claude Desktop",
    omp: "oh-my-pi",
    pi: "Pi",
  };
  return names[id] ?? id;
}

export const performanceUrl =
  "https://speed-api.codexradar.com/api/agent-speed/public/perf-scores?source=all&period=7d&scope=codex-cc-native-models-v3";

type Components = Partial<Record<"S" | "U" | "L" | "N" | "H" | "T" | "R", { measure: number | null } | null>>;
function performanceMetrics(parts: Components = {}) {
  function value(key: keyof Components, scale: number, unit: string, places = 1) {
    const n = metric(parts[key]?.measure);
    return n === undefined ? "—" : (n * scale).toFixed(places) + unit;
  }
  return {
    success: value("S", 100, "%"),
    tool: value("U", 0.001, "s", 2),
    wait: value("L", 0.001, "s", 2),
    calls: value("N", 1, " 次/活跃分钟"),
    cache: value("H", 100, "%"),
    output: value("T", 1, " tok/s"),
    reason: value("R", 1, " tok/s"),
  };
}

export function parsePerformance(data: {
  contract: string;
  scope: string;
  period: string;
  referenceScore: number;
  enabled: boolean;
  asOf: string;
  models: {
    id: string;
    bySource: {
      source: string;
      stats?: { n: number };
      pooled?: { score: number | null; components?: Components };
    }[];
  }[];
}) {
  if (
    data?.contract !== "deng-perf-score/1" ||
    data.scope !== "codex-cc-native-models-v3" ||
    data.period !== "7d" ||
    data.referenceScore !== 1000 ||
    data.enabled !== true ||
    !Number.isFinite(Date.parse(data.asOf)) ||
    !Array.isArray(data.models)
  )
    throw new Error("AgentSpeed 数据不可用");
  const rows: Row[] = [];
  for (const model of data.models) {
    const id = label(model.id);
    if (!id || !Array.isArray(model.bySource)) throw new Error("AgentSpeed 模型格式异常");
    for (const part of model.bySource) {
      const source = label(part.source),
        requests = metric(part.stats?.n),
        score = metric(part.pooled?.score);
      if (!source || requests === undefined || requests < 1000 || score === undefined) continue;
      rows.push({
        key: `performance:${source}:${id}`,
        model: id,
        name: modelName(id),
        harness: harnessName(source),
        effort: "",
        requests,
        score,
        displayScore: score.toFixed(1),
        metrics: performanceMetrics(part.pooled?.components),
        preferred: false,
      });
    }
  }
  return { date: new Date(data.asOf).toISOString().slice(0, 16).replace("T", " ") + " UTC", rows };
}

export type UsageWindow = "7d" | "24h";
type UsageItem = {
  model: string;
  source: string | null;
  effort: string;
  evidence: string;
  origin: string;
  requests: number;
};
export function parseUsage(
  data: { contract: string; source: string; window: string; asOf: string; items: UsageItem[] },
  period: UsageWindow,
) {
  if (
    data?.contract !== "deng-effort-usage/1" ||
    data.source !== "all" ||
    data.window !== period ||
    !Number.isFinite(Date.parse(data.asOf)) ||
    !Array.isArray(data.items)
  )
    throw new Error("推理强度数据不可用");
  const groups = new Map<
    string,
    { model: string; source: string; harness: string; known: number; counts: Map<string, number> }
  >();
  for (const item of data.items) {
    const model = label(item.model),
      source = label(item.source);
    if (!model || !Number.isSafeInteger(item.requests) || item.requests < 0)
      throw new Error("强度请求数异常");
    const key = JSON.stringify([model, source]);
    const group = groups.get(key) ?? {
      model,
      source,
      harness: source ? harnessName(source) : "混合来源",
      known: 0,
      counts: new Map<string, number>(),
    };
    const effort = item.evidence === "unknown" || item.effort === "unknown" ? "" : label(item.effort);
    if (effort) group.known += item.requests;
    group.counts.set(effort, (group.counts.get(effort) ?? 0) + item.requests);
    groups.set(key, group);
  }
  const rows = [...groups.values()]
    .sort((a, b) => b.known - a.known)
    .flatMap(({ model, source, harness, known, counts }) =>
      [...counts]
        .sort(([a, x], [b, y]) => Number(!a) - Number(!b) || y - x)
        .map(([effort, requests]) => ({
          model,
          source,
          name: modelName(model),
          harness,
          effort: effort || "未知",
          requests,
          known,
          share: effort && known ? requests / known : undefined,
        })),
    );
  return { date: new Date(data.asOf).toISOString().slice(0, 16).replace("T", " ") + " UTC", rows };
}

export function parseBoard(html: string): Board {
  const payload = (name: string) => {
    const match = html.match(
      new RegExp(`<script\\b[^>]*\\bdata-${name}-payload\\b[^>]*>([\\s\\S]*?)</script>`, "i"),
    );
    return match && JSON.parse(match[1]);
  };
  const data = payload("mtr");
  if (data?.protocol !== "codex-four-weighted-150-v2" || !Array.isArray(data.rows) || !data.round_id) {
    throw new Error("无法识别四题榜");
  }
  const names = payload("two-task")?.model_names ?? {};
  const preferred = new Set(data.full_cohort_frontiers?.composite ?? []);
  const four: Row[] = [];
  for (const item of data.rows) {
    const model = label(item?.model),
      effort = label(item?.effort);
    const score = metric(item?.score150);
    if (!model || !effort || score === undefined || score > 150) continue;
    const metrics = item.chart_metrics;
    four.push({
      key: `${model}:${effort}`,
      model,
      effort,
      name: label(names[model]) || model,
      score,
      displayScore: /^\d{1,3}\.\d{2}$/.test(item.score150_display) ? item.score150_display : score.toFixed(2),
      minutes: metric(metrics?.end_to_end_minutes_per_task),
      cost: metric(metrics?.api_equivalent_usd_per_task),
      preferred: preferred.has(item.id),
    });
  }
  if (!four.length) throw new Error("四题榜为空");

  // The official five-task table publishes totals and a different score weighting.
  const panel = html.split('data-cir-panel="total"')[1]?.split("</table>")[0] ?? "";
  const five: Row[] = [];
  for (const cell of panel.matchAll(/data-cir-setting="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)) {
    const match = cell[2].match(/class="cir-sr">([^<]+?) · ([\d.]+) · ([\d.]+)刀 · ([\d.]+)分钟</);
    const sep = cell[1].lastIndexOf(":");
    if (!match || sep < 1) continue;
    const model = label(cell[1].slice(0, sep)),
      effort = label(cell[1].slice(sep + 1));
    const score = metric(Number(match[2]));
    if (!effort || score === undefined || score > 150) continue;
    five.push({
      model,
      effort,
      key: `${model}:${effort}`,
      name: label(names[model]) || model,
      score,
      displayScore: score.toFixed(2),
      cost: metric(Number(match[3])),
      minutes: metric(Number(match[4])),
      preferred: false,
    });
  }
  return { round: label(data.round_id), four, five };
}

export function vendor(model: string) {
  const family = model.split("-")[0];
  const brands: Record<string, string> = {
    gpt: "OpenAI",
    claude: "Anthropic",
    gemini: "Google",
    deepseek: "DeepSeek",
    grok: "xAI",
    glm: "Z.ai",
    kimi: "Moonshot",
    mimo: "Xiaomi",
    minimax: "MiniMax",
    hy4: "Tencent",
  };
  return family.startsWith("qwen") ? "Alibaba" : (brands[family] ?? "其他");
}

export function catalog(
  board: Board,
  performance: Row[],
  usage: ReturnType<typeof parseUsage>["rows"],
): Row[] {
  const four = new Set(board.four.map((r) => r.key));
  return [
    ...board.four.map((r) => ({ ...r, kind: "four" as const })),
    ...board.five.filter((r) => !four.has(r.key)).map((r) => ({ ...r, kind: "five" as const })),
    ...performance.map((r) => ({ ...r, kind: "performance" as const })),
    ...usage
      .filter((r) => r.model !== "unknown" && r.source)
      .map((r) => ({
        key: `usage:${r.source}:${r.model}:${r.effort}`,
        model: r.model,
        name: r.name,
        harness: r.harness,
        effort: r.effort,
        kind: "usage" as const,
        requests: r.requests,
        displayScore: "—",
        preferred: false,
      })),
  ];
}

export function recordDiscovery(rows: Row[], settings: Settings, now: number) {
  const totals = new Map<string, number>();
  for (const r of rows)
    totals.set(r.model, (totals.get(r.model) ?? 0) + (r.kind === "usage" ? (r.requests ?? 0) : 0));
  const known = new Set(settings.discovered);
  const added = [...totals.keys()]
    .filter((id) => !known.has(id))
    .sort((a, b) => totals.get(b)! - totals.get(a)! || a.localeCompare(b));
  if (!added.length) return;
  settings.firstSeen = { ...settings.firstSeen, ...Object.fromEntries(added.map((id) => [id, now])) };
  settings.discovered = [...added, ...settings.discovered];
}

// Choose a real record, never attach a harness-wide score to a specific effort.
export function representatives(rows: Row[], settings: Settings) {
  const priority = (r: Row) =>
    (r.harness && r.harness === settings.preferredHarness ? 10 : 0) +
    (r.kind === "four"
      ? 5
      : r.kind === "performance"
        ? 4
        : r.kind === "five"
          ? 3
          : r.effort === "未知"
            ? 0
            : 1) +
    (r.effort === "medium" ? 0.5 : 0);
  const best = new Map<string, Row>();
  for (const r of rows) {
    const old = best.get(r.model);
    if (
      !old ||
      priority(r) > priority(old) ||
      (priority(r) === priority(old) && (r.requests ?? 0) > (old.requests ?? 0))
    )
      best.set(r.model, r);
  }
  const ordered: Row[] = [];
  for (const id of settings.discovered) {
    const r = best.get(id);
    if (r) {
      ordered.push(r);
      best.delete(id);
    }
  }
  return [...best.values(), ...ordered];
}

export function sidebar(rows: Row[], settings: Settings) {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const pinned = settings.pins.flatMap((k) => byKey.get(k) ?? []);
  const taken = new Set(pinned.map((r) => r.model));
  for (const key of settings.pins) {
    const parts = key.split(":");
    if (parts[0] === "performance" || parts[0] === "usage") taken.add(parts[2]);
    else if (parts.length === 2) taken.add(parts[0]);
  }
  return {
    pinned,
    latest: representatives(rows, settings)
      .filter((r) => !taken.has(r.model))
      .slice(0, settings.latest),
  };
}

export const columns = ["智商", "分钟", "美元", "性价比", "模型", "强度"];
const efforts = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
export function matchesModel(row: Pick<Row, "name" | "model" | "effort" | "harness">, query: string) {
  const value = `${row.name} ${row.model} ${row.effort} ${row.harness ?? ""}`.toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((term) => (efforts.includes(term) ? row.effort.toLowerCase() === term : value.includes(term)));
}
export function compare(a: Row, b: Row, column: number, reverse: boolean) {
  const direction = reverse ? -1 : 1;
  if (column === 6) return direction * (a.harness ?? "").localeCompare(b.harness ?? "");
  if (column === 7) {
    if (a.requests === undefined || b.requests === undefined)
      return Number(a.requests === undefined) - Number(b.requests === undefined);
    return direction * (b.requests - a.requests);
  }
  if (column === 1 || column === 2) {
    const field = column === 1 ? "minutes" : "cost";
    const x = a[field],
      y = b[field];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    return direction * (x - y);
  }
  if (column === 3 && a.preferred !== b.preferred)
    return direction * (Number(b.preferred) - Number(a.preferred));
  if (column === 4) return direction * a.name.localeCompare(b.name, "en", { numeric: true });
  if (column === 5)
    return (
      direction * (efforts.indexOf(a.effort) - efforts.indexOf(b.effort) || a.effort.localeCompare(b.effort))
    );
  if (column === 0 || column === 8) {
    const value = (r: Row) =>
      column === 8
        ? r.kind === "performance"
          ? r.score
          : undefined
        : r.kind && r.kind !== "four"
          ? undefined
          : r.score;
    const x = value(a),
      y = value(b);
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    return direction * (y - x);
  }
  return direction * ((b.score ?? 0) - (a.score ?? 0));
}

export function numeric(value: number | undefined, digits: number) {
  if (value === undefined) return "—";
  if (value > 0 && value < 10 ** -digits) return `<${(10 ** -digits).toFixed(digits)}`;
  return value.toFixed(digits);
}

export function compact(row: Row) {
  return `${row.effort.padEnd(10)} ${numeric(row.score, 1).padStart(5)} ${numeric(row.minutes, 1).padStart(5)} ${numeric(row.cost, 2).padStart(5)}`;
}
