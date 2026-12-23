// Render budgets per quality tier, and the render resolution setting (fixed scale or automatic).

// `mobile` is the low tier on a touch device: same look, smaller budgets.
// liteAssets: load the smaller textures and simplified terrain made by tools/optimize-assets.mjs
const PROFILES = {
  mobile: {
    pixelRatio: 1, msaa: false, shadowMap: 1024, shadowExtent: 70, shadowEvery: 2,
    water: { mode: 'sky' }, grass: { count: 6000, size: 64, blades: 4 },
    vegDensity: 0.4, lodScale: 0.55, terrainLite: true, liteAssets: true, ambient: 80,
  },
  low: {
    pixelRatio: 1, msaa: false, shadowMap: 1024, shadowExtent: 80, shadowEvery: 2,
    water: { mode: 'sky' }, grass: { count: 10000, size: 80, blades: 4 },
    vegDensity: 0.45, lodScale: 0.6, terrainLite: true, liteAssets: true, ambient: 140,
  },
  medium: {
    pixelRatio: 1.25, msaa: true, shadowMap: 2048, shadowExtent: 95, shadowEvery: 2,
    water: { mode: 'mirror', res: 384, every: 2 }, grass: { count: 24000, size: 116, blades: 7 },
    vegDensity: 0.75, lodScale: 0.85, terrainLite: false, ambient: 260,
  },
  high: {
    pixelRatio: 2, msaa: false, shadowMap: 4096, shadowExtent: 95, shadowEvery: 1,
    water: { mode: 'mirror', res: 1024, every: 1 }, grass: { count: 48000, size: 144, blades: 7 },
    vegDensity: 1.0, lodScale: 1.35, terrainLite: false, ambient: 260,
  },
};

export function renderProfile(quality, touch) {
  const key = quality === 'low' && touch ? 'mobile' : quality;
  return { tier: key, ...(PROFILES[key] ?? PROFILES.medium) };
}

// 'auto' or a percentage of the tier's base resolution
export const RES_STEPS = ['auto', '100', '85', '70', '50'];
const AUTO_MIN = 0.6;
const AUTO_SLOW = 45; // fps below this lowers the resolution
const AUTO_FAST = 56; // fps above this (for a while) raises it again

/**
 * Owns renderer.setPixelRatio. Fixed settings scale the tier's base ratio;
 * 'auto' measures fps once a second and steps the scale down or back up.
 */
export class Resolution {
  constructor(renderer, base, onResize) {
    this.renderer = renderer;
    this.base = Math.min(devicePixelRatio, base);
    this.onResize = onResize;
    this.mode = 'auto';
    this.scale = 1;
    this.frames = 0;
    this.time = 0;
    this.fastFor = 0;
  }

  set(mode) {
    this.mode = RES_STEPS.includes(mode) ? mode : '100';
    this.scale = this.mode === 'auto' ? 1 : +this.mode / 100;
    this.fastFor = 0;
    this.apply();
  }

  apply() {
    const pr = Math.max(0.35, this.base * this.scale);
    if (Math.abs(pr - this.renderer.getPixelRatio()) < 0.01) return;
    this.renderer.setPixelRatio(pr);
    this.onResize();
  }

  // call once per rendered frame with the frame time in seconds
  tick(dt, active) {
    if (this.mode !== 'auto' || !active) {
      this.frames = 0;
      this.time = 0;
      return;
    }
    this.frames++;
    this.time += dt;
    if (this.time < 1) return;
    const fps = this.frames / this.time;
    this.frames = 0;
    this.time = 0;
    if (fps < AUTO_SLOW && this.scale > AUTO_MIN) {
      this.scale = Math.max(AUTO_MIN, this.scale - 0.1);
      this.fastFor = 0;
      this.apply();
    } else if (fps > AUTO_FAST && this.scale < 1) {
      // only climb back after a few steady seconds, so it doesn't bounce
      if (++this.fastFor >= 3) {
        this.scale = Math.min(1, this.scale + 0.05);
        this.fastFor = 0;
        this.apply();
      }
    } else this.fastFor = 0;
  }

  get label() {
    return `${Math.round(this.scale * 100)}%`;
  }
}
