// On-device Sanskrit reference search and practitioner-only AI companion chat.
import type { Dispatch, SetStateAction } from "react";
import type { User } from "firebase/auth";
import { ArrowUpRight, Plus, Send, Sparkles, Sprout } from "lucide-react";
import catalog from "../../shared/catalog.json";
import { sources, type Profile } from "../../shared/domain";
import { excerptSelector } from "../../shared/excerpts";
import { describeMatches, type Evidence, type Reference } from "../../shared/library";
import { call, localWorkspace } from "../firebase";
import { searchBooks } from "../library";

export type AssistantMessage = {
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
};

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

export default function LibraryAssistantPage({
  user,
  profile,
  assistantAvailable,
  aiEnabled,
  useAssistant,
  setUseAssistant,
  provider,
  consentField,
  book,
  setBook,
  message,
  setMessage,
  messages,
  setMessages,
  busy,
  run,
  setAccount,
  setResume,
  go,
  setNotice,
}: {
  user: User | null;
  profile: Profile;
  assistantAvailable: boolean;
  aiEnabled: boolean;
  useAssistant: boolean;
  setUseAssistant: (v: boolean) => void;
  provider: string;
  consentField: "medGemmaConsent" | "bedrockConsent";
  book: string;
  setBook: (b: string) => void;
  message: string;
  setMessage: (m: string) => void;
  messages: AssistantMessage[];
  setMessages: Dispatch<SetStateAction<AssistantMessage[]>>;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  setAccount: (v: boolean) => void;
  setResume: (p: string) => void;
  go: (p: string) => void;
  setNotice: (text: string) => void;
}) {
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
        // An empty selection searches the whole library. Book index zero is a valid selection.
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
        ...(book === "" ? {} : { book: Number(book) }),
        provider: localWorkspace ? "medgemma" : "bedrock",
      });
      setMessages((m) => [
        ...m,
        { role: "assistant", text: result.text, sources: result.sources },
      ]);
    });
  }

  return (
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
          <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.
          Indexed excerpts from available chapters. Historical passages are for
          study only.
        </p>
      </div>
      <div className="chat-messages" aria-live="polite">
        {!messages.length && (
          <div className="chat-welcome">
            <Sprout size={42} />
            <h2>Search the Ayurvedic texts</h2>
            <p>
              Search in Devanagari or Romanized Sanskrit, or try English
              keywords such as sleep and digestion. Highlighted lines show
              individual word meanings from the corpus.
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
                            Related term for “{hit.word}” in this sentence
                          </small>
                        )}
                        <a
                          href={s.url.split("#")[0] + "#L" + hit.line}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <span lang="sa-Latn">{hit.lemma}</span> · {hit.gloss} ·
                          Line {hit.line}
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
                        <p lang={s.id.startsWith("dcs") ? "sa-Latn" : "en"}>
                          {s.text}
                        </p>
                      </details>
                    ) : (
                      s.text && (
                        <p lang={s.id.startsWith("dcs") ? "sa-Latn" : "en"}>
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
        <button aria-label="Send question" disabled={busy || !message.trim()}>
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
  );
}
