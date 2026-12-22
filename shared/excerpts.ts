// Select literal windows before asking either model to rank the sources. In a
// six-sentence passage the second topic can be far from the first one.
import { queryConcepts, type Reference } from "./library.ts";

const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function excerptSelector(question: string) {
  // Approximate inflected endings only for locating text, never for glosses.
  const concepts = Array.from(queryConcepts(question), ([key, words]) => ({
    words,
    terms: key
      .split(" ")
      .map((t) => (t.length >= 4 ? t.replace(/[aiu]$/, "") : t)),
  })).slice(0, 24);
  return (source: Reference) => {
    // An annotation is eligible only if its sentence survives verbatim in this source.
    const tags = (source.evidence ?? []).filter((e) =>
      source.text.includes(e.sentence),
    );
    const windows: {
      text: string;
      meanings: typeof tags;
      topics: typeof concepts;
      sentence: string;
      start: number;
    }[] = [];
    // A slash can occur within an attested sentence. Add each tagged sentence
    // explicitly so a split can never turn a fragment into a new annotation.
    const sentences = new Set([
      ...tags.map((e) => e.sentence),
      ...source.text.split(" / "),
    ]);
    for (const sentence of sentences) {
      const starts = new Set([0, Math.max(0, sentence.length - 180)]);
      const lower = fold(sentence);
      // Candidates are sliced from the original, never from normalized text.
      for (const { terms } of concepts) {
        for (const term of terms) {
          const at = lower.indexOf(term);
          if (at >= 0) starts.add(Math.max(0, at - 65));
        }
      }
      for (const tag of tags) {
        if (tag.sentence !== sentence) continue;
        const at = sentence.toLowerCase().indexOf(tag.lemma.toLowerCase());
        if (at >= 0) starts.add(Math.max(0, at - 65));
      }
      for (const start of starts) {
        const text = sentence.slice(start, start + 180).trim();
        if (text.length < 12) continue;
        // For a shortened window, retain a gloss only if the lemma itself remains
        // visible.
        const meanings = tags.filter(
          (e) =>
            e.sentence === sentence &&
            (text === sentence.trim() ||
              text.toLowerCase().includes(e.lemma.toLowerCase())),
        );
        const normalized = fold(text);
        const topics = concepts.filter(
          ({ terms, words }) =>
            terms.some((t) => normalized.includes(t)) ||
            meanings.some((m) => words.has(m.word)),
        );
        windows.push({ text, meanings, topics, sentence, start });
      }
    }
    const chosen: typeof windows = [];
    const covered = new Set<(typeof concepts)[number]>();
    // Never add a second fragment unless it contributes a distinct topic.
    while (chosen.length < 2) {
      const gain = (w: (typeof windows)[number]) =>
        w.topics.filter((t) => !covered.has(t)).length;
      const best = windows
        .filter((w) =>
          chosen.every(
            (c) =>
              c.sentence !== w.sentence || Math.abs(c.start - w.start) >= 180,
          ),
        )
        .sort(
          (a, b) => gain(b) - gain(a) || b.meanings.length - a.meanings.length,
        )[0];
      if (!best || (chosen.length && !gain(best))) break;
      chosen.push(best);
      for (const t of best.topics) covered.add(t);
    }
    return {
      id: source.id,
      title: source.title.slice(0, 100),
      quotes: chosen.map((w) => w.text),
      meanings: chosen
        .flatMap((w) => w.meanings)
        .slice(0, 4)
        .map(({ lemma, gloss }) => ({ lemma, gloss })),
    };
  };
}
