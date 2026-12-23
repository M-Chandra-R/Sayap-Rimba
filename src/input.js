// Keyboard-first input with optional pointer-lock mouse steering.
const BLOCK = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

export class Input {
  constructor(dom) {
    this.dom = dom;
    this.keys = new Set();
    this.pressed = new Set();
    this.mouse = { dx: 0, dy: 0, wheel: 0 };
    this.buttons = new Set(); // mouse buttons held while the pointer is locked
    this.locked = false;
    this.lastMouseTime = -1e9;
    this.lastLookTime = -1e9;
    this.enabled = false;
    this.touch = false; // set by TouchControls; no pointer lock on phones
    this.stick = { x: 0, y: 0 }; // analog steering from the touch stick, -1..1

    addEventListener('keydown', (e) => {
      // typing in a text field (chat) never steers the bird
      if (e.target instanceof HTMLElement && e.target.matches('input, textarea')) return;
      if (BLOCK.has(e.code) && this.enabled) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => {
      this.keys.clear();
      this.buttons.clear();
    });
    document.addEventListener('mousedown', (e) => {
      if (this.locked) this.buttons.add(e.button);
    });
    document.addEventListener('mouseup', (e) => this.buttons.delete(e.button));
    document.addEventListener('wheel', (e) => {
      if (this.locked) this.mouse.wheel += Math.sign(e.deltaY);
    }, { passive: true });
    document.addEventListener('contextmenu', (e) => {
      if (this.locked) e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mouse.dx += e.movementX;
      this.mouse.dy += e.movementY;
      this.lastMouseTime = performance.now();
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === dom;
      if (!this.locked) this.buttons.clear();
    });
    dom.addEventListener('click', () => {
      if (this.enabled && !this.locked && !this.touch) dom.requestPointerLock?.();
    });
  }

  // on-screen buttons act like held keys
  press(code) {
    if (!this.keys.has(code)) this.pressed.add(code);
    this.keys.add(code);
  }

  release(code) {
    this.keys.delete(code);
  }

  setButton(b, on) {
    if (on) this.buttons.add(b);
    else this.buttons.delete(b);
  }

  // a finger dragged across the screen, treated like mouse movement
  look(dx, dy) {
    this.mouse.dx += dx;
    this.mouse.dy += dy;
    this.lastLookTime = performance.now();
  }

  down(...codes) {
    return codes.some((c) => this.keys.has(c));
  }

  hit(code) {
    return this.pressed.has(code);
  }

  axis(neg, pos) {
    return (this.down(...pos) ? 1 : 0) - (this.down(...neg) ? 1 : 0);
  }

  get usingMouse() {
    const now = performance.now();
    return (this.locked && now - this.lastMouseTime < 2500) || now - this.lastLookTime < 2500;
  }

  endFrame() {
    this.pressed.clear();
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    this.mouse.wheel = 0;
  }

  button(b) {
    return this.buttons.has(b);
  }

  releaseLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }
}
