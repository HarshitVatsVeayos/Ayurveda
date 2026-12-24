// Dashboard entry point. Personal records can live in Firebase or IndexedDB.
// Practitioner review and knowledge publishing require authenticated cloud services.
import Evaluation from "./Evaluation";
import ClinicBilling from "./ClinicBilling";
import {
  CONSENT_NOTICES,
  consentTransitions,
  type ConsentEvent,
  type ConsentPurpose,
} from "../shared/consent";
import { followupCalendar } from "../shared/followup";
import {
  resumeStep,
  explainSensitivity,
  trainingEvidence,
  assessBpi,
  bpiQuestions,
  questionsFor,
  isBpi,
} from "../shared/bpi";
import WeeklyMenu from "./WeeklyMenu";
import { menuView, menuMatches } from "../shared/menu";
import { excerptSelector } from "../shared/excerpts";
import {
  describeMatches,
  type Evidence,
  type Reference,
} from "../shared/library";
import { searchBooks } from "./library";
import catalog from "../shared/catalog.json";
import { records } from "./records";
import Dashboard from "./Dashboard";
import { PanelLeft, ChevronDown, CalendarDays } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Building2,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  Flower2,
  LayoutDashboard,
  Leaf,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sprout,
  Sun,
  Utensils,
  X,
} from "lucide-react";
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  type User,
} from "firebase/auth";
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
} from "firebase/firestore";
import { auth, db, configured, call, localWorkspace } from "./firebase";
import {
  assess,
  DOSHAS,
  emptyProfile,
  questions,
  sources,
  therapies,
  type Answers,
  type Assessment,
  type CheckIn,
  type Profile,
} from "../shared/domain";
// Keep local word matches distinct from the model's selections. Do not
// repeat passages already displayed as annotated sentences.
function libraryPreviews(query: string, passages: Reference[]) {
  const select = excerptSelector(query);
  return passages.map((p) => ({
    ...p,
    previews: select(p).quotes.filter(
      (q) => !p.evidence?.some((hit) => hit.sentence.includes(q)),
    ),
  }));
}

// Older instruments lack comparable training counts. Hide the panel when the shared
// evidence helper cannot match the model version.
function TrainingEvidence({ record }: { record: Assessment }) {
  const evidence = trainingEvidence(record);
  if (!evidence) return null;
  return (
    <div className={evidence.limited ? "alert" : "training-evidence"}>
      <strong>Training data for these scores</strong>
      <p>{evidence.text}</p>
      <small>
        These counts describe the study sample. They do not measure medical
        certainty.
      </small>
    </div>
  );
}

// A provider migration must never transfer the previous provider's consent.
const provider = localWorkspace ? "MedGemma" : "Amazon Bedrock";
const consentField = localWorkspace ? "medGemmaConsent" : "bedrockConsent";
const navigation = [
  ["Overview", LayoutDashboard],
  ["My assessment", ClipboardList],
  ["Diet & lifestyle", Utensils],
  ["Panchakarma", Flower2],
  ["Wellness journal", Activity],
  ["AI companion", MessageCircle],
  ["My records", BookOpen],
  ["Profile & settings", Settings],
] as const;
type Patient = { uid: string; profile: Profile; assessments: Assessment[] };
const date = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
function Button({
  children,
  onClick,
  secondary = false,
  disabled = false,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  secondary?: boolean;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      className={secondary ? "button secondary" : "button"}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
function Tag({ children }: { children: ReactNode }) {
  return <span className="tag">{children}</span>;
}
// The browser creates an unencrypted export. Releasing the temporary URL after the click
// leaves the downloaded file under the user's control.
function downloadJSON(data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "prakriti-data.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Load PDF support only when exporting. Use the saved assessment version for older records.
async function report(a: Assessment, profile: Profile) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF();
  let y = 20;
  // Paginate wrapped lines individually so long notes can continue onto another page.
  const write = (s: string, size = 11) => {
    pdf.setFontSize(size);
    const lines = pdf.splitTextToSize(s, 170);
    for (const line of lines) {
      if (y > 275) {
        pdf.addPage();
        y = 20;
      }
      pdf.text(line, 20, y);
      y += 7;
    }
    y += 3;
  };
  write("VEAYOS | Prakriti assessment", 20);
  write(`${profile.name || "Participant"} | ${date(a.createdAt)}`);
  write(`Method: ${a.method}. Version: ${a.version}.`);
  write(
    `Questionnaire scores: ${DOSHAS.map((d) => `${d}: ${a.scores[d]}%`).join(", ")}`,
  );
  write(
    "Scores are response proportions, not medical probabilities. This draft instrument is not clinically validated.",
  );
  write(
    "Questionnaire pattern: " +
      (a.pattern || a.dominant || "No label assigned"),
  );
  // Use the same evidence and one-answer sensitivity calculations as the screen.
  const evidence = trainingEvidence(a);
  if (evidence) write(evidence.text);
  const sensitivityNote = explainSensitivity(a);
  if (sensitivityNote) write(sensitivityNote);
  if (a.review?.correctedLabel)
    write("Practitioner correction: " + a.review.correctedLabel);
  write(`Review: ${a.review?.status || "Pending practitioner review"}`);
  if (a.ml)
    write(
      `Model ${a.ml.version}: ${a.ml.predicted}; agreement: ${!a.ml.disagreement}`,
    );
  if (a.review) write(`Practitioner note: ${a.review.note}`);
  if (a.review?.dietPlan) write("Meal plan: " + a.review.dietPlan);
  if (a.review?.routine) write("Routine: " + a.review.routine);
  if (a.review?.followUpDay)
    write("Suggested follow-up day: " + a.review.followUpDay);
  if (a.review?.therapyPlan) write("Consultation: " + a.review.therapyPlan);
  write("Responses", 15);

  questionsFor(a.answers).forEach((q) =>
    write(`${q.title}: ${q.options[a.answers[q.id]]}`),
  );
  write(
    "Discuss treatment and dietary suitability with a qualified practitioner. This report does not prescribe Panchakarma, medicines, or supplements.",
  );
  pdf.save("prakriti-assessment.pdf");
}
// Interpret the bars as shares of responses, including when no label was assigned.
function Distribution({ assessment }: { assessment?: Assessment }) {
  return (
    <div className="distribution">
      {DOSHAS.map((d, i) => (
        <div className="dosha-row" key={d}>
          <div>
            <span className={`dot d${i}`} />
            <strong>{d}</strong>
            <span>{["Air & space", "Fire & water", "Earth & water"][i]}</span>
            <b>{assessment ? `${assessment.scores[d]}%` : "—"}</b>
          </div>
          <div className="track">
            <i
              className={`d${i}`}
              style={{ width: assessment ? `${assessment.scores[d]}%` : "0%" }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
// A glossary lookup never sends health data or questions to a remote model.
// Fetch supporting passages only when the reader expands a therapy topic.
function TherapyCard({ therapy }: { therapy: (typeof therapies)[number] }) {
  const [matches, setMatches] =
    useState<Awaited<ReturnType<typeof searchBooks>>>();
  const [waiting, setWaiting] = useState(false);
  const [failed, setFailed] = useState(false);
  async function lookup() {
    setWaiting(true);
    setFailed(false);
    try {
      setMatches(await searchBooks(therapy.name));
    } catch {
      setFailed(true);
    } finally {
      setWaiting(false);
    }
  }
  return (
    <article className="card">
      <Tag>{therapy.type}</Tag>
      <h3>{therapy.name}</h3>
      <p>{therapy.description}</p>
      <Button
        secondary
        disabled={waiting}
        onClick={() => (matches ? setMatches(undefined) : void lookup())}
      >
        {waiting ? "Searching…" : matches ? "Hide passages" : "Find passages"}
      </Button>
      {failed && <p role="alert">Could not load the library. Try again.</p>}
      {matches && (
        <div className="therapy-passages">
          {!matches.length && <p>No indexed passages found.</p>}
          {matches.map((m) => (
            <details key={m.id}>
              <summary>{m.title}</summary>
              <p lang="sa-Latn">{m.text}</p>
              <a href={m.url} target="_blank" rel="noreferrer">
                View source lines
              </a>
            </details>
          ))}
        </div>
      )}
    </article>
  );
}
// Keep account data separate from navigation and transient form state. The auth listener
// clears the former before subscriptions for the next user start.
// Translate server clinic-plan rejections into clear guidance for practitioners and patients.
function friendlyError(e: unknown, currentPage: string) {
  const msg =
    e instanceof Error ? e.message : "Something went wrong. Please retry.";
  if (/clinic plan|active clinic|clinic practitioner membership/i.test(msg)) {
    if (currentPage === "Practitioner")
      return "Your clinic plan is inactive or expired. Ask your clinic admin to activate or renew the plan in Clinic & billing.";
    if (currentPage === "AI companion")
      return "AI companion requires an active clinic plan. Ask your clinic admin to activate or renew the plan in Clinic & billing, or turn off AI above to search the local reference library.";
  }
  return msg;
}

export default function App() {
  const [page, setPage] = useState("Overview"),
    [mobile, setMobile] = useState(false),
    [user, setUser] = useState<User | null>(null),
    [authReady, setAuthReady] = useState(!configured),
    [roles, setRoles] = useState<string[]>([]);
  const [profile, setProfile] = useState<Profile>(emptyProfile);
  const [assessments, setAssessments] = useState<Assessment[]>([]),
    [checkins, setCheckins] = useState<CheckIn[]>([]),
    [consents, setConsents] = useState<ConsentEvent[]>([]);
  const [answers, setAnswers] = useState<Answers>({}),
    [step, setStep] = useState(0),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [account, setAccount] = useState(false),
    [register, setRegister] = useState(false);
  // Chat history lives in this component. The callable receives only the current
  // question, provider selection and optional book filter.
  const [messages, setMessages] = useState<
      {
        role: string;
        text: string;
        sources?: {
          id: string;
          title: string;
          url: string;
          text?: string;
          previews?: string[];
          quotes?: string[];
          evidence?: Evidence[];
        }[];
      }[]
    >([]),
    [message, setMessage] = useState(""),
    [patients, setPatients] = useState<Patient[]>([]),
    [inviteCodeInput, setInviteCodeInput] = useState(
      () => new URLSearchParams(window.location.search).get("invite") ?? "",
    ),
    [activeInvite, setActiveInvite] = useState<{
      code: string;
      expiresAt: string;
    } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [useAssistant, setUseAssistant] = useState(false);
  const assistantAvailable = configured && roles.includes("practitioner");
  const aiEnabled = assistantAvailable && useAssistant;
  const [book, setBook] = useState("");
  const [resume, setResume] = useState("");
  const [draftReady, setDraftReady] = useState(!configured);
  const [loaded, setLoaded] = useState(configured);
  // A new unreviewed submission must not erase the last consultation.
  // A newer review can clear earlier guidance by leaving its plan blank.
  const review = assessments.reduce<Assessment["review"]>(
    (last, item) =>
      item.review && (!last || item.review.at > last.at) ? item.review : last,
    undefined,
  );
  // Preserve the return destination during required profile setup. Other navigation
  // cancels that detour and clears page-specific messages.
  function go(p: string) {
    if (p !== "Profile & settings") setResume("");
    window.scrollTo(0, 0);
    setPage(p);
    setMobile(false);
    setError("");
    setNotice("");
  }
  // Keep pending and error feedback consistent across local transactions and callable
  // requests. Always re-enable controls after a rejection.
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (e) {
      setError(friendlyError(e, page));
    } finally {
      setBusy(false);
    }
  }
  // Clear account-specific state before loading another user’s records.
  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, async (u) => {
      setStep(0);
      setLegacy(false);
      setUseAssistant(false);
      setMessage("");
      setDraftReady(!u);
      setUser(u);
      setAuthReady(true);
      setProfile(emptyProfile);
      setAssessments([]);
      setCheckins([]);
      setConsents([]);
      setAnswers({});
      setMessages([]);
      setRoles([]);
      setPatients([]);
      setActiveInvite(null);
      if (!u) setPage("Overview");
      if (u) {
        try {
          // A token refresh can finish after an account switch. Ignore claims belonging
          // to the previous session.
          const token = await u.getIdTokenResult();
          if (auth?.currentUser?.uid !== u.uid) return;
          setRoles(
            ["practitioner", "admin"].filter((r) => token.claims[r] === true),
          );
        } catch {
          setError("Unable to load account permissions.");
        }
      }
    });
  }, []);
  // Subscribe to the signed-in user's records and release every listener on an account
  // change. Newest-first ordering also feeds the dashboard.
  useEffect(() => {
    if (!user || !db) return;
    const fail = (e: Error) => setError(e.message);
    const uid = user.uid;
    let receivedDraft = false;
    return (() => {
      const unsubs = [
        onSnapshot(
          doc(db, "users", uid),
          (s) => {
            if (s.data()?.profile) setProfile(s.data()!.profile);
          },
          fail,
        ),
        onSnapshot(
          query(
            collection(db, "users", uid, "assessments"),
            orderBy("createdAt", "desc"),
          ),
          (s) => setAssessments(s.docs.map((d) => d.data() as Assessment)),
          fail,
        ),
        onSnapshot(
          query(
            collection(db, "users", uid, "checkins"),
            orderBy("createdAt", "desc"),
          ),
          (s) => setCheckins(s.docs.map((d) => d.data() as CheckIn)),
          fail,
        ),
        onSnapshot(
          query(
            collection(db, "users", uid, "consents"),
            orderBy("recordedAt", "desc"),
          ),
          (s) =>
            setConsents(
              s.docs.map((d) => {
                const data = d.data();
                const recordedAt =
                  data.recordedAt &&
                  typeof data.recordedAt.toDate === "function"
                    ? data.recordedAt.toDate().toISOString()
                    : String(data.recordedAt || "");
                return {
                  id: d.id,
                  purpose: data.purpose,
                  action: data.action,
                  noticeVersion: String(data.noticeVersion || ""),
                  recordedAt,
                } as ConsentEvent;
              }),
            ),
          fail,
        ),
        onSnapshot(
          doc(db, "users", uid, "state", "draft"),
          (s) => {
            const saved: Answers = s.data()?.answers || {};
            setAnswers(saved);
            // A save triggers another snapshot. Only the initial load should
            // reposition the user, so editing an earlier page stays possible.
            if (!receivedDraft || !Object.keys(saved).length)
              setStep(resumeStep(saved));
            receivedDraft = true;
            setDraftReady(true);
          },
          fail,
        ),
      ];
      return () => unsubs.forEach((u) => u());
    })();
  }, [user]);
  // Open device records only in the unconfigured build. Ignore a late IndexedDB result if
  // React has already disposed this effect.
  useEffect(() => {
    if (configured) return;
    let active = true;
    records()
      .then((data) => {
        if (!active) return;
        setProfile(data.profile);
        setCheckins(data.checkins);
        setConsents(data.consents ?? []);
        setAssessments(data.assessments);
        setAnswers(data.answers);
        setStep(resumeStep(data.answers));
        setLoaded(true);
      })
      .catch(() => {
        if (active)
          setError(
            "Browser storage is unavailable. Enable site storage and reload to access your records.",
          );
      });
    return () => {
      active = false;
    };
  }, []);
  // Route incomplete sessions through sign-in and consent before starting a write. Cloud
  // functions repeat their own authorization checks.
  function needProfile() {
    if (!profile.consent) setResume(page);
    if (configured && !user) {
      setAccount(true);
      return false;
    }
    if (!profile.consent || !profile.name) {
      go("Profile & settings");
      setNotice("Save your profile and consent before continuing.");
      return false;
    }
    return true;
  }
  // Cloud submissions are scored on the server. Device submissions append the result and
  // clear the draft together in one IndexedDB transaction.
  async function submit() {
    if (!needProfile()) return;
    await run(async () => {
      const a = configured
        ? await call<Assessment>("submitAssessment", answers)
        : isBpi(answers)
          ? assessBpi(answers)
          : assess(answers);
      if (!configured) {
        const stored = await records((r) => ({
          ...r,
          assessments: [a, ...r.assessments],
          answers: {},
        }));
        setAssessments(stored.assessments);
      }
      // Firebase emits no delete event if a draft was never saved.
      setAnswers({});
      setStep(0);
      go("Overview");
      setNotice("Assessment complete. Your questionnaire scores are ready.");
    });
  }
  // Search locally by default, even with Firebase configured. Sending a question requires explicit opt-in.
  async function chat(text = message) {
    if (!text.trim() || busy) return;
    if (aiEnabled && !user) {
      setAccount(true);
      return;
    }
    if (aiEnabled && !profile[consentField]) {
      setResume("AI companion");
      go("Profile & settings");
      setNotice(
        "Enable " +
          provider +
          " consent before sending a message to " +
          provider +
          ".",
      );
      return;
    }
    setMessage("");
    setMessages((m) => [...m, { role: "user", text }]);
    await run(async () => {
      if (!aiEnabled) {
        const terms = text
          .toLowerCase()
          .split(/\W+/)
          .filter(
            (t) =>
              t.length > 3 &&
              ![
                "what",
                "this",
                "does",
                "should",
                "with",
                "about",
                "have",
                "that",
                "from",
              ].includes(t),
          );
        // An empty selection searches the whole library. Book index zero is a valid
        // selection.
        const passages = await searchBooks(
          text,
          book === "" ? undefined : Number(book),
        );
        // Do not send the search query to retrieve the approved reference list.
        let extra: typeof sources = [];
        if (user && book === "") {
          try {
            extra = await call<typeof sources>("listReferences");
          } catch {
            setNotice(
              "Reviewed references are unavailable. Searching bundled sources only.",
            );
          }
        }
        const matches =
          book !== ""
            ? []
            : [...sources, ...extra].filter((s) =>
                terms.some((t) =>
                  (s.title + " " + s.text).toLowerCase().includes(t),
                ),
              );
        setMessages((m) => [
          ...m,
          {
            role: "assistant",
            text: passages.length
              ? describeMatches(passages)
              : matches.length
                ? matches.map((s) => s.text).join("\n\n")
                : "No matching reference found. Try “Prakriti”, “scoring” or “safety”.",
            sources: [...libraryPreviews(text, passages), ...matches],
          },
        ]);
        return;
      }
      const result = await call<{
        text: string;
        sources: {
          id: string;
          title: string;
          url: string;
          text?: string;
          quotes?: string[];
          evidence?: Evidence[];
        }[];
      }>("askAssistant", {
        message: text,
        provider: localWorkspace ? "medgemma" : "bedrock",
        ...(book !== "" ? { book: Number(book) } : {}),
      });
      // When inference declined, readers still have the original library
      // results. These excerpts never count as verified model selections.
      const displayed = result.sources.some((s) => s.quotes?.length)
        ? result.sources
        : result.sources.map((s) =>
            s.id.startsWith("dcs") && s.text
              ? libraryPreviews(text, [{ ...s, text: s.text }])[0]
              : s,
          );
      // A local model can take a while to load. Do not append a delayed
      // answer to a different account's conversation after sign-out.
      if (auth?.currentUser?.uid === user?.uid)
        setMessages((m) => [
          ...m,
          { role: "assistant", ...result, sources: displayed },
        ]);
    });
  }
  // Use answered items for progress so revisiting an earlier page cannot inflate it.
  const count = Object.keys(answers).length;
  // Never reinterpret a saved draft or completed report against a newer instrument.
  const active = count
    ? questionsFor(answers)
    : legacy
      ? questions
      : bpiQuestions;
  const pages = Math.ceil(active.length / 5);
  const chunk = active.slice(step * 5, step * 5 + 5);
  if (!loaded)
    return (
      <main className="card" role="status">
        {error || "Opening your records…"}
      </main>
    );
  return (
    <div className={collapsed ? "app-shell collapsed" : "app-shell"}>
      {mobile && (
        <button
          aria-label="Close navigation"
          className="scrim"
          onClick={() => setMobile(false)}
        />
      )}
      <aside className={mobile ? "sidebar open" : "sidebar"}>
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            go("Overview");
          }}
        >
          <img
            src="/veayos.svg"
            alt="VEAYOS — Smarter care. Better outcomes."
          />
        </a>
        <div className="nav-label">WORKSPACE</div>
        <nav>
          {navigation.map(([name, Icon]) => (
            <button
              key={name}
              onClick={() => go(name)}
              className={page === name ? "nav-item active" : "nav-item"}
            >
              <Icon size={19} />
              {name === "Overview"
                ? "Dashboard"
                : name === "AI companion" && !assistantAvailable
                  ? "Reference library"
                  : name}
            </button>
          ))}
          {configured && user && (
            <button
              className={
                page === "Clinic & billing" ? "nav-item active" : "nav-item"
              }
              onClick={() => go("Clinic & billing")}
            >
              <Building2 size={19} />
              Clinic &amp; billing
            </button>
          )}
          {roles.includes("practitioner") && (
            <button
              className="nav-item"
              onClick={() => {
                go("Practitioner");
                void run(async () =>
                  setPatients(await call<Patient[]>("listPatients")),
                );
              }}
            >
              <ShieldCheck size={19} />
              Practitioner
            </button>
          )}
          {roles.includes("admin") && (
            <button className="nav-item" onClick={() => go("Knowledge admin")}>
              <SlidersHorizontal size={19} />
              Knowledge admin
            </button>
          )}
        </nav>
        <div className="sidebar-bottom">
          <button className="assistant-link" onClick={() => go("AI companion")}>
            <Sparkles size={23} />
            <b>{assistantAvailable ? "AI companion" : "Reference library"}</b>
            <span>Explore Ayurveda</span>
            <ChevronRight size={16} />
          </button>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <button
            className="icon-button"
            aria-label="Toggle navigation"
            onClick={() =>
              window.matchMedia("(max-width: 980px)").matches
                ? setMobile(!mobile)
                : setCollapsed(!collapsed)
            }
          >
            <PanelLeft size={21} />
          </button>
          <b>
            {page === "Overview"
              ? "Dashboard"
              : page === "AI companion" && !assistantAvailable
                ? "Reference library"
                : page}
          </b>
          <div className="tools">
            <span className="date">
              <CalendarDays size={17} />
              {new Date().toLocaleDateString("en-GB", {
                weekday: "short",
                day: "numeric",
                month: "short",
                year: "numeric",
              })}
            </span>
            {localWorkspace && (
              <span className="storage-label">
                Local Firebase · Test data only
              </span>
            )}
            {!configured && (
              <span className="storage-label">On this device</span>
            )}
            <button
              className="profile-btn"
              onClick={() =>
                configured && !user
                  ? setAccount(true)
                  : go("Profile & settings")
              }
            >
              <span className="avatar">
                {(profile.name || "Guest").slice(0, 1).toUpperCase()}
              </span>
              <b>{profile.name || "Guest"}</b>
              <ChevronDown size={16} />
            </button>
          </div>
        </header>
        <div className="content">
          {page !== "Overview" && (
            <div className="page-heading">
              <div>
                <h1>
                  {page === "AI companion" && !assistantAvailable
                    ? "Reference library"
                    : page}
                </h1>
                <p>
                  {(
                    {
                      "My assessment":
                        "Reflect on your long-term patterns, rather than how you feel today.",
                      "Diet & lifestyle":
                        "Plan your meals and keep practitioner guidance in one place.",
                      Panchakarma:
                        "Understand the therapies. Make decisions with a qualified practitioner.",
                      "Wellness journal":
                        "Notice the small shifts in your everyday wellbeing.",
                      "AI companion":
                        "Explore the sources behind your assessment.",
                      "My records":
                        "Your assessments, explanations, and practitioner feedback.",
                      "Profile & settings":
                        "Your preferences, consent, and privacy controls.",
                      "Clinic & billing":
                        "Manage your clinic workspace, practitioners, and annual plan.",
                    } as Record<string, string>
                  )[page] || "Review and manage your workspace."}
                </p>
              </div>
            </div>
          )}
          {!authReady && <p role="status">Connecting to your account…</p>}
          {error && (
            <div className="alert error" role="alert">
              {error}
              <button aria-label="Dismiss error" onClick={() => setError("")}>
                <X size={16} />
              </button>
            </div>
          )}
          {notice && (
            <div className="alert" role="status">
              {notice}
            </div>
          )}
          {/* Keep the most recent reviewed follow-up visible after a new assessment. */}
          {page === "Overview" && review?.followUpDay && (
            <section className="card care">
              <h3>
                Suggested follow-up · {date(review.followUpDay + "T12:00:00")}
              </h3>
              <p>
                Confirm the visit with your practitioner. Downloading a reminder
                does not book an appointment.
              </p>
              <a
                className="text-link"
                href={
                  "data:text/calendar;charset=utf-8," +
                  encodeURIComponent(followupCalendar(review.followUpDay))
                }
                download="follow-up.ics"
              >
                Download calendar reminder
              </a>
            </section>
          )}
          {page === "Overview" && (
            <Dashboard go={go} assessments={assessments} checkins={checkins} />
          )}
          {/* Wait for consent and draft hydration before rendering editable answers. */}
          {page === "My assessment" && !profile.consent && (
            <section className="card">
              <h3>Before your first assessment</h3>
              <p>Save your profile to keep your responses and results.</p>
              <Button onClick={() => needProfile()}>Set up profile</Button>
            </section>
          )}
          {page === "My assessment" && profile.consent && !draftReady && (
            <p role="status">Opening your draft…</p>
          )}
          {page === "My assessment" && profile.consent && draftReady && (
            <section className="card assessment">
              <div className="card-head">
                <div>
                  <Tag>
                    {active === bpiQuestions
                      ? "BPI · 21 ITEMS"
                      : "ORIGINAL · 26 ITEMS"}
                  </Tag>
                  <h2>Prakriti questionnaire</h2>
                  {step === pages - 1 &&
                    count < active.length &&
                    resumeStep(answers) < step && (
                      <button
                        className="text-link"
                        onClick={() => setStep(resumeStep(answers))}
                      >
                        Return to the first unanswered question
                      </button>
                    )}
                  <p>
                    Choose the closest description of your usual, long-term
                    tendencies. This educational assessment has not been
                    clinically validated.
                  </p>
                  {!count && (
                    <label className="field">
                      Questionnaire
                      <select
                        value={legacy ? "old" : "new"}
                        onChange={(e) => {
                          setLegacy(e.target.value === "old");
                          setStep(0);
                        }}
                      >
                        <option value="new">
                          Brief Prakriti Inventory adaptation · trained
                          classifier
                        </option>
                        <option value="old">
                          Original 26 items · rule scoring
                        </option>
                      </select>
                    </label>
                  )}
                  <p>
                    {active === bpiQuestions && (
                      <>
                        Adapted from{" "}
                        <a
                          href="https://zenodo.org/records/17607907"
                          target="_blank"
                          rel="noreferrer"
                        >
                          Holla &amp; Bhargav’s BPI study
                        </a>
                        . The model estimates a survey label from answer counts.
                        It does not determine treatment.
                      </>
                    )}
                  </p>
                </div>
              </div>
              <div className="progress-label">
                <b>{chunk[0]?.group}</b>
                <span>
                  {count} of {active.length} answered · Page {step + 1} of{" "}
                  {pages}
                </span>
              </div>
              <div className="track progress">
                <i style={{ width: `${(count / active.length) * 100}%` }} />
              </div>
              {/* Question IDs persist across page changes. Each option index is its scoring code. */}
              {chunk.map((q, i) => (
                <fieldset className="question" key={q.id}>
                  <legend>
                    <span>{step * 5 + i + 1}.</span> {q.title}
                  </legend>
                  <div className="answer-options">
                    {q.options.map((option, index) => (
                      <label
                        key={option}
                        className={
                          answers[q.id] === index ? "answer selected" : "answer"
                        }
                      >
                        <input
                          type="radio"
                          name={q.id}
                          disabled={busy}
                          checked={answers[q.id] === index}
                          onChange={() =>
                            setAnswers((a) => ({ ...a, [q.id]: index }))
                          }
                        />
                        <span>{option}</span>
                        {answers[q.id] === index && <Check size={16} />}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
              <div className="assessment-actions">
                <Button
                  secondary
                  disabled={step === 0 || busy}
                  onClick={() => (window.scrollTo(0, 0), setStep((s) => s - 1))}
                >
                  <ChevronLeft size={16} />
                  Previous
                </Button>
                <button
                  className="text-link"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (!needProfile()) return;
                      if (configured) await call("saveDraft", answers);
                      else await records((r) => ({ ...r, answers }));
                      setNotice("Draft saved.");
                      window.scrollTo(0, 0);
                    })
                  }
                >
                  Save draft
                </button>
                {count > 0 && (
                  <button
                    type="button"
                    className="text-link"
                    disabled={busy}
                    onClick={() => {
                      if (
                        !window.confirm(
                          "Discard this draft and its unsaved changes? Completed assessments will be kept.",
                        )
                      )
                        return;
                      void run(async () => {
                        if (configured) await call("saveDraft", {});
                        else
                          await records((previous) => ({
                            ...previous,
                            answers: {},
                          }));
                        setAnswers({});
                        setLegacy(false);
                        setStep(0);
                        setNotice("Draft discarded.");
                        window.scrollTo(0, 0);
                      });
                    }}
                  >
                    Discard draft
                  </button>
                )}
                {step < pages - 1 ? (
                  <Button
                    disabled={busy}
                    onClick={() => (
                      window.scrollTo(0, 0),
                      setStep((s) => s + 1)
                    )}
                  >
                    Continue
                    <ChevronRight size={16} />
                  </Button>
                ) : (
                  <Button
                    disabled={count !== active.length || busy}
                    onClick={() => void submit()}
                  >
                    {busy ? "Calculating…" : "See my scores"}
                  </Button>
                )}
              </div>
            </section>
          )}
          {/* Separate practitioner feedback from the educational therapy glossary. */}
          {page === "Panchakarma" && (
            <>
              <section className="card care">
                <Tag>Consultation</Tag>
                {review?.therapyPlan ? (
                  <>
                    <h3>Practitioner feedback · {date(review.at)}</h3>
                    <p>{review.therapyPlan}</p>
                  </>
                ) : (
                  <>
                    <h3>No consultation outcome recorded</h3>
                    <p>
                      Ask a qualified practitioner about your goals, risks and
                      alternatives. Your questionnaire scores cannot determine
                      suitability.
                    </p>
                  </>
                )}
              </section>
              <section
                className="therapy-grid spaced"
                aria-label="Therapy glossary"
              >
                {therapies.map((therapy) => (
                  <TherapyCard key={therapy.name} therapy={therapy} />
                ))}
              </section>
              <p className="spaced">
                Historical excerpts from Oliver Hellwig’s{" "}
                <a href="https://github.com/OliverHellwig/sanskrit/tree/8aeed5a1343d0e48b64eb32af8c00e8c6eb29359/dcs/data/conllu">
                  Digital Corpus of Sanskrit
                </a>{" "}
                (
                <a href="https://creativecommons.org/licenses/by/4.0/">
                  CC BY 4.0
                </a>
                ) are grouped for study. Do not attempt these procedures
                yourself.
              </p>
            </>
          )}
          {/* A clinician's plan also determines whether meal examples are available. */}
          {page === "Diet & lifestyle" && (
            <>
              {review && (review.dietPlan || review.routine) && (
                <section className="card care">
                  <Tag>
                    {review.status} · {date(review.at)}
                  </Tag>
                  {review.dietPlan && (
                    <>
                      <h3>Your practitioner’s meal plan</h3>
                      <p>{review.dietPlan}</p>
                    </>
                  )}
                  {review.routine && (
                    <>
                      <h3>Your daily routine</h3>
                      <p>{review.routine}</p>
                    </>
                  )}
                </section>
              )}
              <section className="card">
                <h3>Dietary preferences</h3>
                <p>
                  {profile.consent ? profile.diet : "No preferences saved."}
                </p>
                {profile.allergies && (
                  <p>Reported allergies · {profile.allergies}</p>
                )}
                <Button
                  secondary
                  onClick={() => {
                    setResume("Diet & lifestyle");
                    go("Profile & settings");
                  }}
                >
                  Edit dietary preferences
                </Button>
              </section>
              {profile.consent && (
                <WeeklyMenu
                  key={user?.uid ?? "local"}
                  profile={profile}
                  practitionerPlan={review?.dietPlan}
                  busy={busy}
                  notice={setNotice}
                  save={(menu, original, done) =>
                    void run(async () => {
                      if (configured) {
                        await call("saveMenu", { menu, original });
                        if (auth?.currentUser?.uid !== user?.uid) return;
                        // Firestore's snapshot listener supplies the authoritative profile.
                      } else {
                        // Read again inside the write transaction. Another tab may have
                        // changed restrictions or edited a day since this form opened.
                        const saved = await records((previous) => {
                          if (!menuMatches(previous.profile.menu, original))
                            throw Error(
                              "Your saved menu changed. Copy your edits and reload before saving.",
                            );
                          if (
                            menuView(previous.profile, menu, review?.dietPlan)
                              .hidden.length
                          )
                            throw Error(
                              "Dietary preferences changed. Reload and review your menu before saving.",
                            );
                          return {
                            ...previous,
                            profile: { ...previous.profile, menu },
                          };
                        });
                        setProfile(saved.profile);
                      }
                      done();
                      setNotice("Your weekly meal plan is saved.");
                      window.scrollTo(0, 0);
                    })
                  }
                />
              )}
            </>
          )}
          {/* Journal entries share the profile consent gate with assessments. */}
          {page === "Wellness journal" && !profile.consent && (
            <section className="card">
              <h3>Set up your journal</h3>
              <p>Create your profile to start saving check-ins.</p>
              <Button onClick={() => needProfile()}>Set up profile</Button>
            </section>
          )}
          {page === "Wellness journal" && profile.consent && (
            <div className="dashboard-grid">
              <section className="card">
                <Tag>TODAY’S CHECK-IN</Tag>
                <h3>How are you feeling?</h3>
                <p>
                  These observations are separate from your Prakriti assessment.
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!needProfile()) return;
                    const form = e.currentTarget;
                    const f = new FormData(form);
                    void run(async () => {
                      const entry = {
                        sleep: Number(f.get("sleep")),
                        energy: Number(f.get("energy")),
                        digestion: Number(f.get("digestion")),
                        note: String(f.get("note")),
                      };
                      if (configured) await call("addCheckIn", entry);
                      else {
                        const saved = await records((r) => ({
                          ...r,
                          checkins: [
                            {
                              ...entry,
                              id: crypto.randomUUID(),
                              createdAt: new Date().toISOString(),
                            },
                            ...r.checkins,
                          ],
                        }));
                        setCheckins(saved.checkins);
                      }
                      form.reset();
                      window.scrollTo(0, 0);
                      setNotice("Your check-in is saved.");
                    });
                  }}
                >
                  {["Sleep", "Energy", "Digestion"].map((label) => (
                    <label className="field" key={label}>
                      {label}
                      <select
                        name={label.toLowerCase()}
                        required
                        defaultValue=""
                      >
                        <option value="" disabled>
                          Choose a rating
                        </option>
                        {["Very low", "Low", "Okay", "Good", "Very good"].map(
                          (s, i) => (
                            <option key={s} value={i + 1}>
                              {i + 1} — {s}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                  ))}
                  <label className="field">
                    Anything you noticed?
                    <textarea
                      name="note"
                      maxLength={1000}
                      placeholder="A short reflection on your day…"
                    />
                  </label>
                  <Button type="submit" disabled={busy}>
                    Save check-in
                    <Plus size={16} />
                  </Button>
                </form>
              </section>
              <section className="card">
                <h3>Your recent rhythm</h3>
                {checkins.length ? (
                  <>
                    <div
                      className="trend"
                      aria-label="Energy scores for the last seven check-ins"
                    >
                      {checkins
                        .slice(0, 7)
                        .reverse()
                        .map((c) => (
                          <div key={c.id}>
                            <b>{c.energy}/5</b>
                            <i style={{ height: `${c.energy * 22}px` }} />
                            <small>
                              {new Date(c.createdAt).toLocaleDateString(
                                "en-IN",
                                { day: "numeric", month: "short" },
                              )}
                            </small>
                          </div>
                        ))}
                    </div>
                    <p className="muted">
                      Self-reported energy · last seven entries
                    </p>
                    {checkins.slice(0, 10).map((c) => (
                      <article className="journal-entry" key={c.id}>
                        <b>{date(c.createdAt)}</b>
                        <p>
                          Sleep {c.sleep}/5 · Energy {c.energy}/5 · Digestion{" "}
                          {c.digestion}/5
                        </p>
                        {c.note && <p>{c.note}</p>}
                      </article>
                    ))}
                  </>
                ) : (
                  <div className="empty">
                    <Sun size={36} />
                    <h3>Your story starts here.</h3>
                    <p>Save your first check-in to begin noticing patterns.</p>
                  </div>
                )}
              </section>
            </div>
          )}
          {/* Library search works without an account. Sending a question requires a separate opt-in. */}
          {page === "AI companion" && (
            <section className="card chat-card">
              <div className="card-head">
                <span className="stat-icon mint">
                  <Sparkles />
                </span>
                <div>
                  <h3>
                    {aiEnabled
                      ? "Meet your Ayurveda companion"
                      : "Ayurveda reference library"}
                  </h3>
                  <p>
                    {aiEnabled
                      ? (localWorkspace
                          ? "MedGemma 1.5"
                          : "Amazon Bedrock · Gemma 3 12B") +
                        " · Source selection and word meanings"
                      : "Search the reference library on this device"}
                  </p>
                </div>
              </div>
              <div className="book-tools">
                {assistantAvailable && (
                  <label>
                    <input
                      disabled={busy}
                      type="checkbox"
                      checked={useAssistant}
                      onChange={(e) => {
                        setUseAssistant(e.target.checked);
                        setMessages([]);
                      }}
                    />{" "}
                    Send questions to {provider} for cited passages
                  </label>
                )}
                <label className="field">
                  Search within
                  <select
                    aria-label="Search within"
                    value={book}
                    onChange={(e) => setBook(e.target.value)}
                  >
                    <option value="">
                      All {catalog.books.length} texts and references
                    </option>
                    {catalog.books.map((b, i) => (
                      <option key={b.title} value={i}>
                        {b.title} · {b.chapters} chapters
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  Oliver Hellwig,{" "}
                  <a
                    href="https://github.com/OliverHellwig/sanskrit/tree/master/dcs/data/conllu"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Digital Corpus of Sanskrit
                  </a>{" "}
                  ·{" "}
                  <a href="https://creativecommons.org/licenses/by/4.0/">
                    CC BY 4.0
                  </a>
                  . Indexed excerpts from available chapters. Historical
                  passages are for study only.
                </p>
              </div>
              <div className="chat-messages" aria-live="polite">
                {!messages.length && (
                  <div className="chat-welcome">
                    <Sprout size={42} />
                    <h2>Search the Ayurvedic texts</h2>
                    <p>
                      Search in Devanagari or Romanized Sanskrit, or try English
                      keywords such as sleep and digestion. Highlighted lines
                      show individual word meanings from the corpus.
                    </p>
                    <div className="suggestions">
                      {["Sleep", "Digestion", "Vata and Pitta"].map((s) => (
                        <button key={s} onClick={() => void chat(s)}>
                          {s}
                          <Plus size={14} />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {messages.map((m, i) => (
                  <article key={i} className={`message ${m.role}`}>
                    <small>
                      {m.role === "user"
                        ? "YOU"
                        : aiEnabled
                          ? "VEAYOS COMPANION"
                          : "REFERENCE RESULTS"}
                    </small>
                    <p>{m.text}</p>
                    {m.sources && (
                      <div className="sources">
                        {m.sources.map((s) => (
                          <div key={s.id}>
                            {s.url ? (
                              <a
                                key={s.id}
                                href={s.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                [{s.id}] {s.title}
                                <ArrowUpRight size={13} />
                              </a>
                            ) : (
                              <span key={s.id}>
                                [{s.id}] {s.title}
                              </span>
                            )}
                            {s.evidence?.map((hit) => (
                              <div key={hit.word} className="sense-note">
                                {hit.related && (
                                  <small>
                                    Related term for “{hit.word}” in this
                                    sentence
                                  </small>
                                )}
                                <a
                                  href={s.url.split("#")[0] + "#L" + hit.line}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  <span lang="sa-Latn">{hit.lemma}</span> ·{" "}
                                  {hit.gloss} · Line {hit.line}
                                </a>
                                <p lang="sa-Latn">{hit.sentence}</p>
                              </div>
                            ))}
                            {!!s.previews?.length && (
                              <div className="library-excerpts">
                                <small>Library excerpts</small>
                                {s.previews.map((quote) => (
                                  <blockquote key={quote} lang="sa-Latn">
                                    {quote}
                                  </blockquote>
                                ))}
                              </div>
                            )}
                            {s.quotes?.map((quote) => (
                              <blockquote
                                key={quote}
                                lang={s.id.startsWith("dcs") ? "sa-Latn" : "en"}
                              >
                                {quote}
                              </blockquote>
                            ))}
                            {s.text &&
                            (s.evidence?.length ||
                              s.previews?.length ||
                              s.quotes?.length) ? (
                              <details>
                                <summary>Read full passage</summary>
                                <p
                                  lang={
                                    s.id.startsWith("dcs") ? "sa-Latn" : "en"
                                  }
                                >
                                  {s.text}
                                </p>
                              </details>
                            ) : (
                              s.text && (
                                <p
                                  lang={
                                    s.id.startsWith("dcs") ? "sa-Latn" : "en"
                                  }
                                >
                                  {s.text}
                                </p>
                              )
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </article>
                ))}
                {busy && (
                  <p role="status">
                    {aiEnabled
                      ? provider +
                        " is reviewing the references. The first reply may take longer."
                      : "Looking through the references…"}
                  </p>
                )}
              </div>
              <form
                className="chat-input"
                onSubmit={(e) => {
                  e.preventDefault();
                  void chat();
                }}
              >
                <input
                  aria-label="Your question"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={2000}
                  placeholder="Ask about Ayurveda or your assessment…"
                />
                <button
                  aria-label="Send question"
                  disabled={busy || !message.trim()}
                >
                  <Send size={20} />
                </button>
              </form>
              <p className="chat-disclaimer">
                {aiEnabled
                  ? provider +
                    " receives one question at a time. Quotes are checked against the source. Interpretations may be wrong. Do not use them for treatment decisions."
                  : "Search runs locally. Only matching reference excerpts are shown."}
              </p>
            </section>
          )}
          {/* Render stored results with the question set used when they were submitted. */}
          {page === "My records" && (
            <>
              {!assessments.length ? (
                <section className="card empty">
                  <ClipboardList size={40} />
                  <h2>Your next chapter starts with a question.</h2>
                  <p>
                    Complete an assessment to see your scores and download a
                    report.
                  </p>
                  <Button onClick={() => go("My assessment")}>
                    Start my assessment
                  </Button>
                </section>
              ) : (
                assessments.map((a) => (
                  <section className="card record" key={a.id}>
                    <div className="card-head">
                      <div>
                        <Tag>{a.review?.status || "UNREVIEWED"}</Tag>
                        <h3>
                          {a.pattern
                            ? a.pattern + " questionnaire pattern"
                            : a.dominant
                              ? `${a.dominant}-leaning questionnaire pattern`
                              : "No clear dominant pattern"}
                        </h3>
                        <p>
                          {date(a.createdAt)} · {a.version}
                        </p>
                      </div>
                      <Button
                        secondary
                        onClick={() => void run(async () => report(a, profile))}
                      >
                        <Download size={16} />
                        PDF report
                      </Button>
                    </div>
                    <Distribution assessment={a} />
                    <p>
                      {a.method}.{" "}
                      {a.needsReview
                        ? "Review this pattern with a practitioner."
                        : "Discuss this pattern with a practitioner."}
                    </p>
                    {a.ml && (
                      <p>
                        Model {a.ml.version}: {a.ml.predicted}.{" "}
                        {DOSHAS.map(
                          (d) =>
                            d +
                            " " +
                            (a.ml!.probabilities[d] * 100).toFixed(1) +
                            "%",
                        ).join(" · ")}
                        .{" "}
                        {a.ml.disagreement
                          ? "Model and questionnaire disagree."
                          : "Model and questionnaire agree."}{" "}
                        These probabilities are not clinical confidence.
                      </p>
                    )}
                    <TrainingEvidence record={a} />
                    {isBpi(a.answers) && <p>{explainSensitivity(a)}</p>}
                    {a.review && (
                      <div className="alert">
                        <strong>Practitioner feedback: </strong>
                        {a.review.note}
                        {a.review.followUpDay && (
                          <p>
                            Suggested follow-up ·{" "}
                            {date(a.review.followUpDay + "T12:00:00")}
                          </p>
                        )}
                        {a.review.correctedLabel &&
                          ` · Corrected label: ${a.review.correctedLabel}`}
                      </div>
                    )}
                    {isBpi(a.answers) && <Evaluation version={a.version} />}
                    <details>
                      <summary>What contributed to this result?</summary>
                      <div className="response-list">
                        {questionsFor(a.answers).map((q) => (
                          <div key={q.id}>
                            <span>{q.title}</span>
                            <b>{q.options[a.answers[q.id]]}</b>
                            <Tag>{DOSHAS[a.answers[q.id]]}</Tag>
                          </div>
                        ))}
                      </div>
                    </details>
                  </section>
                ))
              )}
            </>
          )}
          {/* Profile consent, practitioner sharing and model access are independent choices. */}
          {page === "Profile & settings" && (
            <div className="dashboard-grid">
              <section className="card">
                <h3>Your personal profile</h3>
                <p>
                  For adults 18 and over. Sharing is optional and can be
                  revoked.
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (configured && !user) {
                      setAccount(true);
                      return;
                    }
                    const f = new FormData(e.currentTarget);
                    const p = {
                      ...profile,
                      name: String(f.get("name")),
                      age: Number(f.get("age")),
                      diet: String(f.get("diet")) as Profile["diet"],
                      allergies: String(f.get("allergies")),
                      history: String(f.get("history")),
                      // Practitioner links are established only via acceptPatientInvite; profile
                      // saves preserve the current link (or server clears it when consent is off).
                      practitionerId: profile.practitionerId,
                      consent: f.get("consent") === "on",
                      medGemmaConsent: localWorkspace && f.has(consentField),
                      bedrockConsent: !localWorkspace && f.has(consentField),
                    };
                    void run(async () => {
                      if (!p.name.trim()) throw new Error("Enter your name.");
                      p.name = p.name.trim();
                      // Leave the independently managed menu out of profile writes.
                      const { menu: _menu, ...fields } = p;
                      if (configured) {
                        await call("saveProfile", fields);
                        if (auth?.currentUser?.uid !== user?.uid) return;
                        setProfile((current) => ({ ...current, ...fields }));
                      } else {
                        const saved = await records((r) => {
                          const nextProfile = { ...r.profile, ...fields };
                          const added: ConsentEvent[] = consentTransitions(
                            r.profile,
                            nextProfile,
                          ).map(({ purpose, action }) => ({
                            id: crypto.randomUUID(),
                            purpose,
                            action,
                            noticeVersion: CONSENT_NOTICES[purpose].version,
                            recordedAt: new Date().toISOString(),
                          }));
                          return {
                            ...r,
                            profile: nextProfile,
                            consents: [...added, ...(r.consents ?? [])],
                          };
                        });
                        setProfile(saved.profile);
                        setConsents(saved.consents ?? []);
                      }
                      if (resume) go(resume);
                      else go("Overview");
                      setNotice("Profile saved.");
                    });
                  }}
                  key={
                    profile.name +
                    String(profile.consent) +
                    String(profile[consentField]) +
                    profile.practitionerId
                  }
                >
                  <label className="field">
                    Name
                    <input
                      name="name"
                      required
                      maxLength={100}
                      defaultValue={profile.name}
                      placeholder="What should we call you?"
                    />
                  </label>
                  <div className="form-row">
                    <label className="field">
                      Age
                      <input
                        name="age"
                        type="number"
                        min="18"
                        max="120"
                        required
                        defaultValue={
                          profile.consent || profile.name ? profile.age : ""
                        }
                      />
                    </label>
                    <label className="field">
                      Dietary preference
                      <select name="diet" defaultValue={profile.diet}>
                        <option>Vegetarian</option>
                        <option>Vegan</option>
                        <option>Omnivore</option>
                      </select>
                    </label>
                  </div>
                  <label className="field">
                    Food allergies
                    <input
                      name="allergies"
                      maxLength={1000}
                      defaultValue={profile.allergies}
                      placeholder="Leave blank if none"
                    />
                  </label>
                  <label className="field">
                    Health conditions, medicines, or restrictions
                    <textarea
                      name="history"
                      maxLength={3000}
                      defaultValue={profile.history}
                      placeholder="Optional"
                    />
                  </label>
                  {/* Option A active: practitioner links are added via the invite card on the right.
                      Option B (commented alternative): render a "Request practitioner access" input
                      here that creates a pending request for doctor approval instead of an invite code. */}
                  <label className="checkbox">
                    <input
                      name="consent"
                      type="checkbox"
                      required
                      defaultChecked={profile.consent}
                    />
                    <span>
                      I consent to storing my profile and assessments{" "}
                      {configured
                        ? localWorkspace
                          ? "in this local test workspace"
                          : "in this Firebase project"
                        : "on this device in this browser"}
                      . I understand this prototype is not a diagnosis.
                    </span>
                  </label>
                  {assistantAvailable && (
                    <label className="checkbox">
                      <input
                        name={consentField}
                        type="checkbox"
                        defaultChecked={profile[consentField]}
                      />
                      <span>
                        I agree to send my questions and retrieved passages to{" "}
                        {localWorkspace
                          ? "MedGemma on this computer"
                          : "Amazon Bedrock (Gemma 3 12B, Mumbai)"}
                        . My profile and assessment answers are not
                        automatically included. Keep identifying details out of
                        questions.
                      </span>
                    </label>
                  )}
                  <Button type="submit" disabled={busy}>
                    Save profile
                    <Check size={16} />
                  </Button>
                </form>
              </section>
              <div>
                <section className="card">
                  <Tag>
                    {configured ? "FIREBASE WORKSPACE" : "ON THIS DEVICE"}
                  </Tag>
                  <h3>{configured ? "Your account" : "Personal records"}</h3>
                  <p>
                    {configured
                      ? user
                        ? user.email
                        : "Sign in to save your records securely."
                      : "Records are stored only in this browser. Anyone with access to this browser profile can see them. Clearing site data removes them. Export a copy before switching devices."}
                  </p>
                  {localWorkspace && (
                    <p>
                      Local emulator workspace. Use test data only. Access is
                      limited to this computer’s emulator services. Sign out to
                      switch accounts.
                    </p>
                  )}
                  {user && <p className="uid">User ID: {user.uid}</p>}
                  {configured && (
                    <Button
                      secondary
                      onClick={() =>
                        user ? void signOut(auth!) : setAccount(true)
                      }
                    >
                      {user ? (
                        <>
                          <LogOut size={16} />
                          Sign out
                        </>
                      ) : (
                        "Sign in"
                      )}
                    </Button>
                  )}
                  <div className="config-list">
                    <span>
                      <Check size={15} />
                      21-item BPI adaptation
                    </span>
                    <span>
                      <Check size={15} />
                      Reports and wellness journal
                    </span>
                    {configured && (
                      <span>
                        <ShieldCheck size={15} />
                        Practitioner review
                      </span>
                    )}
                  </div>
                </section>
                {/* Separate from the Profile form so users can accept a practitioner invite
                    or withdraw sharing without overwriting other profile fields. */}
                {configured && user && (
                  <section className="card spaced">
                    <h3>Practitioner invite</h3>
                    {profile.practitionerId ? (
                      <>
                        <p>
                          Linked practitioner:{" "}
                          <span className="uid">{profile.practitionerId}</span>
                        </p>
                        <button
                          type="button"
                          className="danger-button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await call("withdrawConsent", {
                                purpose:
                                  "practitioner_sharing" satisfies ConsentPurpose,
                              });
                              setNotice("Practitioner sharing withdrawn.");
                            })
                          }
                        >
                          Disconnect practitioner
                        </button>
                      </>
                    ) : (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const code = inviteCodeInput.trim();
                          if (!code) return;
                          void run(async () => {
                            if (!profile.consent)
                              throw new Error(
                                "Save your profile and consent first.",
                              );
                            const res = await call<{
                              ok: boolean;
                              practitionerId: string;
                            }>("acceptPatientInvite", { code });
                            setProfile((current) => ({
                              ...current,
                              practitionerId: res.practitionerId,
                            }));
                            setInviteCodeInput("");
                            setNotice("Practitioner sharing enabled.");
                          });
                        }}
                      >
                        <p>
                          Enter the single-use invite code from your practitioner
                          to share your profile and assessments.
                        </p>
                        <label className="field">
                          Invite code
                          <input
                            name="inviteCode"
                            required
                            maxLength={32}
                            disabled={busy}
                            value={inviteCodeInput}
                            onChange={(e) => setInviteCodeInput(e.target.value)}
                            placeholder="e.g. ABCD2345EF"
                          />
                        </label>
                        <Button
                          type="submit"
                          disabled={busy || !inviteCodeInput.trim()}
                        >
                          Accept invite
                          <Check size={16} />
                        </Button>
                      </form>
                    )}
                  </section>
                )}
                {/* Separate from the Profile form so users can withdraw any DPDPA purpose
                    in one click without overwriting other profile settings or re-granting consent. */}
                <section className="card spaced">
                  <h3>Consent and privacy</h3>
                  <p>
                    Withdraw any consent with one click. Withdrawing storage
                    consent stops assessment writes, practitioner sharing, and
                    AI use while keeping export and deletion available.
                  </p>
                  <p>Privacy and grievance contact: contact@veayos.com</p>
                  <div className="clinic-members">
                    <div className="clinic-row">
                      <div>
                        <strong>Storage</strong>
                        <span className="tag">
                          {profile.consent ? "ACTIVE" : "WITHDRAWN"}
                        </span>
                      </div>
                      {profile.consent && (
                        <button
                          type="button"
                          className="danger-button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              if (configured) {
                                await call("withdrawConsent", {
                                  purpose: "storage" satisfies ConsentPurpose,
                                });
                              } else {
                                const saved = await records((r) => ({
                                  ...r,
                                  profile: { ...r.profile, consent: false },
                                  consents: [
                                    {
                                      id: crypto.randomUUID(),
                                      purpose: "storage",
                                      action: "withdrawn",
                                      noticeVersion:
                                        CONSENT_NOTICES.storage.version,
                                      recordedAt: new Date().toISOString(),
                                    },
                                    ...(r.consents ?? []),
                                  ],
                                }));
                                setProfile(saved.profile);
                                setConsents(saved.consents ?? []);
                              }
                              setNotice("Storage consent withdrawn.");
                            })
                          }
                        >
                          Withdraw storage consent
                        </button>
                      )}
                    </div>
                    {configured && (
                      <div className="clinic-row">
                        <div>
                          <strong>Practitioner sharing</strong>
                          <span className="tag">
                            {profile.practitionerId ? "ACTIVE" : "WITHDRAWN"}
                          </span>
                        </div>
                        {profile.practitionerId && (
                          <button
                            type="button"
                            className="danger-button"
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await call("withdrawConsent", {
                                  purpose:
                                    "practitioner_sharing" satisfies ConsentPurpose,
                                });
                                setNotice("Practitioner sharing withdrawn.");
                              })
                            }
                          >
                            Withdraw sharing
                          </button>
                        )}
                      </div>
                    )}
                    {assistantAvailable && (
                      <div className="clinic-row">
                        <div>
                          <strong>{provider} AI</strong>
                          <span className="tag">
                            {profile[consentField] ? "ACTIVE" : "WITHDRAWN"}
                          </span>
                        </div>
                        {profile[consentField] && (
                          <button
                            type="button"
                            className="danger-button"
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await call("withdrawConsent", {
                                  purpose: (localWorkspace
                                    ? "medgemma"
                                    : "bedrock") satisfies ConsentPurpose,
                                });
                                setUseAssistant(false);
                                setNotice(provider + " consent withdrawn.");
                              })
                            }
                          >
                            Withdraw AI consent
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {/* Render append-only consent audit events (stored server-side on grant/withdrawal). */}
                  {!!consents.length && (
                    <details className="spaced">
                      <summary>Consent history ({consents.length})</summary>
                      <div className="consent-log">
                        {consents.slice(0, 20).map((c) => (
                          <div key={c.id}>
                            <b>
                              {CONSENT_NOTICES[c.purpose]?.label || c.purpose} ·{" "}
                              {c.action}
                            </b>
                            <small>
                              {c.noticeVersion}
                              {c.recordedAt ? " · " + date(c.recordedAt) : ""}
                            </small>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </section>
                <section className="card spaced">
                  <h3>Your data, your choice</h3>
                  <p>
                    Download your records as a JSON file or permanently remove
                    them.
                  </p>
                  <div className="stack">
                    {/* Cloud exports include nested records. Local exports use the current browser state. */}
                    <Button
                      secondary
                      disabled={busy}
                      onClick={() =>
                        void run(async () =>
                          downloadJSON(
                            configured
                              ? await call("exportData")
                              : {
                                  profile,
                                  assessments,
                                  checkins,
                                  answers,
                                  consents,
                                },
                          ),
                        )
                      }
                    >
                      <Download size={16} />
                      Export my data
                    </Button>
                    <button
                      className="danger-button"
                      disabled={busy}
                      onClick={() => {
                        if (
                          !window.confirm(
                            configured
                              ? "Permanently delete your account and all records? This cannot be undone."
                              : "Permanently remove all VEAYOS records from this browser?",
                          )
                        )
                          return;
                        void run(async () => {
                          if (configured) {
                            await call("deleteAccount");
                            await signOut(auth!);
                          } else await records(() => null);
                          setProfile(emptyProfile);
                          setAssessments([]);
                          setCheckins([]);
                          setConsents([]);
                          setAnswers({});
                          setMessages([]);
                          setStep(0);
                          go("Overview");
                          setNotice("Your records have been deleted.");
                        });
                      }}
                    >
                      {configured
                        ? "Delete account and records"
                        : "Delete local records"}
                    </button>
                  </div>
                </section>
                <section className="card spaced">
                  <h3>About this prototype</h3>
                  <p>
                    Questionnaire scores describe your selected answers. The
                    questionnaire has not been clinically validated.
                  </p>
                  <Evaluation />
                  <a
                    className="source-link"
                    href="/study.html"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open separate study forms without predictions
                  </a>
                  {sources
                    .filter((s) => s.url)
                    .map((s) => (
                      <a
                        className="source-link"
                        key={s.id}
                        href={s.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {s.title}
                        <ArrowUpRight size={14} />
                      </a>
                    ))}
                </section>
              </div>
            </div>
          )}
          {/* The server checks practitioner claims, active clinic plan, and accepted invites. */}
          {page === "Practitioner" && (
            <>
              <div className="alert">
                Only patients who accepted an invite from you and kept storage
                consent active appear here. Reviews are audited; corrections do
                not overwrite original model outputs.
              </div>
              <section className="card spaced">
                <h3>Invite a patient</h3>
                <p>
                  Generate a single-use invite code (valid for 7 days) so a
                  patient can link their profile and consent to share records.
                </p>
                <div className="stack">
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const invite = await call<{
                          code: string;
                          expiresAt: string;
                        }>("createPatientInvite");
                        setActiveInvite(invite);
                        setNotice("Patient invite code generated.");
                      })
                    }
                  >
                    Generate invite code
                    <Plus size={16} />
                  </Button>
                  {activeInvite && (
                    <div className="clinic-row">
                      <div>
                        <strong className="uid">{activeInvite.code}</strong>
                        <small>
                          Expires {date(activeInvite.expiresAt)} · Link:{" "}
                          {window.location.origin}/?invite={activeInvite.code}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="danger-button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await call("revokePatientInvite", {
                              code: activeInvite.code,
                            });
                            setActiveInvite(null);
                            setNotice("Invite code revoked.");
                          })
                        }
                      >
                        Revoke invite
                      </button>
                    </div>
                  )}
                </div>
              </section>
              {!patients.length && (
                <section className="card empty">
                  <h3>No shared patients yet.</h3>
                  <p>
                    Generate an invite code above and share it with your patient.
                  </p>
                </section>
              )}
              {patients.map((p) => (
                <section className="card spaced" key={p.uid}>
                  <h3>{p.profile.name}</h3>
                  <p>
                    {p.profile.age} years · {p.profile.diet}
                  </p>
                  <p>
                    Allergies: {p.profile.allergies || "None reported"} ·
                    History: {p.profile.history || "None provided"}
                  </p>
                  {p.assessments.map((a) => (
                    <form
                      className="review-form"
                      key={a.id}
                      onSubmit={(e) => {
                        // Reload the shared patient list only after the review and audit
                        // write succeeds.
                        e.preventDefault();
                        const f = new FormData(e.currentTarget);
                        void run(async () => {
                          await call("reviewAssessment", {
                            patientId: p.uid,
                            assessmentId: a.id,
                            note: f.get("note"),
                            dietPlan: f.get("dietPlan"),
                            routine: f.get("routine"),
                            therapyPlan: f.get("therapyPlan"),
                            ...(f.get("followUpDay")
                              ? { followUpDay: f.get("followUpDay") }
                              : {}),
                            status: f.get("status"),
                            ...(f.get("correctedLabel")
                              ? { correctedLabel: f.get("correctedLabel") }
                              : {}),
                          });
                          setPatients(await call<Patient[]>("listPatients"));
                          setNotice("Review saved with an audit entry.");
                        });
                      }}
                    >
                      <h4>
                        {date(a.createdAt)} ·{" "}
                        {a.pattern || a.dominant || "Indeterminate"}
                      </h4>
                      <Distribution assessment={a} />
                      <TrainingEvidence record={a} />
                      <details>
                        <summary>Assessment responses</summary>
                        {questionsFor(a.answers).map((q) => (
                          <p key={q.id}>
                            {q.title}: {q.options[a.answers[q.id]]}
                          </p>
                        ))}
                      </details>
                      <label className="field">
                        Review note
                        <textarea
                          name="note"
                          required
                          maxLength={5000}
                          defaultValue={a.review?.note}
                        />
                      </label>
                      <label className="field">
                        Personalized meal plan and substitutions
                        <textarea
                          name="dietPlan"
                          maxLength={4000}
                          defaultValue={a.review?.dietPlan}
                        />
                      </label>
                      <label className="field">
                        Daily routine
                        <textarea
                          name="routine"
                          maxLength={2000}
                          defaultValue={a.review?.routine}
                        />
                      </label>
                      <label className="field">
                        Panchakarma consultation outcome
                        <textarea
                          name="therapyPlan"
                          maxLength={2000}
                          defaultValue={a.review?.therapyPlan}
                        />
                      </label>
                      <label className="field">
                        Suggested follow-up day
                        <input
                          type="date"
                          name="followUpDay"
                          defaultValue={a.review?.followUpDay}
                        />
                        <small>
                          Only saved when the status is Follow-up needed.
                        </small>
                      </label>
                      <div className="form-row">
                        <label className="field">
                          Status
                          <select
                            name="status"
                            defaultValue={
                              a.review?.status || "Follow-up needed"
                            }
                          >
                            <option>Follow-up needed</option>
                            <option>Reviewed</option>
                          </select>
                        </label>
                        <label className="field">
                          Corrected label (optional)
                          <select
                            name="correctedLabel"
                            defaultValue={a.review?.correctedLabel || ""}
                          >
                            <option value="">No correction</option>
                            {(isBpi(a.answers)
                              ? [
                                  ...DOSHAS,
                                  "Vata-Pitta",
                                  "Vata-Kapha",
                                  "Pitta-Kapha",
                                  "Sama",
                                ]
                              : DOSHAS
                            ).map((d) => (
                              <option key={d}>{d}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <Button type="submit" disabled={busy}>
                        Save review
                      </Button>
                    </form>
                  ))}
                </section>
              ))}
            </>
          )}
          {/* Only approved entries become available to reference searches. */}
          {page === "Knowledge admin" && (
            <section className="card">
              <h3>Publish a reviewed reference</h3>
              <p>
                Approved references become available to the assistant. Keep
                excerpts concise, attributed, and clinically reviewed. Every
                change is audited.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void run(async () => {
                    await call("manageKnowledge", {
                      id: f.get("id"),
                      title: f.get("title"),
                      url: f.get("url"),
                      text: f.get("text"),
                      approved: f.get("approved") === "on",
                    });
                    setNotice("Reference saved.");
                  });
                }}
              >
                <label className="field">
                  Reference ID
                  <input name="id" required maxLength={80} />
                </label>
                <label className="field">
                  Title
                  <input name="title" required maxLength={200} />
                </label>
                <label className="field">
                  Source URL
                  <input
                    type="url"
                    name="url"
                    required
                    placeholder="https://…"
                  />
                </label>
                <label className="field">
                  Reviewed excerpt
                  <textarea
                    name="text"
                    required
                    minLength={20}
                    maxLength={5000}
                  />
                </label>
                <label className="checkbox">
                  <input type="checkbox" name="approved" />
                  <span>Approved for retrieval</span>
                </label>
                <Button type="submit" disabled={busy}>
                  Save reference
                </Button>
              </form>
            </section>
          )}
          {page === "Clinic & billing" && configured && user && (
            <ClinicBilling
              user={user}
              busy={busy}
              run={run}
              setNotice={setNotice}
              onRoleRefresh={async () => {
                const token = await user.getIdTokenResult(true);
                if (auth?.currentUser?.uid !== user.uid) return;
                setRoles(
                  ["practitioner", "admin"].filter(
                    (r) => token.claims[r] === true,
                  ),
                );
              }}
            />
          )}
          <footer>
            <span>
              <Sprout size={16} />
              VEAYOS · Smarter care. Better outcomes.
            </span>
            <span>Privacy and grievance contact: contact@veayos.com</span>
            <span>Educational prototype · Not a medical diagnosis</span>
          </footer>
        </div>
      </main>
      {account && (
        <div className="modal-backdrop">
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="auth-title"
          >
            <button
              className="modal-close icon-button"
              aria-label="Close sign in"
              onClick={() => setAccount(false)}
            >
              <X />
            </button>
            <span className="stat-icon mint">
              <Sprout />
            </span>
            <h2 id="auth-title">
              {register ? "Create your space." : "Welcome back."}
            </h2>
            <p>Save your assessments and continue your wellness journey.</p>
            {error && (
              <div className="alert error" role="alert">
                {error}
              </div>
            )}
            {/* The auth listener handles loading records after either sign-in or registration. */}
            <form
              onSubmit={(e: FormEvent<HTMLFormElement>) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run(async () => {
                  const action = register
                    ? createUserWithEmailAndPassword
                    : signInWithEmailAndPassword;
                  await action(
                    auth!,
                    String(f.get("email")),
                    String(f.get("password")),
                  );
                  setAccount(false);
                });
              }}
            >
              <label className="field">
                Email
                <input
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                />
              </label>
              <label className="field">
                Password
                <input
                  name="password"
                  type="password"
                  minLength={8}
                  required
                  autoComplete={register ? "new-password" : "current-password"}
                />
              </label>
              <Button type="submit" disabled={busy}>
                {busy
                  ? "Please wait…"
                  : register
                    ? "Create account"
                    : "Sign in"}
              </Button>
            </form>
            <button
              className="text-link spaced"
              onClick={() => {
                setRegister(!register);
                setError("");
              }}
            >
              {register
                ? "Already have an account? Sign in"
                : "New here? Create an account"}
            </button>
            <button
              className="text-link spaced"
              onClick={() => {
                const email = window.prompt("Enter your account email");
                if (email)
                  void run(async () => {
                    await sendPasswordResetEmail(auth!, email);
                    setNotice(
                      "If this email has an account, a reset link will be sent.",
                    );
                    setAccount(false);
                  });
              }}
            >
              Reset password
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
