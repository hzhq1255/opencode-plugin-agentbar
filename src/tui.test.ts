import { describe, expect, test } from "bun:test";

import { extractTrendTable, formatDuration, latestTimestamp, shortModel } from "./tui";

describe("extractTrendTable", () => {
  test("keeps the latest point per model|effort and derives duration", () => {
    const table = extractTrendTable({
      batches: [
        {
          points: [
            {
              model: "gpt-6.1-sol",
              effort: "max",
              score: 104.9,
              started_at: "2026-11-17T10:00:00Z",
              completed_at: "2026-11-17T11:30:00Z",
            },
          ],
        },
        {
          points: [
            {
              model: "gpt-6.1-sol",
              effort: "max",
              score: 105.594,
              started_at: "2026-11-18T14:00:00Z",
              completed_at: "2026-11-18T15:00:00Z",
            },
            {
              model: "gpt-6.2-astra",
              effort: "ultra",
              score: 148.837,
              started_at: "2026-11-18T20:00:00Z",
              completed_at: "2026-11-18T20:35:26Z",
            },
            { model: "gpt-6.2-sol", effort: "low" },
          ],
        },
      ],
    });
    expect(table["gpt-6.1-sol|max"]).toEqual({
      iq: 105.6,
      avgCost: 0,
      avgMinutes: 60,
      latestGradedAt: "2026-11-18T15:00:00Z",
    });
    expect(table["gpt-6.2-astra|ultra"]).toEqual({
      iq: 148.8,
      avgCost: 0,
      avgMinutes: 35 + 26 / 60,
      latestGradedAt: "2026-11-18T20:35:26Z",
    });
    expect(table["gpt-6.2-sol|low"]).toBeUndefined();
  });

  test("skips points without a numeric score and tolerates missing batches", () => {
    expect(extractTrendTable({ batches: [{ points: [{ model: "gpt-6.1-sol", effort: "low" }] }] })).toEqual({});
    expect(extractTrendTable({ batches: [] })).toEqual({});
    expect(extractTrendTable({})).toEqual({});
    expect(extractTrendTable(undefined)).toEqual({});
  });
});

test("selects the latest grade timestamp across displayed combinations", () => {
  expect(latestTimestamp([
    { iq: 100, avgCost: 1, avgMinutes: 10, latestGradedAt: "2026-10-13T13:04:56Z" },
    { iq: 90, avgCost: 2, avgMinutes: 20, latestGradedAt: "2026-10-13T19:26:01Z" },
    { iq: 80, avgCost: 3, avgMinutes: 30 },
  ])).toBe("2026-10-13T19:26:01Z");
});

test("formats average run duration compactly", () => {
  expect(formatDuration(13.175)).toBe("13.2m");
  expect(formatDuration(75)).toBe("1.3h");
  expect(formatDuration(0)).toBe("—");
});

test("keeps the generation in compact model labels", () => {
  expect(shortModel("gpt-6-sol")).toBe("6-sol");
  expect(shortModel("gpt-5.6-sol")).toBe("5.6-sol");
  expect(shortModel("gpt-5.6-luna")).toBe("5.6-luna");
});
