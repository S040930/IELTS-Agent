import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { percent, taipeiDateAfter, taipeiToday } from "../src/shared/format.js";

describe("shared format helpers", () => {
  it("rounds percentages and guards a zero total", () => {
    assert.equal(percent(0, 0), 0);
    assert.equal(percent(1, 3), 33);
    assert.equal(percent(2, 3), 67);
    assert.equal(percent(9, 9), 100);
  });

  it("formats the Taipei calendar day across the UTC boundary", () => {
    assert.equal(taipeiToday(new Date("2026-12-08T15:59:59Z")), "2026-12-08");
    assert.equal(taipeiToday(new Date("2026-12-08T16:00:00Z")), "2026-12-09");
  });

  it("adds days to a Taipei date without drifting", () => {
    assert.equal(taipeiDateAfter("2026-12-08T15:59:59Z", 1), "2026-12-09");
    assert.equal(taipeiDateAfter("2026-12-31T04:00:00Z", 1), "2027-01-01");
    assert.equal(taipeiDateAfter("2026-12-09", 0), "2026-12-09");
  });
});
