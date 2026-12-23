// Touch controls for phones and tablets: a steering stick, drag-to-aim, and on-screen buttons that feed Input.
const $ = (id) => document.getElementById(id);

const STICK_R = 56; // px the knob can travel from the stick centre
const DEAD = 0.12;
const LOOK_GAIN = 1.6; // drag pixels -> mouse pixels

export const touchWanted = () => new URLSearchParams(location.search).has('touch') || matchMedia('(pointer: coarse)').matches;

export class TouchControls {
  constructor(input, { onChat }) {
    this.input = input;
    this.onChat = onChat;
    this.held = new Map(); // pointerId -> release()
    this.toggled = new Set(); // codes latched on by toggle buttons
    this.stickId = null;
    this.lookId = null;
    this.last = new Map(); // pointerId -> last position, for drags
    this.playing = false;
    input.touch = true;
    document.body.classList.add('touch');

    this.pad = $('touch-pad');
    this.base = $('touch-stick');
    this.knob = $('touch-knob');
    this.pad.addEventListener('pointerdown', (e) => this.padDown(e));
    this.pad.addEventListener('pointermove', (e) => this.padMove(e));
    for (const t of ['pointerup', 'pointercancel']) this.pad.addEventListener(t, (e) => this.padUp(e));

    // [data-key]: held while the finger is down; [data-toggle]: tap on, tap off; [data-mouse]: a mouse button
    for (const el of document.querySelectorAll('[data-key], [data-toggle], [data-mouse]')) {
      el.addEventListener('pointerdown', (e) => this.buttonDown(e, el));
      el.addEventListener('pointermove', (e) => this.buttonMove(e, el));
      for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, (e) => this.buttonUp(e));
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    $('t-chat').addEventListener('click', () => this.onChat());
    const fs = $('t-full');
    if (!document.fullscreenEnabled) fs.classList.add('hidden');
    fs.addEventListener('click', () => this.toggleFullscreen());
    // weapon slots in the HUD are tappable
    $('br-slots').addEventListener('pointerdown', (e) => {
      const span = e.target.closest('span');
      if (!span) return;
      const i = [...span.parentNode.children].indexOf(span);
      this.tap(`Digit${i + 1}`);
    });
    // starting a game is a good moment to go fullscreen on a phone
    for (const el of document.querySelectorAll('.mode, #btn-mp-join, #btn-resume')) {
      el.addEventListener('click', () => this.enterFullscreen());
    }
  }

  // ------------------------------------------------------------ stick + look pad
  padDown(e) {
    e.preventDefault();
    // tapping the game closes the on-screen keyboard (chat)
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    if (e.clientX < innerWidth * 0.42 && this.stickId === null) {
      this.stickId = e.pointerId;
      this.origin = { x: e.clientX, y: e.clientY };
      this.base.style.left = `${e.clientX}px`;
      this.base.style.top = `${e.clientY}px`;
      this.base.classList.add('on');
      this.setKnob(0, 0);
    } else if (this.lookId === null) {
      this.lookId = e.pointerId;
      this.last.set(e.pointerId, { x: e.clientX, y: e.clientY });
    } else return;
    this.pad.setPointerCapture(e.pointerId);
  }

  padMove(e) {
    if (e.pointerId === this.stickId) {
      let dx = e.clientX - this.origin.x;
      let dy = e.clientY - this.origin.y;
      const len = Math.hypot(dx, dy);
      if (len > STICK_R) {
        dx *= STICK_R / len;
        dy *= STICK_R / len;
      }
      this.setKnob(dx, dy);
      const dead = (v) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));
      this.input.stick.x = dead(dx / STICK_R);
      this.input.stick.y = dead(-dy / STICK_R);
    } else if (e.pointerId === this.lookId) {
      this.lookBy(e);
    }
  }

  padUp(e) {
    if (e.pointerId === this.stickId) this.resetStick();
    if (e.pointerId === this.lookId) this.lookId = null;
    this.last.delete(e.pointerId);
  }

  lookBy(e) {
    const p = this.last.get(e.pointerId);
    if (!p) return;
    this.input.look((e.clientX - p.x) * LOOK_GAIN, (e.clientY - p.y) * LOOK_GAIN);
    this.last.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  setKnob(dx, dy) {
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  resetStick() {
    this.stickId = null;
    this.input.stick.x = 0;
    this.input.stick.y = 0;
    this.base.classList.remove('on');
    this.base.style.left = '';
    this.base.style.top = '';
    this.setKnob(0, 0);
  }

  // ------------------------------------------------------------ buttons
  buttonDown(e, el) {
    e.preventDefault();
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    el.classList.add('down');
    const { key, toggle, mouse } = el.dataset;
    let release = () => {};
    if (toggle) {
      const on = !this.toggled.has(toggle);
      this.setToggle(toggle, on);
    } else if (mouse !== undefined) {
      this.input.setButton(+mouse, true);
      release = () => this.input.setButton(+mouse, false);
    } else if (key) {
      this.input.press(key);
      release = () => this.input.release(key);
    }
    // the fire button also aims: drag it around like the look pad
    if (el.hasAttribute('data-aim')) this.last.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.held.set(e.pointerId, () => {
      el.classList.remove('down');
      release();
    });
  }

  buttonMove(e, el) {
    if (this.held.has(e.pointerId) && el.hasAttribute('data-aim')) this.lookBy(e);
  }

  buttonUp(e) {
    this.held.get(e.pointerId)?.();
    this.held.delete(e.pointerId);
    this.last.delete(e.pointerId);
  }

  // `code` is a key code, or Mouse0..2 for a mouse button
  setToggle(code, on) {
    if (on) this.toggled.add(code);
    else this.toggled.delete(code);
    if (code.startsWith('Mouse')) this.input.setButton(+code.slice(5), on);
    else if (on) this.input.press(code);
    else this.input.release(code);
    for (const el of document.querySelectorAll(`[data-toggle="${code}"]`)) el.classList.toggle('active', on);
  }

  // a key press for exactly one frame
  tap(code) {
    this.input.press(code);
    requestAnimationFrame(() => requestAnimationFrame(() => this.input.release(code)));
  }

  releaseAll() {
    for (const release of this.held.values()) release();
    this.held.clear();
    for (const code of [...this.toggled]) this.setToggle(code, false);
    this.resetStick();
    this.lookId = null;
    this.last.clear();
  }

  // ------------------------------------------------------------ fullscreen
  enterFullscreen() {
    if (!document.fullscreenEnabled || document.fullscreenElement) return;
    document.documentElement.requestFullscreen({ navigationUI: 'hide' })
      .then(() => screen.orientation?.lock?.('landscape'))
      .catch(() => {});
  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else this.enterFullscreen();
  }

  // ------------------------------------------------------------ per frame
  update({ playing, br, alive, weapon, inv }) {
    if (playing !== this.playing) {
      this.playing = playing;
      if (!playing) this.releaseAll();
    }
    const body = document.body.classList;
    body.toggle('touch-play', playing);
    body.toggle('touch-dead', br && !alive);
    body.toggle('touch-sniper', br && weapon === 'sniper');
    if (weapon !== 'sniper' && this.toggled.has('Mouse2')) this.setToggle('Mouse2', false);
    if (br && inv) {
      const counts = `${inv.egg}|${inv.shield}|${inv.heal}`;
      if (counts !== this.counts) {
        this.counts = counts;
        $('t-egg').dataset.n = inv.egg;
        $('t-shield').dataset.n = inv.shield;
        $('t-heal').dataset.n = inv.heal;
      }
    }
  }
}
