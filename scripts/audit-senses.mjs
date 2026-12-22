// Measure whether search exposes available annotations in each book. These
// annotations are used by the ranker, so this checks delivery, not relevance.
export async function auditSenses(index, books, search, load) {
  const rows = [];
  for (const [book, { title }] of books.entries()) {
    const chapters = await load(String(book));
    const row = {
      title,
      available: 0,
      surfaced: 0,
      slots: 0,
      filled: 0,
      missed: [],
    };
    for (const [word, senses] of Object.entries(index.preferences)) {
      // A chapter counts once even if several passages carry the same sense.
      const available = new Set();
      for (const sense of senses) {
        for (const [doc] of index.annotations[sense] ?? []) {
          const [source, pos] = index.docs[doc];
          if (source === book) available.add(chapters[pos][1]);
        }
      }
      const hits = await search(word, book);
      const seen = new Set();
      for (const hit of hits) {
        const id = Number(hit.id.slice(3));
        const [source, pos] = index.docs[id];
        const file = chapters[pos]?.[1];
        if (source !== book || !file || seen.has(file))
          throw Error("Book filter or chapter diversity failed");
        seen.add(file);
        // Check the displayed evidence against its exact document, line and Unicode span.
        // A correct word in the wrong passage still fails.
        const tag = hit.evidence?.[0];
        if (!tag) continue;
        if (
          !available.has(file) ||
          !senses.includes(tag.sense) ||
          tag.word !== word ||
          tag.gloss !== index.glosses[tag.sense] ||
          !index.annotations[tag.sense]?.some(
            ([doc, line, start, end, lemma]) =>
              doc === id &&
              line === tag.line &&
              lemma === tag.lemma &&
              Array.from(chapters[pos][3]).slice(start, end).join("") ===
                tag.sentence,
          ) ||
          !hit.text.includes(tag.sentence)
        )
          throw Error("Unexpected annotation for " + word);
        row.filled++;
      }
      if (!available.size) continue;
      row.available++;
      row.slots += Math.min(4, available.size);
      if (hits.some((hit) => hit.evidence?.length)) row.surfaced++;
      else row.missed.push(word);
    }
    rows.push(row);
  }
  const totals = Object.fromEntries(
    ["available", "surfaced", "slots", "filled"].map((k) => [
      k,
      rows.reduce((n, row) => n + row[k], 0),
    ]),
  );
  return {
    scope:
      "Each mapped term searched within each work. Available counts pairs with DCS annotations. Slots cap available annotated chapters at four per pair. This checks retrieval of indexed annotations, without independent relevance judgments.",
    searches: books.length * Object.keys(index.preferences).length,
    totals,
    rows,
  };
}
