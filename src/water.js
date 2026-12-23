import * as THREE from 'three';
import { Water } from 'three/addons/objects/Water.js';


function softSprite() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.4, 'rgba(255,255,255,0.5)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class WaterSystem {
  // cfg: { mode: 'mirror', res, every } re-renders the scene for reflections; { mode: 'sky' } reflects the sky colour only
  constructor(scene, hf, world, normals, cfg, sunDir) {
    this.scene = scene;
    this.hf = hf;
    this.world = world;
    normals.wrapS = normals.wrapT = THREE.RepeatWrapping;
    this.normals = normals;
    this.sprite = softSprite();
    this.time = 0;
    this.lake(cfg, sunDir);
    this.stream();
    this.waterfall();
  }

  // Lake + rivers: planar mirror reflections (three's Water) with shore foam / shallow fade
  lake(cfg, sunDir) {
    const sky = cfg.mode === 'sky';
    const size = this.hf.size;
    const geo = new THREE.PlaneGeometry(size, size, 1, 1);
    const water = new Water(geo, {
      // the sky mode never draws into the mirror target, so keep it tiny
      textureWidth: sky ? 4 : cfg.res ?? 512,
      textureHeight: sky ? 4 : cfg.res ?? 512,
      waterNormals: this.normals,
      sunDirection: sunDir.clone(),
      sunColor: 0xfff2d8,
      waterColor: 0x1a3a30,
      distortionScale: 2.2,
      fog: true,
      alpha: 1.0,
      clipBias: 0.002,
    });
    water.rotation.x = -Math.PI / 2;
    water.position.y = this.world.waterLevel;
    const u = water.material.uniforms;
    u.size.value = 3.2;
    u.heightTex = { value: this.hf.depthTexture() };
    u.uHalf = { value: this.hf.half };
    u.uN = { value: this.hf.n };
    u.uSkyRefl = { value: new THREE.Color(0.5, 0.56, 0.55) };
    u.uSkyTop = { value: new THREE.Color(0.3, 0.45, 0.7) };
    if (sky) {
      water.material.fragmentShader = water.material.fragmentShader
        .replace('uniform sampler2D mirrorSampler;', 'uniform sampler2D mirrorSampler;\nuniform vec3 uSkyRefl, uSkyTop;')
        // fake reflection along the reflected ray: the dark tree line at grazing angles, then horizon,
        // then blue sky, with soft bright patches standing in for clouds
        .replace(/vec3 reflectionSample = .*;/, `
          vec3 rdir = reflect(-eyeDirection, surfaceNormal);
          // the real sky is HDR in the mirror target and the murky tint below eats blue, so boost it
          vec3 treeLine = uSkyRefl * vec3(0.2, 0.28, 0.2);
          vec3 reflectionSample = mix(treeLine, uSkyRefl * 1.8, smoothstep(0.02, 0.1, rdir.y));
          reflectionSample = mix(reflectionSample, uSkyTop * vec3(2.2, 2.6, 3.4), smoothstep(0.1, 0.35, rdir.y));
          float cloud = smoothstep(0.45, 0.9, noise.y * 0.5 + 0.5) * smoothstep(0.08, 0.25, rdir.y);
          reflectionSample = mix(reflectionSample, vec3(dot(uSkyTop, vec3(1.0))), cloud * 0.6);`);
    }
    water.material.fragmentShader = water.material.fragmentShader
      .replace('uniform vec3 waterColor;', 'uniform vec3 waterColor;\nuniform sampler2D heightTex;\nuniform float uHalf, uN;')
      .replace('gl_FragColor = vec4( outgoingLight, alpha );', `
        vec2 huv = ((worldPosition.xz + uHalf) / (2.0 * uHalf) * (uN - 1.0) + 0.5) / uN;
        float th = texture2D(heightTex, huv).r * 20.0 - 10.0;
        float depth = max(0.0, worldPosition.y - th);
        float shore = 1.0 - smoothstep(0.0, 1.1, depth);
        // murky tannin water gets darker with depth
        outgoingLight *= mix(vec3(1.0), vec3(0.72, 0.8, 0.66), smoothstep(0.5, 5.0, depth));
        float wave = sin(time * 1.3 - depth * 8.0 + noise.x * 3.0);
        float foam = smoothstep(0.45, 0.95, shore * (0.55 + 0.45 * wave)) * smoothstep(0.0, 0.08, depth);
        outgoingLight = mix(outgoingLight, vec3(0.8, 0.84, 0.78) * (0.35 + diffuseLight * 0.4), foam * 0.5);
        gl_FragColor = vec4(outgoingLight, mix(alpha, 0.15, shore * shore));`);
    water.material.transparent = true;
    water.renderOrder = 1;
    this.water = water;
    this.scene.add(water);
    this.throttleMirror(water, sky ? 0 : cfg.every ?? 1);
    this.waterTiles = this.findWaterTiles();
    this.frustum = new THREE.Frustum();
    this.projView = new THREE.Matrix4();
  }

  // every = 0: never render the mirror; n > 1: refresh it every n-th frame. The eye always follows the camera.
  throttleMirror(water, every) {
    if (every === 1) return;
    const renderMirror = water.onBeforeRender;
    const eye = water.material.uniforms.eye.value;
    let frame = 1; // offset from the shadow map's frames (sky.js) so the two costs alternate
    water.onBeforeRender = (renderer, scene, camera, ...rest) => {
      if (every > 1 && frame++ % every === 0) renderMirror(renderer, scene, camera, ...rest);
      else eye.setFromMatrixPosition(camera.matrixWorld);
    };
  }

  // Boxes around every 50 m tile that actually holds water (lake + rivers)
  findWaterTiles(tiles = 16) {
    const { n, data, half } = this.hf;
    const W = this.world.waterLevel;
    const per = (n - 1) / tiles;
    const size = (half * 2) / tiles;
    const out = [];
    for (let tz = 0; tz < tiles; tz++) {
      for (let tx = 0; tx < tiles; tx++) {
        let min = Infinity;
        for (let r = Math.floor(tz * per); r <= Math.ceil((tz + 1) * per); r++) {
          for (let c = Math.floor(tx * per); c <= Math.ceil((tx + 1) * per); c++) min = Math.min(min, data[r * n + c]);
        }
        if (min < W + 0.5) {
          const x0 = -half + tx * size;
          const z0 = -half + tz * size;
          out.push(new THREE.Box3(new THREE.Vector3(x0, W - 1, z0), new THREE.Vector3(x0 + size, W + 1, z0 + size)));
        }
      }
    }
    return out;
  }

  // The mirror pass re-renders the whole scene, so skip it when no water tile is on screen
  cullReflection(camera) {
    camera.updateMatrixWorld();
    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    this.water.visible = this.waterTiles.some((b) => this.frustum.intersectsBox(b));
  }

  // Plateau stream: glossy PBR ribbon reflecting the environment map
  stream() {
    const pts = this.world.stream.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    pts.push(new THREE.Vector3(...this.world.waterfall.top));
    const curve = new THREE.CatmullRomCurve3(pts);
    const n = 80;
    const width = 7;
    const pos = [];
    const uv = [];
    const idx = [];
    let len = 0;
    let prev = curve.getPoint(0);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const p = curve.getPoint(t);
      len += p.distanceTo(prev);
      prev = p;
      const tan = curve.getTangent(t);
      const side = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
      const w = width * (i === n ? 1.25 : 1);
      for (const s of [-0.5, 0.5]) {
        pos.push(p.x + side.x * w * s, this.world.plateauWater, p.z + side.z * w * s);
        uv.push(s + 0.5, len / 6);
      }
      if (i < n) {
        const a = i * 2;
        idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const nrm = this.normals.clone();
    nrm.wrapS = nrm.wrapT = THREE.RepeatWrapping;
    nrm.repeat.set(1, 0.6);
    this.streamNormals = nrm;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0d211b, roughness: 0.03, metalness: 0.0, normalMap: nrm, normalScale: new THREE.Vector2(0.35, 0.35),
      envMapIntensity: 1.4,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.streamMesh = mesh;
    this.scene.add(mesh);
  }

  waterfall() {
    const top = new THREE.Vector3(...this.world.waterfall.top);
    const lakeC = new THREE.Vector3(...this.world.lake.center);
    const out = lakeC.clone().sub(top).setY(0).normalize();
    const side = new THREE.Vector3(-out.z, 0, out.x);
    const H = top.y - this.world.waterLevel + 0.5;
    const cols = 12;
    const rows = 48;
    const pos = [];
    const uv = [];
    const idx = [];
    for (let j = 0; j <= rows; j++) {
      const v = j / rows;
      const y = top.y - H * v;
      const o = 0.6 + 5.0 * Math.pow(v, 0.65);
      const w = 8 + 4 * v;
      for (let i = 0; i <= cols; i++) {
        const u = i / cols;
        const s = (u - 0.5) * w;
        const bulge = Math.sin(u * Math.PI) * 0.6;
        pos.push(top.x + out.x * (o + bulge) + side.x * s, y, top.z + out.z * (o + bulge) + side.z * s);
        uv.push(u, v * (H / 10));
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = j * (cols + 1) + i;
        idx.push(a, a + cols + 1, a + 1, a + 1, a + cols + 1, a + cols + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();

    this.fallUniforms = {
      tNoise: { value: this.normals },
      uTime: { value: 0 },
      uLight: { value: new THREE.Color(1, 1, 1) },
      uLen: { value: H / 10 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {}]),
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        #include <fog_pars_vertex>
        void main() {
          vUv = uv;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tNoise;
        uniform float uTime, uLen;
        uniform vec3 uLight;
        varying vec2 vUv;
        #include <fog_pars_fragment>
        void main() {
          float edge = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
          float n1 = texture2D(tNoise, vec2(vUv.x * 1.7, vUv.y * 0.35 - uTime * 0.9)).r;
          float n2 = texture2D(tNoise, vec2(vUv.x * 4.3 + 0.3, vUv.y * 0.8 - uTime * 1.5)).g;
          float n3 = texture2D(tNoise, vec2(vUv.x * 9.0 + 0.7, vUv.y * 1.6 - uTime * 2.3)).r;
          float streak = smoothstep(0.42, 0.8, n1 * 0.45 + n2 * 0.35 + n3 * 0.35);
          float topFade = smoothstep(0.0, 0.05, vUv.y / uLen);
          float a = edge * topFade * (0.35 + 0.6 * streak);
          vec3 col = mix(vec3(0.42, 0.55, 0.52), vec3(0.97, 1.0, 0.98), streak) * uLight;
          gl_FragColor = vec4(col, a);
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    Object.assign(mat.uniforms, this.fallUniforms);
    const fall = new THREE.Mesh(geo, mat);
    fall.renderOrder = 2;
    this.fall = fall;
    this.scene.add(fall);

    // churning foam disc at the plunge pool
    const foot = top.clone().addScaledVector(out, 5.6).setY(this.world.waterLevel + 0.06);
    this.foot = foot;
    const foamMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {}]),
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        #include <fog_pars_vertex>
        void main() {
          vUv = uv;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tNoise;
        uniform float uTime;
        uniform vec3 uLight;
        varying vec2 vUv;
        #include <fog_pars_fragment>
        void main() {
          vec2 c = vUv - 0.5;
          float r = length(c) * 2.0;
          float ang = atan(c.y, c.x);
          float n = texture2D(tNoise, vec2(ang * 0.5, r * 0.8 - uTime * 0.35)).r;
          float n2 = texture2D(tNoise, vec2(ang * 1.3 + 0.5, r * 1.6 - uTime * 0.6)).g;
          float f = smoothstep(0.45, 0.8, n * 0.6 + n2 * 0.5) * (1.0 - smoothstep(0.3, 1.0, r));
          gl_FragColor = vec4(vec3(0.95) * uLight, f * 0.85);
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    Object.assign(foamMat.uniforms, { tNoise: this.fallUniforms.tNoise, uTime: this.fallUniforms.uTime, uLight: this.fallUniforms.uLight });
    const foam = new THREE.Mesh(new THREE.CircleGeometry(13, 48), foamMat);
    foam.rotation.x = -Math.PI / 2;
    foam.position.copy(foot);
    foam.renderOrder = 3;
    this.scene.add(foam);

    // rising mist
    const N = 90;
    const g = new THREE.BufferGeometry();
    const p = new Float32Array(N * 3);
    this.mist = [];
    for (let i = 0; i < N; i++) {
      this.mist.push({ life: Math.random() * 4, max: 3 + Math.random() * 2, ox: 0, oz: 0, vy: 0 });
    }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    const pm = new THREE.PointsMaterial({
      map: this.sprite, size: 7, sizeAttenuation: true, transparent: true, opacity: 0.22, depthWrite: false,
      color: 0xe8f0ee, fog: true,
    });
    this.mistPoints = new THREE.Points(g, pm);
    this.mistPoints.frustumCulled = false;
    this.mistPoints.renderOrder = 4;
    this.scene.add(this.mistPoints);
    this.out = out;
    this.side = side;
  }

  setLighting(sunDir, sunColor, ambient, skyColor, zenith) {
    const u = this.water.material.uniforms;
    if (skyColor && zenith) {
      // horizon is the fog colour; overhead uses the sky light, dimmed with the fog in storms
      u.uSkyRefl.value.copy(skyColor);
      const dim = Math.min(1.3, ((skyColor.r + skyColor.g + skyColor.b) / 3) / 0.45);
      u.uSkyTop.value.copy(zenith).multiplyScalar(dim);
    }
    u.sunDirection.value.copy(sunDir);
    u.sunColor.value.copy(sunColor);
    const l = Math.min(1.0, ambient * ambient * 1.4);
    this.fallUniforms.uLight.value.setRGB(l, l, l * 1.02);
    this.mistPoints.material.color.setRGB(0.9 * l, 0.94 * l, 0.93 * l);
    u.waterColor.value.setRGB(0.1 * l, 0.22 * l, 0.18 * l);
  }

  update(dt, camera) {
    this.time += dt;
    this.cullReflection(camera);
    this.water.material.uniforms.time.value += dt * 0.8;
    this.fallUniforms.uTime.value = this.time;
    this.streamNormals.offset.y -= dt * 0.35;
    // mist particles drift up and outward from the plunge pool
    const arr = this.mistPoints.geometry.attributes.position.array;
    this.mist.forEach((m, i) => {
      m.life += dt;
      if (m.life > m.max) {
        m.life = 0;
        m.ox = (Math.random() - 0.5) * 12;
        m.oz = Math.random() * 6;
        m.vy = 1 + Math.random() * 2;
      }
      const t = m.life;
      arr[i * 3] = this.foot.x + this.side.x * m.ox + this.out.x * (m.oz + t * 1.2);
      arr[i * 3 + 1] = this.foot.y + 0.5 + t * m.vy;
      arr[i * 3 + 2] = this.foot.z + this.side.z * m.ox + this.out.z * (m.oz + t * 1.2);
    });
    this.mistPoints.geometry.attributes.position.needsUpdate = true;
  }

  distanceToFall(p) {
    return p.distanceTo(this.foot);
  }
}
