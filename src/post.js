import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// ACES plus a contrast/saturation grade, done inside every material's tone-mapping step (no extra pass)
const GRADE = /* glsl */ `
vec3 CustomToneMapping( vec3 color ) {
  vec3 c = ACESFilmicToneMapping( color );
  vec3 p = pow( max( c, 0.0 ), vec3( 1.0 / 2.2 ) );
  float l = dot( p, vec3( 0.2126, 0.7152, 0.0722 ) );
  p = mix( vec3( l ), p, 1.12 );
  p = clamp( ( p - 0.4 ) * 1.07 + 0.4, 0.0, 1.0 );
  return pow( p, vec3( 2.2 ) );
}`;

export function installGrading(renderer) {
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  if (!chunk.includes('ACESFilmicToneMapping( color );')) {
    THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(
      'vec3 CustomToneMapping( vec3 color ) { return color; }', GRADE);
  }
  renderer.toneMapping = THREE.CustomToneMapping;
}

// Display-space sharpen + vignette, only on high quality (an MSAA HDR target is costly on iGPUs)
const SharpenShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTexel: { value: new THREE.Vector2() },
    uSharpen: { value: 0.4 },
    uVignette: { value: 0.22 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    uniform float uSharpen, uVignette;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, uTexel.y)).rgb;
      vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, uTexel.y)).rgb;
      vec3 e = texture2D(tDiffuse, vUv + vec2(uTexel.x, 0.0)).rgb;
      vec3 w = texture2D(tDiffuse, vUv - vec2(uTexel.x, 0.0)).rgb;
      // contrast-adaptive: sharpen less where edges are already strong
      vec3 mn = min(c, min(min(n, s), min(e, w)));
      vec3 mx = max(c, max(max(n, s), max(e, w)));
      vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
      c = clamp(c + (4.0 * c - n - s - e - w) * 0.25 * uSharpen * amp, 0.0, 1.0);
      vec2 d = vUv - 0.5;
      c *= 1.0 - uVignette * smoothstep(0.25, 0.85, dot(d, d) * 2.2);
      gl_FragColor = vec4(c, 1.0);
    }`,
};

export class Post {
  constructor(renderer, scene, camera, quality) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    installGrading(renderer);
    if (quality !== 'high') return;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(new OutputPass());
    this.sharpen = new ShaderPass(SharpenShader);
    this.composer.addPass(this.sharpen);
    this.setSize(innerWidth, innerHeight);
  }

  setSize(w, h) {
    if (!this.composer) return;
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    const s = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.sharpen.uniforms.uTexel.value.set(1 / s.x, 1 / s.y);
  }

  render() {
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }
}
