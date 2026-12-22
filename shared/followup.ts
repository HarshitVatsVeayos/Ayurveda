// Store the practitioner's proposed day as a calendar date. A UTC timestamp
// would shift the displayed day for people in different time zones.
export function validDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  // A date such as February 30 can roll into March. Verify that parsing preserves the
  // original day.
  const date = new Date(day + "T00:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
  );
}
export function followupCalendar(day: string, now = new Date()) {
  if (!validDay(day)) throw Error("Invalid follow-up date");
  // A generic, all-day reminder omits the patient, questionnaire and notes.
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//VEAYOS//Reminder//EN",
    "BEGIN:VEVENT",
    "UID:" + crypto.randomUUID() + "@veayos.local",
    "DTSTAMP:" +
      now
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d+Z$/, "Z"),
    "DTSTART;VALUE=DATE:" + day.replaceAll("-", ""),
    "SUMMARY:Follow-up reminder",
    "CLASS:PRIVATE",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
