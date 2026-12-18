(() => {
  'use strict';

  // Age model from PRD section 2.2: months 0–11, then years 1–80.
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const makeSlot = (unit, n) => ({
    key: (unit === 'month' ? 'm' : 'y') + n,
    unit,
    n,
    years: unit === 'month' ? n / 12 : n,
    label: `${n} ${unit}${n === 1 ? '' : 's'}`,
  });
  const GROUPS = [
    { title: '0–6 months', slots: range(0, 6).map(n => makeSlot('month', n)) },
    { title: '7–11 months', slots: range(7, 11).map(n => makeSlot('month', n)) },
    ...[[1, 5], [6, 10], [11, 15], [16, 20], [21, 30], [31, 40], [41, 50], [51, 60], [61, 70], [71, 80]]
      .map(([a, b]) => ({ title: `${a}–${b} years`, slots: range(a, b).map(n => makeSlot('year', n)) })),
  ];
  const BY_KEY = Object.fromEntries(GROUPS.flatMap(g => g.slots).map(s => [s.key, s]));
  const RESULTS_PER_AGE = 5;
  const MAX_BYTES = 15 * 1024 * 1024;
  const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

  const state = {
    selected: null,   // key of the age being viewed
    photos: {},       // key -> { url, name }
    pending: null,    // { key, url, name } waiting for consent
    results: {},      // key -> generation round (estimates exist when set)
    preferred: {},    // key -> chosen estimate index (0 to 4)
    rounds: {},       // key -> number of generations run
    openGroups: new Set([GROUPS[0].title]),
    busy: false,
    session: 0,       // bumps on "delete all" so late jobs are dropped
    person: '',
  };

  const $ = id => document.getElementById(id);
  const plural = (n, one, many) => (n === 1 ? one : many);
  const refs = () => Object.keys(state.photos).map(k => BY_KEY[k]).sort((a, b) => a.years - b.years);
  const isChildSlot = s => s.unit === 'month' || s.years < 18;

  function setStatus(message, kind = '') {
    const el = $('status');
    el.textContent = message;
    el.dataset.kind = kind;
  }

  // Chooses the PRD mode: interpolation or extrapolation, and regression or progression.
  function describeMode(slot) {
    const list = refs();
    if (!list.length) return null;
    const min = list[0].years;
    const max = list[list.length - 1].years;
    const nearest = list.reduce((best, r) =>
      Math.abs(r.years - slot.years) < Math.abs(best.years - slot.years) ? r : best);
    const method = slot.years >= min && slot.years <= max ? 'Interpolation' : 'Extrapolation';
    let direction = 'Same age as a reference';
    if (nearest.years > slot.years) direction = 'Regression, from an older reference to a younger appearance';
    if (nearest.years < slot.years) direction = 'Progression, from a younger reference to an older appearance';
    return { method, direction, list };
  }

  function discardPending() {
    if (state.pending) URL.revokeObjectURL(state.pending.url);
    state.pending = null;
    $('consent').checked = false;
  }

  function selectAge(key) {
    if (state.pending && state.pending.key !== key) discardPending();
    state.selected = key;
    GROUPS.forEach(g => { if (g.slots.some(s => s.key === key)) state.openGroups.add(g.title); });
    $('sidebar').classList.remove('open');
    $('menuBtn').setAttribute('aria-expanded', 'false');
    render();
  }

  function makeDot(cls, title) {
    const dot = document.createElement('span');
    dot.className = `dot ${cls}`;
    dot.title = title;
    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = title;
    dot.append(sr);
    return dot;
  }

  function renderSidebar() {
    const root = $('ageGroups');
    root.innerHTML = '';
    GROUPS.forEach(g => {
      const details = document.createElement('details');
      details.className = 'group';
      details.open = state.openGroups.has(g.title);
      details.addEventListener('toggle', () => {
        if (details.open) state.openGroups.add(g.title);
        else state.openGroups.delete(g.title);
      });

      const summary = document.createElement('summary');
      const title = document.createElement('span');
      title.textContent = g.title;
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = `${g.slots.filter(s => state.photos[s.key]).length} of ${g.slots.length}`;
      summary.append(title, count);

      const list = document.createElement('ul');
      list.className = 'slots';
      g.slots.forEach(s => {
        const hasPhoto = !!state.photos[s.key];
        const li = document.createElement('li');
        li.className = 'slot-row';

        const pick = document.createElement('button');
        pick.type = 'button';
        pick.className = 'slot';
        pick.dataset.key = s.key;
        pick.setAttribute('aria-pressed', String(state.selected === s.key));
        const label = document.createElement('span');
        label.textContent = s.label;
        const dots = document.createElement('span');
        dots.className = 'dots';
        if (hasPhoto) dots.append(makeDot('dot-photo', 'Photo uploaded'));
        if (state.results[s.key]) dots.append(makeDot('dot-gen', 'Estimates generated'));
        pick.append(label, dots);

        const up = document.createElement('button');
        up.type = 'button';
        up.className = 'slot-upload';
        up.dataset.key = s.key;
        up.textContent = hasPhoto ? 'Replace' : 'Upload';
        up.setAttribute('aria-label', `${hasPhoto ? 'Replace' : 'Upload'} photo at ${s.label}`);

        li.append(pick, up);
        list.append(li);
      });

      details.append(summary, list);
      root.append(details);
    });
  }

  function renderMain() {
    const s = state.selected ? BY_KEY[state.selected] : null;
    const photo = s ? state.photos[s.key] : null;
    const round = s ? state.results[s.key] : null;
    const pref = s ? state.preferred[s.key] : undefined;

    $('rangeLabel').textContent = s ? (s.unit === 'month' ? 'Months old' : 'Years old') : 'Choose an age in the sidebar';
    $('ageNumber').textContent = s ? s.n : '—';

    const img = $('originalImg');
    img.hidden = !photo;
    if (photo) {
      img.src = photo.url;
      img.alt = `Original photo at ${s.label}`;
    }
    $('originalEmpty').hidden = !!photo;
    $('originalEmpty').textContent = s
      ? 'No photo for this age yet. Choose one in the panel on the right.'
      : 'Select an age to see its photo.';

    $('generateBtn').disabled = !s || state.busy || !refs().length || !!round;
    $('generateBtn').textContent = state.busy ? 'Generating…' : 'Generate five estimates';
    $('regenBtn').disabled = !s || state.busy || !round;
    $('downloadBtn').disabled = !s || (!photo && pref === undefined);

    $('resultsHint').textContent = !s ? 'Choose an age to see its estimates.'
      : !round ? (refs().length ? 'Generate five estimates for this age.' : 'Upload at least one photo to generate estimates.')
      : pref === undefined ? 'Choose the estimate you prefer, or regenerate for new options.'
      : 'Preferred estimate marked. Download it or regenerate alternatives.';

    const gallery = $('gallery');
    gallery.innerHTML = '';
    for (let i = 0; i < RESULTS_PER_AGE; i++) {
      const ready = !!round;
      const isPref = ready && pref === i;
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'tile' + (ready ? ' is-ready' : '');
      tile.disabled = !ready || state.busy;
      tile.dataset.index = i;
      tile.setAttribute('aria-pressed', String(isPref));
      tile.setAttribute('aria-label', `Estimate ${i + 1}${isPref ? ', preferred' : ''}`);
      if (ready) {
        const art = document.createElement('span');
        art.className = 'tile-art';
        art.setAttribute('aria-hidden', 'true');
        tile.append(art);
      }
      const meta = document.createElement('span');
      meta.className = 'tile-meta';
      const name = document.createElement('span');
      name.textContent = `Estimate ${i + 1}`;
      meta.append(name);
      if (isPref) {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'Preferred';
        meta.append(tag);
      }
      tile.append(meta);
      gallery.append(tile);
    }
  }

  function renderPanel() {
    const s = state.selected ? BY_KEY[state.selected] : null;
    const photo = s ? state.photos[s.key] : null;
    const p = s && state.pending && state.pending.key === s.key ? state.pending : null;
    const child = s && isChildSlot(s);

    $('uploadTitle').textContent = s ? `Photo at ${s.label}` : 'Select an age first';
    $('childNotice').hidden = !child;
    $('childNotice').textContent = child
      ? 'This is a child’s photo. Upload it only with a parent’s or guardian’s consent.'
      : '';

    $('pendingWrap').hidden = !p;
    if (p) $('pendingImg').src = p.url;
    $('consentText').textContent = child
      ? 'I am this child’s parent or legal guardian, and I consent to this upload.'
      : 'The person in this photo has agreed to this upload.';

    $('chooseBtn').disabled = !s;
    $('chooseBtn').textContent = photo ? 'Replace photo' : 'Choose photo';
    $('saveBtn').disabled = !p || !$('consent').checked;
    $('saveBtn').textContent = photo ? 'Save replacement' : 'Save photo';
    $('cancelBtn').hidden = !p;
    $('deleteBtn').hidden = !photo;

    const m = s ? describeMode(s) : null;
    $('modeBox').textContent = m
      ? `${m.method} from ${m.list.length} ${plural(m.list.length, 'reference photo', 'reference photos')} (${m.list.map(r => r.label).join(', ')}). ${m.direction}.`
      : 'Upload at least one photo to see how estimates will be made.';

    const list = $('refList');
    list.innerHTML = '';
    const all = refs();
    if (!all.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No photos yet. Upload one for any age.';
      list.append(li);
    }
    all.forEach(r => {
      const li = document.createElement('li');
      const img = document.createElement('img');
      img.src = state.photos[r.key].url;
      img.alt = '';
      const label = document.createElement('span');
      label.textContent = r.label;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn btn-sm';
      open.dataset.key = r.key;
      open.textContent = 'Open';
      open.setAttribute('aria-label', `Open ${r.label}`);
      li.append(img, label, open);
      list.append(li);
    });
  }

  function render() {
    renderSidebar();
    renderMain();
    renderPanel();
  }

  function onFileChosen(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!state.selected) return setStatus('Select an age first, then choose a photo.', 'error');
    if (!ALLOWED_TYPES.includes(file.type)) return setStatus('Choose a JPG, PNG or WebP image.', 'error');
    if (file.size > MAX_BYTES) return setStatus('That image is larger than 15 MB. Choose a smaller one.', 'error');
    discardPending();
    state.pending = { key: state.selected, url: URL.createObjectURL(file), name: file.name };
    setStatus('Check the photo, confirm consent, then save it.');
    render();
  }

  function savePending() {
    const p = state.pending;
    if (!p || !$('consent').checked) return;
    const old = state.photos[p.key];
    if (old) URL.revokeObjectURL(old.url);
    state.photos[p.key] = { url: p.url, name: p.name };
    state.pending = null;
    $('consent').checked = false;
    setStatus(`Saved the photo at ${BY_KEY[p.key].label}.`, 'ok');
    render();
  }

  function deleteSelectedPhoto() {
    const s = state.selected && BY_KEY[state.selected];
    const photo = s && state.photos[s.key];
    if (!photo) return;
    if (!confirm(`Delete the photo at ${s.label}? This cannot be undone.`)) return;
    URL.revokeObjectURL(photo.url);
    delete state.photos[s.key];
    setStatus(`Deleted the photo at ${s.label}.`, 'ok');
    render();
  }

  function deleteAll() {
    if (!confirm('Delete all photos, estimates and the person’s name? This cannot be undone.')) return;
    discardPending();
    Object.values(state.photos).forEach(p => URL.revokeObjectURL(p.url));
    state.session++;
    Object.assign(state, { selected: null, photos: {}, results: {}, preferred: {}, rounds: {}, busy: false, person: '' });
    $('personName').value = '';
    setStatus('All data deleted from this session.', 'ok');
    render();
  }

  // Placeholder generation: no AI model is connected in this build.
  function generate(regenerate) {
    const key = state.selected;
    if (!key || state.busy) return;
    if (!refs().length) return setStatus('Upload at least one photo before generating.', 'error');
    const s = BY_KEY[key];
    const session = state.session;
    state.busy = true;
    setStatus(`${regenerate ? 'Regenerating' : 'Generating'} five estimates for ${s.label}…`);
    render();
    setTimeout(() => {
      if (session !== state.session) return;
      state.busy = false;
      const round = (state.rounds[key] || 0) + 1;
      state.rounds[key] = round;
      state.results[key] = round;
      delete state.preferred[key];
      setStatus(`Five estimates ready for ${s.label}. Choose the one you prefer.`, 'ok');
      render();
    }, 1400);
  }

  function saveUrl(url, filename) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
  }

  function downloadEstimate(s, index) {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 1500;
    const g = canvas.getContext('2d');
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#E2EDEB';
    g.fillRect(100, 100, 1000, 1100);
    g.fillStyle = '#18212B';
    g.font = '56px Georgia, serif';
    g.fillText(s.label, 100, 1290);
    g.font = '26px sans-serif';
    g.fillStyle = '#4C5866';
    g.fillText(`Estimate ${index + 1} of 5. AI-generated estimate, not an authentic photograph.`, 100, 1350);
    if (state.person) g.fillText(state.person, 100, 1395);
    canvas.toBlob(blob => {
      const url = URL.createObjectURL(blob);
      saveUrl(url, `mylife-${s.key}-estimate-${index + 1}.png`);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
    setStatus(`Downloaded estimate ${index + 1} for ${s.label}.`, 'ok');
  }

  function download() {
    const s = state.selected && BY_KEY[state.selected];
    if (!s) return;
    const pref = state.preferred[s.key];
    if (state.results[s.key] && pref !== undefined) return downloadEstimate(s, pref);
    const photo = state.photos[s.key];
    if (!photo) return;
    const ext = ((photo.name.match(/\.(jpe?g|png|webp)$/i) || ['.jpg'])[0]).toLowerCase();
    saveUrl(photo.url, `mylife-${s.key}-original${ext}`);
    setStatus(`Downloaded the original photo at ${s.label}.`, 'ok');
  }

  // Events
  $('sidebar').addEventListener('click', e => {
    const up = e.target.closest('.slot-upload');
    const pick = e.target.closest('.slot');
    if (up) {
      selectAge(up.dataset.key);
      $('fileInput').click();
    } else if (pick) {
      selectAge(pick.dataset.key);
    }
  });
  $('refList').addEventListener('click', e => {
    const b = e.target.closest('button[data-key]');
    if (b) selectAge(b.dataset.key);
  });
  $('gallery').addEventListener('click', e => {
    const tile = e.target.closest('.tile');
    if (!tile || tile.disabled || !state.selected) return;
    state.preferred[state.selected] = Number(tile.dataset.index);
    setStatus(`Estimate ${Number(tile.dataset.index) + 1} marked as preferred.`, 'ok');
    render();
  });
  $('menuBtn').addEventListener('click', () => {
    const open = $('sidebar').classList.toggle('open');
    $('menuBtn').setAttribute('aria-expanded', String(open));
  });
  $('personName').addEventListener('input', e => { state.person = e.target.value.trim(); });
  $('chooseBtn').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', onFileChosen);
  $('consent').addEventListener('change', renderPanel);
  $('saveBtn').addEventListener('click', savePending);
  $('cancelBtn').addEventListener('click', () => {
    discardPending();
    setStatus('Upload cancelled.');
    render();
  });
  $('deleteBtn').addEventListener('click', deleteSelectedPhoto);
  $('generateBtn').addEventListener('click', () => generate(false));
  $('regenBtn').addEventListener('click', () => generate(true));
  $('downloadBtn').addEventListener('click', download);
  $('deleteAllBtn').addEventListener('click', deleteAll);

  setStatus('Choose an age in the sidebar to begin.');
  render();
})();