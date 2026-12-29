// Line icons for the on-screen buttons and skill slots (24×24, drawn in currentColor).
const P = {
  fire: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',
  aim: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21M10.5 7.5v6M7.5 10.5h6"/>',
  lift: '<path d="m6 13 6-6 6 6M6 19l6-6 6 6"/>',
  dive: '<path d="m6 5 6 6 6-6M6 11l6 6 6-6"/>',
  nitro: '<path d="M12 22c-4 0-7-2.8-7-6.6 0-3.1 2-5.2 3.6-7 .4 1.8 1.3 3 2.6 3.6C11 8 12.5 4.6 15 2c.3 3.5 1.6 5.6 3 7.6 1 1.5 1.9 3.4 1.9 5.6C19.9 19.2 16 22 12 22Z"/><path d="M12 19c-1.6 0-2.7-1-2.7-2.4 0-1.5 1.3-2.5 2.7-4.3 1.4 1.8 2.7 2.8 2.7 4.3 0 1.4-1.1 2.4-2.7 2.4Z"/>',
  egg: '<path d="M12 3c3.6 0 6.5 5.4 6.5 10.2A6.5 6.5 0 0 1 5.5 13.2C5.5 8.4 8.4 3 12 3Z"/><path d="m8.5 12.5 2 1.6 1.7-2 1.8 2 1.6-1.6"/>',
  shield: '<path d="M12 2.5 4.5 5.5v6c0 4.8 3.2 8.6 7.5 10 4.3-1.4 7.5-5.2 7.5-10v-6Z"/><path d="M9 9.5a4 4 0 0 1 3-1.5"/>',
  heal: '<path d="M12 20.5s-8-4.7-8-10.3A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 8 2.6c0 5.6-8 10.3-8 10.3Z"/><path d="M12 10.5v5M9.5 13h5"/>',
  invis: '<path d="M5 20V10a7 7 0 0 1 14 0v10l-2.4-1.8L14.3 20 12 18.2 9.7 20l-2.3-1.8Z"/><circle cx="9.5" cy="10.5" r="1.1" fill="currentColor"/><circle cx="14.5" cy="10.5" r="1.1" fill="currentColor"/>',
  smoke: '<path d="M7 18h10.5a3.5 3.5 0 0 0 .4-7A5.5 5.5 0 0 0 7.4 9.6 4.2 4.2 0 0 0 7 18Z"/><path d="M3 21.5h7M13.5 21.5H21"/>',
  hawk: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3.2"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  poop: '<path d="M12.5 3c.4 1.8-.6 2.8-2 3.3h3.2c1.6 0 2.7 1.1 2.4 2.6 1.9.2 3 1.4 2.8 3 1.7.4 2.6 1.8 2.3 3.4-.4 2.6-3.6 4.2-9.2 4.2s-8.8-1.6-9.2-4.2c-.3-1.6.6-3 2.3-3.4-.2-1.6.9-2.8 2.8-3-.3-1.5.8-2.6 2.4-2.6"/><circle cx="9.5" cy="14" r=".9" fill="currentColor"/><circle cx="14.5" cy="14" r=".9" fill="currentColor"/>',
  pause: '<path d="M8.5 5v14M15.5 5v14"/>',
  chat: '<path d="M4 5.5h16v10H10l-4.5 3.5v-3.5H4Z"/>',
  score: '<path d="M7 4h10v5a5 5 0 0 1-10 0ZM7 6H4c0 3 1.3 4.6 3.4 5M17 6h3c0 3-1.3 4.6-3.4 5M12 14v4M8 21h8M9.5 18h5"/>',
  camera: '<path d="M3 7.5h4l1.6-2.5h6.8L17 7.5h4V19H3Z"/><circle cx="12" cy="13" r="3.5"/>',
  map: '<path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20Z"/><path d="M9 4v13.5M15 6.5V20"/>',
  time: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  restart: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
  full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  slower: '<path d="m13 6-6 6 6 6M19 6l-6 6 6 6"/>',
  faster: '<path d="m11 6 6 6-6 6M5 6l6 6-6 6"/>',
};

export const ICON_NAMES = Object.keys(P);

export const iconSvg = (name, attrs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${attrs}>${P[name]}</svg>`;

// swaps the text of every [data-icon] element for its icon; the old text stays as the accessible name
export function applyIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    const label = el.getAttribute('aria-label') || el.textContent.trim();
    if (label) {
      el.setAttribute('aria-label', label);
      el.title ||= label;
    }
    el.innerHTML = iconSvg(el.dataset.icon);
  }
}

// an icon as an image (for canvas textures); resolves once the browser has decoded it
export function iconImage(name, color, size = 128) {
  const svg = iconSvg(name, `width="${size}" height="${size}"`).replace('stroke="currentColor"', `stroke="${color}"`).replaceAll('fill="currentColor"', `fill="${color}"`);
  const img = new Image(size, size);
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return img.decode().then(() => img);
}
