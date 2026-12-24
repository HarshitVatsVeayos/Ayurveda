// Educational Panchakarma glossary and consultation outcome view.
import { useState } from "react";
import { therapies, type Assessment } from "../../shared/domain";
import { searchBooks } from "../library";
import { Button, Tag, date } from "../components/ui";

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

export default function PanchakarmaPage({
  review,
}: {
  review: Assessment["review"];
}) {
  return (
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
      <section className="therapy-grid spaced" aria-label="Therapy glossary">
        {therapies.map((therapy) => (
          <TherapyCard key={therapy.name} therapy={therapy} />
        ))}
      </section>
      <p className="spaced">
        Historical excerpts from Oliver Hellwig’s{" "}
        <a href="https://github.com/OliverHellwig/sanskrit/tree/8aeed5a1343d0e48b64eb32af8c00e8c6eb29359/dcs/data/conllu">
          Digital Corpus of Sanskrit
        </a>{" "}
        (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>)
        are grouped for study. Do not attempt these procedures yourself.
      </p>
    </>
  );
}
