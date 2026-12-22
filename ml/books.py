"""Build a portable BM25 index from the pinned, licensed DCS chapter files."""
import gzip,json,re,subprocess,unicodedata
from collections import Counter, defaultdict
from pathlib import Path

root=Path('ml/data/dcs')
# Pin the source revision because generated line links and sentence offsets depend on the
# exact edition.
commit='8aeed5a1343d0e48b64eb32af8c00e8c6eb29359'
titles='Carakasaṃhitā Suśrutasaṃhitā Aṣṭāṅgahṛdayasaṃhitā Aṣṭāṅganighaṇṭu Bhāvaprakāśa Dhanvantarinighaṇṭu Kaiyadevanighaṇṭu Madanapālanighaṇṭu Rājanighaṇṭu Yogaratnākara Āyurvedadīpikā Śārṅgadharasaṃhitā Śārṅgadharasaṃhitādīpikā Rasaratnasamuccaya Rasendrasārasaṃgraha Rasamañjarī Rasahṛdayatantra'.split()
out=Path('public/library')
out.mkdir(parents=True,exist_ok=True)
if subprocess.check_output(['git','-C',root,'rev-parse','HEAD'],text=True).strip()!=commit:
    raise ValueError('Checkout does not match the pinned DCS release')
def normalize(s):
    return ''.join(c for c in unicodedata.normalize('NFD',s.lower()) if c.isascii() and c.isalpha())

# The browser and the callable both decompress these JSON artifacts on demand.
def pack(name,obj):
    raw=json.dumps(obj,ensure_ascii=False,separators=(',',':')).encode()
    (out/(name+'.bin')).write_bytes(gzip.compress(raw,compresslevel=6,mtime=0))

# Store only sentence text and lemma counts, never arbitrary markup from the edition.
# WordSem IDs are specific to the pinned edition. Only record token occurrences
# explicitly linked by DCS, never infer a word sense from a spelling alone.
preferences = json.loads(Path("ml/meanings.json").read_text())
wanted = {sense for ids in preferences.values() for sense in ids}
glosses = {}
for line in (root/"dcs/data/conllu/lookup/word-senses.csv").read_text().splitlines()[1:]:
    columns = line.split("\t")
    if columns[0].isdigit() and int(columns[0]) in wanted:
        glosses[int(columns[0])] = columns[1]
if wanted != glosses.keys():
    raise ValueError("Missing WordSem entries")
annotations = defaultdict(list)
postings=defaultdict(list)
docs=[]
catalog=[]
# Book positions become numeric IDs in the index and filters. Keep the catalog and all
# volume files from the same build.
for book,title in enumerate(titles):
    folder=root/'dcs/data/conllu/files'/title
    passages=[]
    chapters=0
    for path in sorted(folder.glob('*.conllu')):
        lines=path.read_text().splitlines()
        chapter=next(l[12:] for l in lines if l.startswith('## chapter: '))
        sentences=[]
        # Associate each token and its WordSem annotations with the preceding source
        # sentence. Retain the one-based line number for citations.
        for n,line in enumerate(lines,1):
            if line.startswith('# text = '):
                sentences.append((line[9:],n,[],[]))
            elif sentences and re.match(r'^\d+\t',line):
                source_lemma=line.split('\t')[2]
                lemma=normalize(source_lemma)
                match=re.search(r'WordSem=([0-9,]+)',line)
                if match:
                    for value in match[1].split(','):
                        if value and int(value) in wanted:
                            sentences[-1][3].append((int(value),source_lemma))
                if len(lemma)>2: sentences[-1][2].append(lemma)
        if not sentences:continue
        chapters+=1
        # Never join across chapter boundaries. Line links identify the exact source.
        for i in range(0,len(sentences),6):
            part=sentences[i:i+6]
            # Count repeated lemmas within this passage so the browser can compute BM25
            # without scanning the full book.
            tokens=Counter(t for _,_,words,_ in part for t in words)
            if not tokens:continue
            for term,tf in tokens.items():postings[term].extend([len(docs),tf])
            # Preserve exact offsets even if a sentence contains a literal slash.
            start=0
            for sentence,number,_,tags in part:
                end=start+len(sentence)
                for sense,lemma in sorted(set(tags)):
                    # A visible lemma is easier to locate than a form changed by sandhi.
                    visible = any(normalize(lemma) in normalize(token) for token in sentence.split())
                    annotations[sense].append([len(docs),number,start,end,lemma,int(visible)])
                start=end+3
            docs.append([book,len(passages),sum(tokens.values())])
            passages.append([chapter,path.name,part[0][1],' / '.join(s for s,_,_,_ in part)])
    if not passages:raise ValueError(title)
    pack(str(book),passages)
    catalog.append(dict(title=title,chapters=chapters,passages=len(passages)))
pack('index',dict(docs=docs,postings=postings,annotations=annotations,preferences=preferences,glosses=glosses,mean=sum(d[2] for d in docs)/len(docs)))
Path('shared/catalog.json').write_text(json.dumps(dict(commit=commit,books=catalog),ensure_ascii=False,indent=2))
print(len(catalog),'titles',sum(c['chapters'] for c in catalog),'chapters',len(docs),'chunks',len(postings),'terms')

print(sum(map(len,annotations.values())), 'sense annotations for', len(preferences), 'query words')
