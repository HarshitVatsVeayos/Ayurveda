"""Exercise the serialization path with disposable, non-clinical random fixtures."""
import csv
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
fields = (root / 'ml/template.csv').read_text().strip().split(',')
rng = random.Random(37)
# Use a temporary output directory so synthetic fixtures cannot overwrite an activated
# forest or its evaluation.
with tempfile.TemporaryDirectory() as directory:
    fixture = Path(directory) / 'fixture.csv'
    with fixture.open('w', newline='') as stream:
        writer = csv.writer(stream)
        writer.writerow(fields)
        for i in range(180):
            writer.writerow([i, *rng.choices(range(3), k=26), ('Vata','Pitta','Kapha')[i%3]])
    subprocess.run([sys.executable, 'ml/train.py', '--data', str(fixture), '--output', directory],
                   cwd=root, check=True, stdout=subprocess.DEVNULL)
    subprocess.run(['node','--experimental-strip-types','--test','tests/parity.test.ts'],
                   env={**os.environ, 'PARITY_DIR': directory}, cwd=root, check=True)
