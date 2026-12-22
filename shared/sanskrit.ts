// Map Sanskrit Devanagari to the same accent-insensitive Roman spelling
// as ml/books.py. The corpus collapses long vowels and retroflex distinctions.
const consonants: Record<string, string> = {
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "n",
  च: "c",
  छ: "ch",
  ज: "j",
  झ: "jh",
  ञ: "n",
  ट: "t",
  ठ: "th",
  ड: "d",
  ढ: "dh",
  ण: "n",
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",
  प: "p",
  फ: "ph",
  ब: "b",
  भ: "bh",
  म: "m",
  य: "y",
  र: "r",
  ल: "l",
  व: "v",
  श: "s",
  ष: "s",
  स: "s",
  ह: "h",
  ळ: "l",
};
// Independent vowels can appear without a preceding consonant.
const vowels: Record<string, string> = {
  अ: "a",
  आ: "a",
  इ: "i",
  ई: "i",
  उ: "u",
  ऊ: "u",
  ऋ: "r",
  ॠ: "r",
  ऌ: "l",
  ॡ: "l",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  "ं": "m",
  "ँ": "m",
  "ः": "h",
};
// These dependent signs consume the consonant's default vowel. A virama suppresses it
// entirely.
const signs: Record<string, string> = {
  "ा": "a",
  "ि": "i",
  "ी": "i",
  "ु": "u",
  "ू": "u",
  "ृ": "r",
  "ॄ": "r",
  "ॢ": "l",
  "ॣ": "l",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "्": "",
};
export function romanize(query: string) {
  // Normalize spelling for lookup and strip invisible join controls without modifying the
  // stored source text.
  const chars = Array.from(
    query.normalize("NFC").replace(/[\u200c\u200d]/gu, ""),
  );
  let result = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (!Object.hasOwn(consonants, ch)) {
      result += vowels[ch] ?? ch;
      continue;
    }
    // Every consonant carries an inherent a, unless a vowel mark or virama follows.
    result +=
      consonants[ch] +
      (Object.hasOwn(signs, chars[i + 1]) ? signs[chars[++i]] : "a");
  }
  return result;
}
