import test from "node:test";
import assert from "node:assert/strict";
import { followupCalendar, validDay } from "../shared/followup.ts";
// Check the exported calendar text directly so timezone conversion or accidental patient
// metadata cannot hide behind a formatted date.
test("a private reminder retains the chosen calendar day", () => {
  const calendar = followupCalendar(
    "2028-02-29",
    new Date("2027-10-15T01:02:03.456Z"),
  );
  assert.ok(calendar.includes("DTSTART;VALUE=DATE:20280229\r\n"));
  assert.ok(calendar.includes("DTSTAMP:20271015T010203Z\r\n"));
  assert.ok(calendar.includes("CLASS:PRIVATE"));
  for (const bad of [
    "",
    "2027-02-29",
    "2026-13-01",
    "2027-11-31",
    "2027-01-01\r\nSUMMARY:other",
  ]) {
    assert.equal(validDay(bad), false);
    assert.throws(() => followupCalendar(bad));
  }
});
