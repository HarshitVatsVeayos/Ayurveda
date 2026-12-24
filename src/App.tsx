// Dashboard shell: authentication state, record hydration, lazy-loaded routes, and navigation.
// Personal records live in Firebase or IndexedDB; heavy views load on demand.
import { Suspense, lazy, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
} from "firebase/firestore";
import {
  Activity,
  BookOpen,
  Building2,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Flower2,
  LayoutDashboard,
  MessageCircle,
  PanelLeft,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sprout,
  Utensils,
  X,
} from "lucide-react";
import { assessBpi, isBpi, resumeStep } from "../shared/bpi";
import { type ConsentEvent } from "../shared/consent";
import {
  assess,
  emptyProfile,
  type Answers,
  type Assessment,
  type CheckIn,
  type Profile,
} from "../shared/domain";
import { followupCalendar } from "../shared/followup";
import Dashboard from "./Dashboard";
import { auth, call, configured, db, localWorkspace } from "./firebase";
import { records } from "./records";
import { date, type Patient } from "./components/ui";
import type { AssistantMessage } from "./pages/LibraryAssistantPage";
import type { PaginatedPatients } from "./pages/PractitionerPage";

const AuthModal = lazy(() => import("./components/AuthModal"));
const ClinicBilling = lazy(() => import("./ClinicBilling"));
const AssessmentPage = lazy(() => import("./pages/AssessmentPage"));
const PanchakarmaPage = lazy(() => import("./pages/PanchakarmaPage"));
const DietLifestylePage = lazy(() => import("./pages/DietLifestylePage"));
const JournalPage = lazy(() => import("./pages/JournalPage"));
const LibraryAssistantPage = lazy(() => import("./pages/LibraryAssistantPage"));
const RecordsPage = lazy(() => import("./pages/RecordsPage"));
const ProfilePage = lazy(() => import("./pages/ProfilePage"));
const PractitionerPage = lazy(() => import("./pages/PractitionerPage"));
const KnowledgeAdminPage = lazy(() => import("./pages/KnowledgeAdminPage"));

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

const PAGE_HEADINGS: Record<string, string> = {
  "My assessment":
    "Reflect on your long-term patterns, rather than how you feel today.",
  "Diet & lifestyle":
    "Plan your meals and keep practitioner guidance in one place.",
  Panchakarma:
    "Understand the therapies. Make decisions with a qualified practitioner.",
  "Wellness journal":
    "Notice the small shifts in your everyday wellbeing.",
  "AI companion": "Explore the sources behind your assessment.",
  "My records": "Your assessments, explanations, and practitioner feedback.",
  "Profile & settings": "Your preferences, consent, and privacy controls.",
  "Clinic & billing":
    "Manage your clinic workspace, practitioners, and annual plan.",
};

// Keep account data separate from navigation and transient form state.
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
  const [page, setPage] = useState(
      () => new URLSearchParams(window.location.search).get("page") || "Overview",
    ),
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
  const [messages, setMessages] = useState<AssistantMessage[]>([]),
    [message, setMessage] = useState(""),
    [patients, setPatients] = useState<Patient[]>([]),
    [patientsNextCursor, setPatientsNextCursor] = useState<string | null>(null),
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

  // Preserve the return destination during required profile setup and push browser history
  // state so Back/Forward navigation works without breaking reload behavior.
  function go(p: string) {
    if (p !== "Profile & settings") setResume("");
    window.scrollTo(0, 0);
    setPage(p);
    setMobile(false);
    setError("");
    setNotice("");
    window.history.pushState(
      { page: p },
      "",
      window.location.pathname + window.location.search,
    );
  }

  useEffect(() => {
    const onPopState = (ev: PopStateEvent) => {
      const next =
        typeof ev.state?.page === "string" ? ev.state.page : "Overview";
      setPage(next);
      setMobile(false);
      setError("");
      setNotice("");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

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

  async function reloadPatients() {
    const res = await call<PaginatedPatients>("listPatients", {
      paginated: true,
    });
    setPatients(res.patients);
    setPatientsNextCursor(res.nextCursor);
  }

  async function loadMorePatients() {
    if (!patientsNextCursor) return;
    const res = await call<PaginatedPatients>("listPatients", {
      paginated: true,
      cursor: patientsNextCursor,
    });
    setPatients((prev) => [...prev, ...res.patients]);
    setPatientsNextCursor(res.nextCursor);
  }

  // Clear account-specific state before loading another user's records.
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
      setPatientsNextCursor(null);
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

  // Subscribe to the signed-in user's records and release every listener on an account change.
  useEffect(() => {
    if (!user || !db) return;
    const fail = (e: Error) => setError(e.message);
    const uid = user.uid;
    let receivedDraft = false;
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
                data.recordedAt && typeof data.recordedAt.toDate === "function"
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
      setAnswers({});
      setStep(0);
      go("Overview");
      setNotice("Assessment complete. Your questionnaire scores are ready.");
    });
  }

  if (!loaded)
    return (
      <main className="card" role="status">
        {error || "Opening your records…"}
      </main>
    );

  return (
    <div className={collapsed ? "app-shell collapsed" : "app-shell"}>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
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
              className={page === "Practitioner" ? "nav-item active" : "nav-item"}
              onClick={() => {
                go("Practitioner");
                void run(reloadPatients);
              }}
            >
              <ShieldCheck size={19} />
              Practitioner
            </button>
          )}
          {roles.includes("admin") && (
            <button
              className={
                page === "Knowledge admin" ? "nav-item active" : "nav-item"
              }
              onClick={() => go("Knowledge admin")}
            >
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
      <main id="main-content">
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
                  {PAGE_HEADINGS[page] || "Review and manage your workspace."}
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
          <Suspense
            fallback={
              <section className="card" role="status">
                Loading view…
              </section>
            }
          >
            {page === "My assessment" && (
              <AssessmentPage
                profile={profile}
                draftReady={draftReady}
                answers={answers}
                setAnswers={setAnswers}
                step={step}
                setStep={setStep}
                legacy={legacy}
                setLegacy={setLegacy}
                busy={busy}
                needProfile={needProfile}
                run={run}
                submit={submit}
                setNotice={setNotice}
              />
            )}
            {page === "Panchakarma" && <PanchakarmaPage review={review} />}
            {page === "Diet & lifestyle" && (
              <DietLifestylePage
                user={user}
                profile={profile}
                review={review}
                busy={busy}
                setProfile={setProfile}
                setResume={setResume}
                go={go}
                run={run}
                setNotice={setNotice}
              />
            )}
            {page === "Wellness journal" && (
              <JournalPage
                profile={profile}
                checkins={checkins}
                busy={busy}
                needProfile={needProfile}
                setCheckins={setCheckins}
                run={run}
                setNotice={setNotice}
              />
            )}
            {page === "AI companion" && (
              <LibraryAssistantPage
                user={user}
                profile={profile}
                assistantAvailable={assistantAvailable}
                aiEnabled={aiEnabled}
                useAssistant={useAssistant}
                setUseAssistant={setUseAssistant}
                provider={provider}
                consentField={consentField}
                book={book}
                setBook={setBook}
                message={message}
                setMessage={setMessage}
                messages={messages}
                setMessages={setMessages}
                busy={busy}
                run={run}
                setAccount={setAccount}
                setResume={setResume}
                go={go}
                setNotice={setNotice}
              />
            )}
            {page === "My records" && (
              <RecordsPage
                assessments={assessments}
                profile={profile}
                go={go}
                run={run}
              />
            )}
            {page === "Profile & settings" && (
              <ProfilePage
                user={user}
                profile={profile}
                assessments={assessments}
                checkins={checkins}
                consents={consents}
                answers={answers}
                assistantAvailable={assistantAvailable}
                provider={provider}
                consentField={consentField}
                inviteCodeInput={inviteCodeInput}
                setInviteCodeInput={setInviteCodeInput}
                busy={busy}
                resume={resume}
                go={go}
                run={run}
                setAccount={setAccount}
                setProfile={setProfile}
                setAssessments={setAssessments}
                setCheckins={setCheckins}
                setConsents={setConsents}
                setAnswers={setAnswers}
                setMessages={setMessages}
                setStep={setStep}
                setUseAssistant={setUseAssistant}
                setNotice={setNotice}
              />
            )}
            {page === "Practitioner" && (
              <PractitionerPage
                patients={patients}
                patientsNextCursor={patientsNextCursor}
                activeInvite={activeInvite}
                setActiveInvite={setActiveInvite}
                busy={busy}
                run={run}
                reloadPatients={reloadPatients}
                loadMorePatients={loadMorePatients}
                setNotice={setNotice}
              />
            )}
            {page === "Knowledge admin" && (
              <KnowledgeAdminPage
                busy={busy}
                run={run}
                setNotice={setNotice}
              />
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
          </Suspense>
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
        <Suspense fallback={null}>
          <AuthModal
            register={register}
            setRegister={setRegister}
            error={error}
            setError={setError}
            busy={busy}
            run={run}
            setNotice={setNotice}
            onClose={() => setAccount(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
