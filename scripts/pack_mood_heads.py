"""Packs Essentia's mood heads for Discogs-EffNet into assets/models/mood-heads.bin (see src/ml/mood.ts).

Usage: python scripts/pack_mood_heads.py <folder with the .onnx/.json heads>
Download each head from https://essentia.upf.edu/models/classification-heads/<name>/<name>-discogs-effnet-1.onnx
(and .json) for: mood_happy mood_sad mood_relaxed mood_aggressive mood_party danceability mood_acoustic.
Needs: pip install onnx numpy
"""
import json, os, struct, sys

import numpy as np
import onnx
from onnx import numpy_helper

HEADS = ['mood_happy', 'mood_sad', 'mood_relaxed', 'mood_aggressive', 'mood_party', 'danceability', 'mood_acoustic']
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'models', 'mood-heads.bin')

src = sys.argv[1]
packed = []
for h in HEADS:
    w = {t.name: numpy_helper.to_array(t).astype(np.float32) for t in onnx.load(os.path.join(src, h + '.onnx')).graph.initializer}
    W1, b1 = w['dense/kernel/read:0'], w['dense/bias/read:0']
    W2, b2 = w['dense_1/kernel/read:0'], w['dense_1/bias/read:0']
    classes = json.load(open(os.path.join(src, h + '.json')))['classes']
    pos = next(i for i, c in enumerate(classes) if not c.startswith(('non', 'not')))
    # A 2-way softmax is a sigmoid of the logit difference, so one output vector is enough.
    scale = np.abs(W1).max(axis=0) / 127.0
    packed.append(dict(
        q=np.clip(np.round(W1 / scale), -127, 127).astype(np.int8),
        scale=scale, b1=b1, v=W2[:, pos] - W2[:, 1 - pos], c=float(b2[pos] - b2[1 - pos]),
    ))

inputs, hidden = packed[0]['q'].shape
with open(OUT, 'wb') as f:
    f.write(b'MOOD' + struct.pack('<4I', 1, len(HEADS), inputs, hidden))
    for p in packed:
        for a in (p['scale'], p['b1'], p['v']):
            f.write(a.astype('<f4').tobytes())
        f.write(struct.pack('<f', p['c']))
    for p in packed:
        f.write(p['q'].tobytes())
print('wrote', os.path.normpath(OUT), os.path.getsize(OUT), 'bytes')
