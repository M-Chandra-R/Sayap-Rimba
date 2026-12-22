import * as THREE from 'three';

// Shared uniforms for every foliage material
export const foliageUniforms = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3) },
  uSunColor: { value: new THREE.Color(1, 0.95, 0.85) },
  uWind: { value: 1 },
};

/**
 * Wind sway + leaf flutter in the vertex shader, sun translucency in the fragment shader.
 * sway: metres of tip displacement per metre of height (quadratic), flutter: leaf-card wobble.
 */
export function patchFoliage(material, { sway = 0.0003, bend = 0.0, flutter = 0.0, translucency = 0.0, keepNormals = false } = {}) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer);
    Object.assign(shader.uniforms, foliageUniforms);
    shader.uniforms.uSway = { value: sway };
    shader.uniforms.uBend = { value: bend };
    shader.uniforms.uFlutter = { value: flutter };
    shader.uniforms.uTrans = { value: translucency };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime, uWind, uSway, uBend, uFlutter;
        varying vec3 vFWPos;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec3 ip = vec3(0.0);
          #ifdef USE_INSTANCING
            ip = instanceMatrix[3].xyz;
          #endif
          float ph = ip.x * 0.071 + ip.z * 0.053;
          float h = max(position.y, 0.0);
          float amt = (h * h * uSway + h * uBend) * uWind;
          float gust = 0.65 + 0.35 * sin(uTime * 0.37 + ph * 0.3);
          transformed.x += sin(uTime * 1.25 + ph + h * 0.08) * amt * gust;
          transformed.z += cos(uTime * 1.05 + ph * 1.3 + h * 0.06) * amt * 0.7 * gust;
          float fl = sin(uTime * 5.3 + dot(position, vec3(3.1, 2.3, 1.7)) + ph * 4.0);
          transformed += objectNormal * fl * uFlutter * uWind * min(h * 0.5, 1.0);
        }`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        {
          vec4 fw = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            fw = instanceMatrix * fw;
          #endif
          vFWPos = (modelMatrix * fw).xyz;
        }`);

    let frag = shader.fragmentShader.replace('#include <common>', `#include <common>
      uniform vec3 uSunDir, uSunColor;
      uniform float uTrans;
      varying vec3 vFWPos;`)
      // keep alpha-tested leaves from thinning out at lower mip levels
      .replace('#include <map_fragment>', `#include <map_fragment>
        #ifdef USE_MAP
        {
          vec2 tsz = vec2(textureSize(map, 0));
          vec2 ddx = dFdx(vMapUv * tsz);
          vec2 ddy = dFdy(vMapUv * tsz);
          float lod = max(0.0, 0.5 * log2(max(dot(ddx, ddx), dot(ddy, ddy))));
          diffuseColor.a *= 1.0 + lod * 0.32;
        }
        #endif`);
    if (keepNormals) {
      // custom canopy normals from Blender: don't flip them on back faces
      frag = frag.replace('#include <normal_fragment_begin>',
        THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
    }
    if (translucency > 0) {
      frag = frag.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        {
          vec3 vdir = normalize(vFWPos - cameraPosition);
          float bl = pow(max(dot(vdir, uSunDir), 0.0), 3.0);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunColor * vec3(0.85, 1.15, 0.45) * (bl * uTrans + 0.06 * uTrans);
        }`);
    }
    shader.fragmentShader = frag;
  };
  material.customProgramCacheKey = () => `foliage-${sway}-${bend}-${flutter}-${translucency}-${keepNormals}`;
  material.needsUpdate = true;
  return material;
}
