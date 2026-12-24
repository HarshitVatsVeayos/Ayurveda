// Admin reference publishing view (entries become searchable once approved).
import { call } from "../firebase";
import { Button } from "../components/ui";

export default function KnowledgeAdminPage({
  busy,
  run,
  setNotice,
}: {
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  setNotice: (text: string) => void;
}) {
  return (
    <section className="card">
      <h3>Publish a reviewed reference</h3>
      <p>
        Approved references become available to the assistant. Keep excerpts
        concise, attributed, and clinically reviewed. Every change is audited.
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
          <input type="url" name="url" required placeholder="https://…" />
        </label>
        <label className="field">
          Reviewed excerpt
          <textarea name="text" required minLength={20} maxLength={5000} />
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
  );
}
