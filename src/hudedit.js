// Touch HUD layout: where the on-screen buttons sit and how big they are, plus the editor to change it.
// Only items the player moved or resized are stored; everything else keeps the stylesheet layout.
const $ = (id) => document.getElementById(id);
const KEY = 'sayap-hud';

const ITEMS = {
  't-fire': 'Tembak', 't-aim': 'Bidik', 't-lift': 'Naik', 't-nitro': 'Nitro', 't-dive': 'Tukik',
  't-egg': 'Telur', 't-shield': 'Perisai', 't-heal': 'Cacing',
  't-invis': 'Invisible', 't-smoke': 'Kabut Asap', 't-hawk': 'Mata Elang', 't-poop': 'Berak',
  'touch-speed': 'Kecepatan', 'touch-stick': 'Joystick',
};
const SELECTOR = Object.keys(ITEMS).map((id) => `#${id}`).join(', ');
const MIN_SIZE = 32;
const MAX_SIZE = 180;

const load = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    return { alpha: v?.alpha ?? 1, items: v?.items ?? {} };
  } catch {
    return { alpha: 1, items: {} };
  }
};

// the elements that take the size: the button itself, or each button of a group
const sized = (el) => (el.id === 'touch-speed' ? [...el.children] : [el]);
const sizeOf = (el) => sized(el)[0].offsetWidth;

export class HudLayout {
  constructor(touch) {
    this.touch = touch;
    this.layout = load();
    this.apply();
  }

  // positions are fractions of the screen, so a layout survives rotation and other phones
  apply(layout = this.layout) {
    document.body.style.setProperty('--hud-alpha', layout.alpha);
    document.body.classList.toggle('hud-custom', Object.keys(layout.items).length > 0);
    for (const id of Object.keys(ITEMS)) {
      const el = $(id);
      const it = layout.items[id];
      this.place(el, it ? `${it.x * 100}%` : '', it ? `${it.y * 100}%` : '', it?.size);
    }
    const st = layout.items['touch-stick'];
    this.touch?.setStick(st ? { left: `${st.x * 100}%`, top: `${st.y * 100}%` } : null, st?.size);
  }

  // empty strings fall back to the stylesheet
  place(el, left, top, size) {
    const custom = left !== '';
    el.classList.toggle('hud-placed', custom);
    el.style.left = left;
    el.style.top = top;
    for (const b of sized(el)) {
      b.style.width = size ? `${size}px` : '';
      b.style.height = size ? `${size}px` : '';
      if (el.id !== 'touch-stick') b.style.fontSize = size ? `${Math.max(9, Math.round(size * 0.15))}px` : '';
    }
    if (el.id === 'touch-stick') el.style.margin = size ? `${-size / 2}px 0 0 ${-size / 2}px` : '';
  }

  save(layout) {
    this.layout = layout;
    localStorage.setItem(KEY, JSON.stringify(layout));
    this.apply();
  }
}

/**
 * Full-screen editor over the paused game: tap a control to select it, drag to move,
 * the slider sets its size. Edits stay live until Save; Cancel restores the saved layout.
 */
export class HudEditor {
  constructor(hud) {
    this.hud = hud;
    this.root = $('hud-editor');
    this.sizeIn = $('he-size');
    this.alphaIn = $('he-alpha');
    this.sel = null;
    this.drag = null;
    this.onDown = (e) => this.down(e);
    this.onMove = (e) => this.move(e);
    this.onUp = () => { this.drag = null; };
    this.sizeIn.addEventListener('input', () => this.resize(+this.sizeIn.value));
    this.alphaIn.addEventListener('input', () => {
      this.draft.alpha = +this.alphaIn.value / 100;
      document.body.style.setProperty('--hud-alpha', this.draft.alpha);
      $('he-alpha-val').textContent = `${this.alphaIn.value}%`;
    });
    $('he-reset').addEventListener('click', () => {
      this.draft = { alpha: 1, items: {} };
      this.hud.apply(this.draft);
      this.measure();
      this.select(null);
      this.alphaIn.value = 100;
      $('he-alpha-val').textContent = '100%';
    });
    $('he-cancel').addEventListener('click', () => this.close(false));
    $('he-save').addEventListener('click', () => this.close(true));
  }

  open(onClose) {
    this.onClose = onClose;
    this.draft = structuredClone(this.hud.layout);
    document.body.classList.add('hud-editing');
    this.root.classList.remove('hidden');
    this.measure();
    this.select(null);
    this.alphaIn.value = Math.round(this.draft.alpha * 100);
    $('he-alpha-val').textContent = `${this.alphaIn.value}%`;
    document.addEventListener('pointerdown', this.onDown, true);
    document.addEventListener('pointermove', this.onMove, true);
    document.addEventListener('pointerup', this.onUp, true);
    document.addEventListener('pointercancel', this.onUp, true);
  }

  // each control's size with the stylesheet layout, so the slider can show a percentage
  measure() {
    this.base = {};
    for (const id of Object.keys(ITEMS)) {
      const el = $(id);
      const it = this.draft.items[id];
      if (it) this.hud.place(el, '', '', null);
      this.base[id] = sizeOf(el) || 48;
      if (it) this.hud.place(el, `${it.x * 100}%`, `${it.y * 100}%`, it.size);
    }
  }

  close(save) {
    document.removeEventListener('pointerdown', this.onDown, true);
    document.removeEventListener('pointermove', this.onMove, true);
    document.removeEventListener('pointerup', this.onUp, true);
    document.removeEventListener('pointercancel', this.onUp, true);
    this.select(null);
    this.root.classList.add('hidden');
    document.body.classList.remove('hud-editing');
    if (save) this.hud.save(this.draft);
    else this.hud.apply();
    this.onClose?.();
  }

  select(el) {
    this.sel?.classList.remove('he-sel');
    this.sel = el;
    el?.classList.add('he-sel');
    this.sizeIn.disabled = !el;
    $('he-name').textContent = el ? ITEMS[el.id] : 'Ketuk tombol untuk memilih, lalu geser';
    if (el) {
      const pct = Math.round((sizeOf(el) / this.base[el.id]) * 100);
      this.sizeIn.value = pct;
      $('he-size-val').textContent = `${pct}%`;
    } else $('he-size-val').textContent = '';
  }

  // the item's current centre and size become its stored entry
  commit(el, cx, cy, size) {
    this.draft.items[el.id] = { x: +(cx / innerWidth).toFixed(4), y: +(cy / innerHeight).toFixed(4), size: Math.round(size) };
    document.body.classList.add('hud-custom');
    this.hud.place(el, `${cx}px`, `${cy}px`, size);
  }

  down(e) {
    const el = e.target.closest?.(SELECTOR);
    if (!el || e.target.closest('#hud-editor')) return;
    // the editor owns the touch: the button underneath must not fire
    e.preventDefault();
    e.stopPropagation();
    this.select(el);
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    this.drag = { id: e.pointerId, el, dx: e.clientX - cx, dy: e.clientY - cy };
    el.setPointerCapture?.(e.pointerId);
  }

  move(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    e.preventDefault();
    e.stopPropagation();
    // keep the whole control on screen
    const r = d.el.getBoundingClientRect();
    const cx = Math.min(innerWidth - r.width / 2, Math.max(r.width / 2, e.clientX - d.dx));
    const cy = Math.min(innerHeight - r.height / 2, Math.max(r.height / 2, e.clientY - d.dy));
    this.commit(d.el, cx, cy, sizeOf(d.el));
  }

  resize(pct) {
    const el = this.sel;
    if (!el) return;
    const size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, (this.base[el.id] * pct) / 100));
    const r = el.getBoundingClientRect();
    this.commit(el, r.left + r.width / 2, r.top + r.height / 2, size);
    $('he-size-val').textContent = `${pct}%`;
  }
}
