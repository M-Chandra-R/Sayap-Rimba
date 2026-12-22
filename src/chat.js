import { CHAT } from './shared/rules.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const KEEP = 40; // lines kept in the log
const FADE = 10; // seconds a line stays visible while the chat is closed

/** Room chat: a log above the vitals, and an input line opened with T. */
export class Chat {
  constructor({ onSend, onClose }) {
    this.el = $('br-chat');
    this.log = $('br-chat-log');
    this.form = $('br-chat-form');
    this.input = $('br-chat-input');
    this.input.maxLength = CHAT.max;
    this.onSend = onSend;
    this.onClose = onClose;
    this.open = false;
    this.lines = [];
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      if (text) this.onSend(text);
      this.close(true);
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        this.close(false);
      }
    });
    // clicking back into the game closes the chat instead of leaving it half-open
    this.input.addEventListener('blur', () => {
      if (this.open) this.close(false);
    });
  }

  show() {
    if (this.open) return;
    this.open = true;
    this.el.classList.add('open');
    this.form.classList.remove('hidden');
    this.input.value = '';
    this.input.focus();
    this.log.scrollTop = this.log.scrollHeight;
  }

  close(sent) {
    if (!this.open) return;
    this.open = false;
    this.el.classList.remove('open');
    this.form.classList.add('hidden');
    this.input.blur();
    this.onClose?.(sent);
  }

  // { name, color, text } from a player, or { system: true, text } for game announcements
  add({ name, color, text, mine = false, system = false }) {
    const div = document.createElement('div');
    div.className = `line${system ? ' system' : ''}${mine ? ' mine' : ''}`;
    if (system) div.textContent = text;
    else {
      const c = `#${(color ?? 0xffffff).toString(16).padStart(6, '0')}`;
      div.innerHTML = `<b style="color:${c}">${esc(name)}</b> ${esc(text)}`;
    }
    this.log.appendChild(div);
    this.lines.push({ div, t: performance.now() });
    while (this.lines.length > KEEP) this.lines.shift().div.remove();
    this.log.scrollTop = this.log.scrollHeight;
  }

  system(text) {
    this.add({ system: true, text });
  }

  clear() {
    this.close(false);
    for (const l of this.lines) l.div.remove();
    this.lines = [];
  }

  update() {
    const now = performance.now();
    for (const l of this.lines) l.div.classList.toggle('old', now - l.t > FADE * 1000);
  }
}
