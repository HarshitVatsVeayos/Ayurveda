"""Verify every bundled sentence offset and word sense against the pinned DCS files."""
from collections import defaultdict
import gzip
import json
from pathlib import Path
import re
import subprocess

root = Path("ml/data/dcs")
catalog = json.loads(Path("shared/catalog.json").read_text())
revision = subprocess.check_output(["git", "-C", root, "rev-parse", "HEAD"], text=True).strip()
if revision != catalog["commit"]:
    raise ValueError("DCS revision mismatch")
base = root / "dcs/data/conllu"


def load(name):
    return json.loads(gzip.decompress(Path(f"public/library/{name}.bin").read_bytes()))


# Read the packaged index independently of the builder. Recover reference meanings from
# the pinned corpus to detect accidental changes.
index = load("index")
terms = {}
for row in (base / "lookup/word-senses.csv").read_text().splitlines()[1:]:
    key, term, *_ = row.split("\t")
    terms[key] = term

# Resolve source lines independently of the generator's stored offsets.
checks = defaultdict(list)
for sense, entries in index["annotations"].items():
    assert terms[sense] == index["glosses"][sense]
    for doc, number, start, end, lemma, visible in entries:
        checks[doc].append((number, start, end, lemma, sense))
books = [load(i) for i in range(len(catalog["books"]))]
current = None
verified = 0
# Walk the document mapping in index order so an offset or book mismatch is caught even
# when the quoted text also occurs elsewhere.
for doc, (book, pos, size) in enumerate(index["docs"]):
    chapter, file, first, passage = books[book][pos]
    source = base / "files" / catalog["books"][book]["title"] / file
    if current != source:
        current = source
        lines = source.read_text().splitlines()
        sentences = [i for i, line in enumerate(lines, 1) if line.startswith("# text = ")]
        assert "## chapter: " + chapter in lines
    start_index = sentences.index(first)
    part = sentences[start_index:start_index + 6]
    assert passage == " / ".join(lines[n-1][9:] for n in part)
    for number, start, end, lemma, sense in checks[doc]:
        assert number in part and passage[start:end] == lines[number-1][9:]
        index_in_chapter = sentences.index(number)
        stop = sentences[index_in_chapter+1]-1 if index_in_chapter+1 < len(sentences) else len(lines)
        # Match the lemma and WordSem on one and the same source token.
        found = False
        for line in lines[number:stop]:
            columns = line.split("\t")
            if len(columns) < 10 or columns[2] != lemma:
                continue
            match = re.search(r"WordSem=([0-9,]+)", columns[-1])
            if match and sense in match[1].split(","):
                found = True
                break
        assert found, (source, number, lemma, sense)
        verified += 1
assert verified == sum(map(len, index["annotations"].values())) > 0
print(f"Verified {len(index['docs'])} passages and {verified} annotated occurrences in {len(books)} works.")
