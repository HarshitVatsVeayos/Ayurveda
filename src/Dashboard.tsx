import { useState } from "react";
import {
  ClipboardList,
  Moon,
  Zap,
  Activity,
  Plus,
  ChevronRight,
  CalendarDays,
  Sparkles,
  Stethoscope,
  X,
  Wind,
  Flame,
  Droplets,
} from "lucide-react";
import { DOSHAS, type CheckIn, type Assessment } from "../shared/domain";

// Keep the chart label order aligned with the check-in fields.
// Keep display labels and check-in keys aligned. The trend controls use the same indices
// as the plotted series.
const metrics = ["Sleep", "Energy", "Digestion"] as const;
const fields = ["sleep", "energy", "digestion"] as const;
const icons = [ClipboardList, Moon, Zap, Activity];
const elements = [Wind, Flame, Droplets];
const fmt = (d: Date) =>
  d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return d;
};
type Props = {
  go: (page: string) => void;
  checkins: CheckIn[];
  assessments: Assessment[];
};
export default function Dashboard({ go, checkins, assessments }: Props) {
  const [range, setRange] = useState(7);
  const [detail, setDetail] = useState("");
  const [hidden, setHidden] = useState<string[]>([]);
  const logs = checkins;
  // Anchor the selected range at local midnight and exclude timestamps later than now.
  const cutoff = day(range - 1);
  cutoff.setHours(0, 0, 0, 0);
  const now = new Date();
  const recent = logs.filter(
    (l) => new Date(l.createdAt) >= cutoff && new Date(l.createdAt) <= now,
  );
  const average = (entries: CheckIn[], key: (typeof fields)[number]) =>
    entries.length
      ? entries.reduce((n, l) => n + l[key], 0) / entries.length
      : 0;
  // The monthly view uses six five-day buckets. Shorter views use seven buckets, computed
  // from local calendar dates.
  const groups = Array.from({ length: range === 30 ? 6 : 7 }, (_, i) => {
    const span = range === 30 ? 5 : range / 7;
    const start = day(range - 1 - i * span);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + span);
    const rows = recent.filter(
      (l) => new Date(l.createdAt) >= start && new Date(l.createdAt) < end,
    );
    return {
      label:
        span === 1
          ? start.toLocaleDateString("en-US", { weekday: "short" })
          : fmt(start),
      values: fields.map((k) => average(rows, k)),
    };
  });
  // Normalize the latest response shares for drawing. The denominator guard also allows
  // rendering before the first assessment.
  const latest = assessments[0];
  const scores = DOSHAS.map((d) => latest?.scores[d] || 0);
  const total = scores.reduce((a, b) => a + b, 0) || 1;
  const dominant = latest?.pattern || latest?.dominant || "Unclear";
  // A review is its own activity. Use its review date even when the original assessment
  // is older.
  const activities = [
    ...logs.map((l) => ({
      date: new Date(l.createdAt),
      title: "Wellness check-in",
      note:
        fields.map((k, i) => metrics[i] + " " + l[k] + "/5").join("   ·   ") +
        (l.note ? " — " + l.note : ""),
      icon: Activity,
      area: "Wellness journal",
    })),
    ...assessments
      .map((a) => new Date(a.createdAt))
      .map((date, i) => ({
        date,
        title: "Prakriti assessment",
        note:
          (assessments[i].pattern || assessments[i].dominant || "Unclear") +
          " pattern · " +
          Object.keys(assessments[i].answers).length +
          " questions completed",
        icon: ClipboardList,
        area: "My records",
      })),
    ...assessments
      .filter((a) => a.review)
      .map((a) => ({
        date: new Date(a.review!.at),
        title: "Practitioner review",
        note: a.review!.note,
        icon: Stethoscope,
        area: "My records",
      })),
  ].sort((a, b) => b.date.getTime() - a.date.getTime());
  return (
    <div className="dashboard">
      <div className="dash-heading">
        <div>
          <h1>Wellness dashboard</h1>
          <p>Your assessments, daily check-ins and dosha profile.</p>
        </div>
        <button className="button" onClick={() => go("My assessment")}>
          <Plus size={18} />
          New assessment
        </button>
      </div>
      <div className="metrics">
        {["Assessments", "Sleep quality", "Energy level", "Digestion"].map(
          (title, i) => {
            const Icon = icons[i];
            return (
              <button
                key={title}
                className={"metric color" + i}
                onClick={() => go(i ? "Wellness journal" : "My records")}
              >
                <span className="metric-label">{title}</span>
                <Icon className="metric-icon" size={22} />
                <strong>
                  {i
                    ? recent.length
                      ? average(recent, fields[i - 1]).toFixed(1)
                      : "—"
                    : assessments.length}
                  {i > 0 && <small> / 5</small>}
                </strong>
                <span className="metric-caption">
                  {i ? range + "-day average" : "All time"}
                </span>
                <svg
                  className="wave"
                  viewBox="0 0 200 75"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path
                    d="M0 73 Q65 82 111 43 T210 21 V80 H0Z"
                    fill="#fff"
                    opacity=".12"
                  />
                  <path
                    d="M0 80 Q68 44 116 60 T210 28 V80Z"
                    fill="#fff"
                    opacity=".12"
                  />
                </svg>
              </button>
            );
          },
        )}
      </div>
      <div className="panels">
        <section className="panel">
          <header>
            <h2>Wellness trends</h2>
            <label className="period">
              <CalendarDays size={15} />
              <select
                aria-label="Trend period"
                value={range}
                onChange={(e) => setRange(Number(e.target.value))}
              >
                {[7, 14, 30].map((n) => (
                  <option key={n} value={n}>
                    Last {n} days
                  </option>
                ))}
              </select>
            </label>
          </header>
          <div className="legend">
            {metrics.map((m, i) => (
              <button
                key={m}
                aria-pressed={!hidden.includes(m)}
                onClick={() =>
                  setHidden((old) =>
                    old.includes(m)
                      ? old.filter((x) => x !== m)
                      : old.length < 2
                        ? [...old, m]
                        : old,
                  )
                }
              >
                <i className={"ink" + i} />
                {m}
              </button>
            ))}
          </div>
          {recent.length ? (
            <div className="plot">
              {[5, 4, 3, 2, 1, 0].map((n) => (
                <div
                  key={n}
                  className="gridline"
                  style={{ bottom: n * 20 + "%" }}
                >
                  <span>{n}</span>
                </div>
              ))}
              {groups.map((g) => (
                <div
                  className="cluster"
                  key={g.label}
                  tabIndex={0}
                  aria-label={
                    g.label +
                    " " +
                    g.values
                      .map((v) => (v ? v.toFixed(1) : "no entry"))
                      .join(", ")
                  }
                >
                  {g.values.map(
                    (v, i) =>
                      !hidden.includes(metrics[i]) && (
                        <i
                          key={i}
                          className={"ink" + i}
                          style={{ height: v * 20 + "%" }}
                        />
                      ),
                  )}
                  <small>{g.label}</small>
                  <div className="tip">
                    {g.label}
                    {metrics.map((m, i) => (
                      <div key={m}>
                        {m} {g.values[i] ? g.values[i].toFixed(1) : "—"}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="blank">
              <Activity />
              Log a check-in to see trends.
              <button
                className="text-link"
                onClick={() => go("Wellness journal")}
              >
                Open journal
              </button>
            </div>
          )}
        </section>
        <section className="panel">
          <header>
            <h2>Dosha distribution</h2>
            <button
              className="round-link"
              aria-label="About dosha distribution"
              onClick={() =>
                setDetail(
                  "Dosha scores show the share of answers associated with each pattern. Close scores need practitioner review. These percentages do not measure disease risk.",
                )
              }
            >
              i
            </button>
          </header>
          {latest ? (
            <>
              <div className="ring">
                <svg viewBox="0 0 120 120">
                  {scores.map((s, i) => (
                    <circle
                      key={i}
                      r="50"
                      cx="60"
                      cy="60"
                      pathLength="100"
                      fill="none"
                      stroke={"var(--ink" + i + ")"}
                      strokeWidth="14"
                      strokeDasharray={
                        Math.max(0, (s / total) * 100 - 0.65) + " 100"
                      }
                      strokeDashoffset={
                        (-scores.slice(0, i).reduce((a, b) => a + b, 0) /
                          total) *
                        100
                      }
                      transform="rotate(-90 60 60)"
                    />
                  ))}
                </svg>
                <strong>{dominant}</strong>
                <small>
                  {latest.needsReview ? "Needs review" : "Dominant"}
                </small>
              </div>
              <div className="breakdown">
                {DOSHAS.map((name, i) => {
                  const Icon = elements[i];
                  return (
                    <div key={name}>
                      <span>
                        <Icon size={16} color={"var(--ink" + i + ")"} />
                        {name}
                      </span>
                      <b>{scores[i]}%</b>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="blank">
              <ClipboardList />
              Complete your first assessment to see scores.
              <button className="text-link" onClick={() => go("My assessment")}>
                Start assessment
              </button>
            </div>
          )}
        </section>
      </div>
      <section className="panel history">
        <header>
          <h2>Recent activity</h2>
          {!!activities.length && (
            <button className="text-link" onClick={() => setDetail("history")}>
              View all <ChevronRight size={16} />
            </button>
          )}
        </header>
        {activities.slice(0, 3).map((a, i) => (
          <button
            className="event"
            key={i}
            onClick={() =>
              setDetail(
                a.title +
                  " · " +
                  a.date.toLocaleDateString("en-GB") +
                  " — " +
                  a.note,
              )
            }
          >
            <a.icon size={19} />
            <strong>{a.title}</strong>
            <span>{a.note}</span>
            <time>{fmt(a.date)}</time>
            <ChevronRight size={16} />
          </button>
        ))}
        {!activities.length && (
          <p>
            Your completed assessments and journal entries will appear here.
          </p>
        )}
      </section>
      <div className="dash-actions">
        <button className="text-link" onClick={() => go("AI companion")}>
          <Sparkles size={16} />
          Explore Ayurveda
        </button>
      </div>
      {detail && (
        <div className="modal-backdrop" onClick={() => setDetail("")}>
          <section
            className="modal"
            role="dialog"
            aria-label="Dashboard details"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="modal-close icon-button"
              aria-label="Close"
              onClick={() => setDetail("")}
            >
              <X />
            </button>
            {detail === "history" ? (
              <>
                <h2>Activity history</h2>
                {!activities.length && <p>No activity yet.</p>}
                {activities.map((a, i) => (
                  <div className="journal-entry" key={i}>
                    <b>
                      {fmt(a.date)} · {a.title}
                    </b>
                    <p>{a.note}</p>
                  </div>
                ))}
              </>
            ) : (
              <p>{detail}</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
