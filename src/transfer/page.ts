/** The web page served to the computer's browser for Wi-Fi transfer (self-contained, no network). */
export const uploadPage = (deviceName: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>musica · Send music</title>
<style>
  :root { color-scheme: dark; --accent: #8E7BFF; --bg: #0B0B0F; --surface: #15151B; --fill: rgba(255,255,255,.06); --text: #F4F4F6; --muted: #9A9AA6; --ok: #3DD68C; --bad: #FF6369; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: radial-gradient(1200px 600px at 20% -10%, #2a1f5a 0%, var(--bg) 60%); color: var(--text);
         font: 16px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; }
  main { width: min(720px, 100%); padding: 48px 24px; }
  h1 { font-size: 34px; margin: 0 0 4px; letter-spacing: -0.5px; }
  p.sub { color: var(--muted); margin: 0 0 28px; }
  #drop { border: 2px dashed rgba(142,123,255,.55); border-radius: 24px; padding: 56px 24px; text-align: center; background: var(--fill);
          cursor: pointer; transition: background .15s, border-color .15s, transform .15s; }
  #drop.over { background: rgba(142,123,255,.14); border-color: var(--accent); transform: scale(1.01); }
  #drop strong { display: block; font-size: 20px; margin-bottom: 6px; }
  #drop span { color: var(--muted); }
  .btn { display: inline-block; margin-top: 18px; background: var(--accent); color: #fff; border: 0; border-radius: 999px; padding: 12px 22px; font-weight: 600; font-size: 15px; cursor: pointer; }
  #summary { margin: 24px 0 8px; color: var(--muted); font-size: 14px; min-height: 20px; }
  ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
  li { background: var(--surface); border-radius: 14px; padding: 12px 14px; display: grid; grid-template-columns: 1fr auto; gap: 6px 12px; align-items: center; }
  li .name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
  li .state { color: var(--muted); font-size: 13px; }
  li .bar { grid-column: 1 / -1; height: 4px; background: var(--fill); border-radius: 2px; overflow: hidden; }
  li .bar i { display: block; height: 100%; width: 0; background: var(--accent); transition: width .2s; }
  li.done .state { color: var(--ok); } li.done .bar i { background: var(--ok); }
  li.fail .state { color: var(--bad); } li.fail .bar i { background: var(--bad); }
  footer { margin-top: 32px; color: var(--muted); font-size: 13px; }
</style>
</head>
<body>
<main>
  <h1>Send music to ${deviceName.replace(/[<>&"]/g, '')}</h1>
  <p class="sub">Drop songs here. They go straight into musica on your phone. Keep musica open while files send.</p>
  <div id="drop" tabindex="0">
    <strong>Drop audio files here</strong>
    <span>MP3, M4A, FLAC, WAV · or .lrc lyrics</span><br>
    <button class="btn" type="button">Choose files</button>
    <input id="pick" type="file" multiple accept="audio/*,.mp3,.m4a,.m4b,.aac,.flac,.wav,.lrc" hidden>
  </div>
  <div id="summary"></div>
  <ul id="list"></ul>
  <footer>Transfers stay on your Wi-Fi network. Nothing is uploaded to the internet.</footer>
</main>
<script>
  const drop = document.getElementById('drop'), pick = document.getElementById('pick');
  const list = document.getElementById('list'), summary = document.getElementById('summary');
  const queue = []; let busy = false, sent = 0, failed = 0, total = 0;
  const fmt = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB';
  function update() { summary.textContent = total ? sent + ' of ' + total + ' sent' + (failed ? ' · ' + failed + ' failed' : '') : ''; }
  function add(files) {
    for (const f of files) {
      const li = document.createElement('li');
      li.innerHTML = '<div class="name"></div><div class="state">Waiting</div><div class="bar"><i></i></div>';
      li.querySelector('.name').textContent = f.name;
      list.appendChild(li); queue.push({ f, li }); total++;
    }
    update(); next();
  }
  function next() {
    if (busy) return; const job = queue.shift(); if (!job) return; busy = true;
    const { f, li } = job, state = li.querySelector('.state'), bar = li.querySelector('.bar i');
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', '/upload?name=' + encodeURIComponent(f.name));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) { bar.style.width = (100 * e.loaded / e.total) + '%'; state.textContent = fmt(e.loaded) + ' / ' + fmt(e.total); } };
    xhr.onload = () => { const ok = xhr.status === 200; li.classList.add(ok ? 'done' : 'fail'); bar.style.width = '100%'; state.textContent = ok ? 'Sent' : 'Failed'; ok ? sent++ : failed++; busy = false; update(); next(); };
    xhr.onerror = () => { li.classList.add('fail'); state.textContent = 'Failed · is musica still open?'; failed++; busy = false; update(); next(); };
    state.textContent = 'Sending…'; xhr.send(f);
  }
  drop.addEventListener('click', () => pick.click());
  pick.addEventListener('change', () => { add(pick.files); pick.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => add(e.dataTransfer.files));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { e.preventDefault(); if (e.target !== drop) add(e.dataTransfer.files); });
</script>
</body>
</html>`;
