import { romanize } from "./sanskrit.ts";
// Shared retrieval for browsers and Firebase. Only the bytes loader differs.
// Index construction and attribution are in ml/books.py and shared/catalog.json.
export type Evidence = {
  // A related lemma is only matched in this specific tagged sentence.
  related?: boolean;
  word: string;
  lemma: string;
  gloss: string;
  sense: number;
  line: number;
  sentence: string;
};
export type Reference = {
  evidence?: Evidence[];
  id: string;
  title: string;
  url: string;
  text: string;
};
type Catalog = {
  commit: string;
  books: { title: string; chapters: number; passages: number }[];
};
type Index = {
  docs: number[][];
  postings: Record<string, number[]>;
  mean: number;
  // Optional for pre-annotation releases and small in-memory test fixtures.
  preferences?: Record<string, number[]>;
  glosses?: Record<number, string>;
  annotations?: Record<
    number,
    [number, number, number, number, string, number][]
  >;
};
type Passage = [string, string, number, string];
export type Loader = (name: string) => Promise<unknown>;
// Map English search vocabulary to candidate Sanskrit terms. Only corpus annotations can
// supply an attributed meaning.
const aliases: Record<string, string> = {
  // Common English spellings differ from the edition's normalized Sanskrit lemmas.
  virechana: "virecana",
  basti: "vasti",
  raktamokshana: "raktamoksana raktamoksa",
  sleep: "nidra svapna",
  insomnia: "anidra nidranasa",
  diet: "ahara anna",
  food: "anna ahara",
  meals: "bhojana",
  digestion: "agni pacana",
  digestive: "agni",
  appetite: "ksudha",
  thirst: "trsa",
  water: "jala udaka",
  milk: "ksira dugdha",
  honey: "madhu",
  rice: "sali",
  ghee: "ghrta",
  oil: "taila",
  ginger: "sunthi ardraka",
  turmeric: "haridra",
  skin: "tvac",
  hair: "kesa",
  exercise: "vyayama",
  season: "rtu",
  seasons: "rtu",
  winter: "hemanta",
  summer: "grisma",
  rain: "varsa",
  constitution: "prakrti",
  prakriti: "prakrti",
  doshas: "dosa",
  dosha: "dosa",
  health: "svastha arogya",
  ayurveda: "ayurveda",
  wind: "vata",
  bile: "pitta",
  phlegm: "kapha slesman",
  taste: "rasa",
  tastes: "rasa",
  sweet: "madhura",
  sour: "amla",
  salt: "lavana",
  bitter: "tikta",
  pungent: "katu",
  heart: "hrdaya",
  mind: "manas",
  strength: "bala",
  daily: "dina",
  routine: "carya",
  panchakarma: "pancakarman",
  fever: "jvara",
  eyes: "netra akṣi",
  memory: "smrti",
  breath: "svasa",
  fatigue: "srama",
  pain: "sula",
  body: "sarira deha",
  herbs: "ausadha",
  sushruta: "susruta",
  charaka: "caraka",
  tridosha: "tridosa",
  // Search other attested spellings of Sanskrit terms.
  bastih: "vasti",
  trshna: "trsna trsa",
};
const fold = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const stop = new Set(
  "and are the can how what does from have this that about with for which why who when where tell give into should there their book books texts classical say mentions explain describe medical sources show according discuss meaning means".split(
    " ",
  ),
);
// Share concept normalization between passage retrieval and quotation selection.
export function queryConcepts(query: string) {
  const words = (fold(romanize(query)).match(/[a-z]{3,}/g) || []).map((w) =>
    w === "pancakarma" || w === "pamcakarma" ? "panchakarma" : w,
  );
  // Count distinct query concepts before BM25 tie-breaking. Multiple
  // synonyms of one word must not outrank a passage covering both topics.
  const concepts = new Map<string, Set<string>>();
  for (const w of words) {
    if (stop.has(w)) continue;
    const concept = fold(Object.hasOwn(aliases, w) ? aliases[w] : w)
      .split(" ")
      .sort()
      .join(" ");
    if (!concepts.has(concept)) concepts.set(concept, new Set());
    concepts.get(concept)!.add(w);
  }
  return concepts;
}
export function library(load: Loader) {
  // For a Sanskrit headword, collect glosses only for that lemma. Never
  // expand an ambiguous headword to every word with any of its senses.
  let lemmaSenses: Map<string, Set<number>> | undefined;
  // Cache in-flight loads for concurrent searches. Evict a rejected promise so the next
  // search can retry a failed download.
  const cache = new Map<string, Promise<unknown>>();
  function get<T>(name: string): Promise<T> {
    if (!cache.has(name))
      cache.set(
        name,
        load(name).catch((e) => {
          cache.delete(name);
          throw e;
        }),
      );
    return cache.get(name) as Promise<T>;
  }
  return async function search(
    query: string,
    filter?: number,
  ): Promise<Reference[]> {
    const [idx, cat] = await Promise.all([
      get<Index>("index"),
      get<Catalog>("catalog"),
    ]);
    // Build the reverse lemma lookup once per library instance from the annotated
    // occurrences in the index.
    if (!lemmaSenses) {
      lemmaSenses = new Map();
      for (const [sense, annotations] of Object.entries(
        idx.annotations ?? {},
      )) {
        for (const [, , , , lemma] of annotations) {
          const key = fold(lemma);
          if (!lemmaSenses.has(key)) lemmaSenses.set(key, new Set());
          lemmaSenses.get(key)!.add(Number(sense));
        }
      }
    }
    const concepts = queryConcepts(query);
    type Hit = Omit<Evidence, "sentence"> & { start: number; end: number };
    const senses = new Map<number, Hit[]>();
    const lexical = new Map<number, number>();
    const direct = new Map<number, number>();
    const visible = new Map<number, number>();
    const scores = new Map<number, number>();
    const coverage = new Map<number, number>();
    // Track distinct concepts per passage. Several aliases for one concept should
    // contribute only once to topic coverage.
    for (const [concept, keywords] of concepts) {
      const matched = new Set<number>();
      for (const term of concept.split(" ")) {
        if (!Object.hasOwn(idx.postings, term)) continue;
        // Posting lists alternate document IDs and term frequencies. BM25 uses k1 = 1.4
        // and b = 0.75 to account for passage length.
        const list = idx.postings[term],
          df = list.length / 2;
        const idf = Math.log(1 + (idx.docs.length - df + 0.5) / (df + 0.5));
        for (let k = 0; k < list.length; k += 2) {
          const id = list[k],
            tf = list[k + 1],
            [book, , size] = idx.docs[id];
          if (filter !== undefined && book !== filter) continue;
          matched.add(id);
          scores.set(
            id,
            (scores.get(id) || 0) +
              (idf * tf * 2.4) / (tf + 1.4 * (0.25 + (0.75 * size) / idx.mean)),
          );
        }
      }
      for (const id of matched) lexical.set(id, (lexical.get(id) ?? 0) + 1);
      // A DCS sense can be attested on multiple Sanskrit words. Never add
      // a related spelling to global aliases: another use may mean something
      // different. Give exact lemma hits priority within the same passage.
      const confirmed = new Map<number, Hit & { literal: number }>();
      const terms = new Set(concept.split(" "));
      for (const word of keywords) {
        const mapped =
          idx.preferences && Object.hasOwn(idx.preferences, word)
            ? idx.preferences[word]
            : undefined;
        const targets =
          mapped ?? (concept === word ? lemmaSenses.get(word) : undefined);
        if (!targets) continue;
        for (const sense of targets) {
          const gloss = idx.glosses?.[sense];
          if (!gloss) continue;
          for (const [id, line, start, end, lemma, literal] of idx
            .annotations?.[sense] ?? []) {
            if (filter !== undefined && idx.docs[id][0] !== filter) continue;
            const related = !terms.has(fold(lemma));
            if (related && !mapped) continue;
            const previous = confirmed.get(id);
            if (
              previous &&
              ((related && !previous.related) ||
                (Boolean(previous.related) === related &&
                  previous.literal >= literal))
            )
              continue;
            confirmed.set(id, {
              word,
              lemma,
              gloss,
              sense,
              line,
              start,
              end,
              literal,
              ...(related ? { related: true } : {}),
            });
          }
        }
      }
      for (const [id, { literal, ...hit }] of confirmed) {
        matched.add(id);
        // A sense-only match has no term frequency for the original query.
        if (!scores.has(id)) scores.set(id, 0);
        if (!hit.related) direct.set(id, (direct.get(id) ?? 0) + 1);
        if (literal) visible.set(id, (visible.get(id) ?? 0) + 1);
        if (!senses.has(id)) senses.set(id, []);
        senses.get(id)!.push(hit);
      }
      for (const id of matched) coverage.set(id, (coverage.get(id) || 0) + 1);
    }
    // Prioritize topic coverage, use lexical and editorial evidence to break ties, then
    // compare the BM25 scores.
    const results: Reference[] = [];
    const seen = new Set<string>();
    for (const [id] of [...scores].sort(
      (a, b) =>
        coverage.get(b[0])! - coverage.get(a[0])! ||
        // Preserve explicit co-occurrence for multi-topic questions, even
        // if only one of the two lemmas carries an editorial annotation.
        Math.max(1, lexical.get(b[0]) ?? 0) -
          Math.max(1, lexical.get(a[0]) ?? 0) ||
        (senses.get(b[0])?.length ?? 0) - (senses.get(a[0])?.length ?? 0) ||
        (direct.get(b[0]) ?? 0) - (direct.get(a[0]) ?? 0) ||
        // Prefer spellings the reader can locate in the cited sentence.
        (visible.get(b[0]) ?? 0) - (visible.get(a[0]) ?? 0) ||
        b[1] - a[1],
    )) {
      const [book, row] = idx.docs[id],
        title = cat.books[book].title;
      const [chapter, file, line, text] = (await get<Passage[]>(String(book)))[
        row
      ];
      // A chapter can contain many matching windows. Keep only its best-ranked passage to
      // leave room for other chapters.
      if (seen.has(file)) continue;
      seen.add(file);
      // Python stores Unicode code-point offsets. Array.from preserves those
      // offsets if an edition contains non-BMP characters.
      const chars = Array.from(text);
      const evidence = (senses.get(id) ?? []).map(({ start, end, ...hit }) => ({
        ...hit,
        sentence: chars.slice(start, end).join(""),
      }));
      results.push({
        ...(evidence.length ? { evidence } : {}),
        id: "dcs" + id,
        title: title + " · " + chapter + " · L" + line,
        text,
        url:
          "https://github.com/OliverHellwig/sanskrit/blob/" +
          cat.commit +
          "/dcs/data/conllu/files/" +
          encodeURIComponent(title) +
          "/" +
          encodeURIComponent(file) +
          "#L" +
          line,
      });
      if (results.length === 4) break;
    }
    return results;
  };
}

// This answer is assembled from the returned DCS records alone. Its wording
// describes lexical evidence and makes no inference about treatment.
// Deduplicate word meanings across results before building the local summary.
export function describeMatches(passages: Reference[]) {
  const matches = new Map<string, string>();
  for (const p of passages)
    for (const hit of p.evidence ?? []) {
      if (!matches.has(hit.word))
        matches.set(
          hit.word,
          hit.lemma === hit.gloss
            ? "The corpus identifies " + hit.lemma + " [" + p.id + "]."
            : "The corpus tags " +
                hit.lemma +
                " as “" +
                hit.gloss +
                "” [" +
                p.id +
                "].",
        );
    }
  if (!matches.size)
    return (
      "Found " +
      passages.length +
      " Sanskrit passages by word matching. Check the source context for meaning."
    );
  return (
    [...matches.values()].slice(0, 4).join(" ") +
    " These are word meanings. Open the cited lines for context."
  );
}
