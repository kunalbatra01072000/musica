# Models

`discogs-effnet.tflite` is **Discogs-EffNet** (`discogs-effnet-bsdynamic-1`) by the Music Technology Group,
Universitat Pompeu Fabra, published with [Essentia](https://essentia.upf.edu/models.html). It was converted from the
official ONNX file to TensorFlow Lite (batch 1, float16 weights) with
[onnx2tf](https://github.com/PINTO0309/onnx2tf) using its `tf_converter` backend. Against ONNX Runtime, the outputs
differ by at most about 0.014.

- Input: `[1, 128, 96]` log-mel patch (16 kHz, 512/256 Hann, 96 Slaney mel bands, `log10(1 + 10000·x)`). See
  `src/ml/mel.ts`.
- Outputs: 400 Discogs style activations (`src/ml/labels.ts`) and a 1280-d embedding.

`mood-heads.bin` packs seven of the MTG's classification heads for Discogs-EffNet embeddings (`mood_happy`,
`mood_sad`, `mood_relaxed`, `mood_aggressive`, `mood_party`, `danceability`, `mood_acoustic`, all `-discogs-effnet-1`).
Each one is a 1280→100 ReLU layer and a 2-way softmax. The first layer is stored as int8 with one scale per hidden
unit. On real songs the per-song averages differ from ONNX Runtime by at most 0.0006. `src/ml/mood.ts` runs them in
JS on each audio patch. Re-create it with `python scripts/pack_mood_heads.py <folder with the downloaded heads>`.

License: the MTG publishes its models under **Creative Commons BY-NC-SA 4.0**. They're for non-commercial use only,
with attribution. musica is a personal, non-commercial app.

Re-create the file:

```powershell
python -m venv C:\mlv; C:\mlv\Scripts\pip install tensorflow tf_keras onnx onnx2tf onnx_graphsurgeon sng4onnx onnxruntime psutil
Invoke-WebRequest https://essentia.upf.edu/models/feature-extractors/discogs-effnet/discogs-effnet-bsdynamic-1.onnx -OutFile effnet.onnx
C:\mlv\Scripts\onnx2tf -i effnet.onnx -o out -ois melspectrogram:1,128,96 -kat melspectrogram -tb tf_converter
# use out\effnet_float16.tflite
```
