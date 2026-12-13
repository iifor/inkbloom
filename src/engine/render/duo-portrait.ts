import { BufferAttribute, MeshStandardMaterial, type Mesh } from 'three';

interface Swatch {
  kind: string;
  h: number;
}

// The 10.2% gutters are extruded on both sides by paintAtlas(). Match the
// gallery projection before skinning so facial expressions can slide a lid
// over the iris without squeezing the catchlights into horizontal streaks.
export function portraitScale(mesh: Mesh): number {
  const { atlas, eyeHeight } = mesh.userData;
  if (!Array.isArray(atlas) || !(eyeHeight > 0)) return 0;
  const iris = atlas.find((t: Swatch) => t.kind === 'lagoon' || t.kind === 'citrine');
  return iris ? (iris.h * 0.796 * 0.982) / eyeHeight : 0;
}

export const irisProjection = /* glsl */ `
uniform float uIrisScale;
float irisOffset(vec3 rest, vec3 posed, float finish) {
  return finish > 0.94 ? clamp((rest.y-posed.y)*uIrisScale,-0.033,0.033) : 0.0;
}
`;

// Return a display-space accent. Use the same lobe widths in the orthographic
// studio and perspective world, fading fine ribbons below a pixel.
export const portraitLight = /* glsl */ `
vec3 portraitAccent(vec3 rgb, vec3 n, vec3 lightDir, float kind, float lit, float wet, vec2 finish) {
  float tilt = n.y + 0.17*n.x - 0.18*lightDir.y;
  float aa = min(0.24, fwidth(tilt)*0.65);
  float rim = 1.0 - smoothstep(0.02,0.52,abs(n.z));
  float edge = rim * smoothstep(-0.62,0.78,n.y+0.57*n.x);
  float glint = 1.0-smoothstep(0.038,0.162+aa,abs(tilt-0.221));
  float thread = 1.0-smoothstep(0.03,0.29+aa,abs(tilt+0.05));
  float gloss = 1.0-smoothstep(0.29,0.87,finish.x);
  float key = 0.24+lit*0.76;
  float roll = (1.0-0.69*wet) * key * (1.0-2.25*aa);
  if (abs(kind-0.34)<0.012) {
    vec3 dye = mix(vec3(0.56,0.69,1.0),vec3(1.0,0.58,0.48),smoothstep(-0.05,0.15,rgb.r-rgb.b));
    return dye*((0.055+0.117*gloss)*glint*roll+0.068*edge);
  }
  if (kind<0.145) {
    vec3 threadColor = mix(rgb,vec3(1.0,0.84,0.62),0.34+finish.y*0.42);
    return threadColor*((0.036+gloss*0.119)*thread*roll+0.052*edge);
  }
  if (abs(kind-0.57)<0.015) {
    float halfDot = max(dot(n,normalize(lightDir+vec3(0.,0.,1.01))),0.);
    return vec3(1.0,0.88,0.62)*key*(0.20*pow(halfDot,42.0)+0.088*rim);
  }
  return vec3(0.);
}
`;

// The imported atlas stays shared. Only the studio's material and tint
// attribute belong to this copy of the rig.
export function studioPortrait(mesh: Mesh): MeshStandardMaterial | undefined {
  const scale = portraitScale(mesh);
  const source = mesh.material;
  if (
    !scale ||
    !(source instanceof MeshStandardMaterial) ||
    !source.map ||
    !mesh.geometry.hasAttribute('_inkweather')
  )
    return;
  const geometry = mesh.geometry;
  if (!geometry.hasAttribute('aCharacterTint')) {
    const count = geometry.getAttribute('position').count;
    geometry.setAttribute('aCharacterTint', new BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  }
  const mat = source.clone();
  mat.customProgramCacheKey = () => 'inkbloom-portrait-v9';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uIrisScale = { value: scale };
    const inputs = 'varying vec3 vDye; varying float vKind;\n';
    shader.vertexShader =
      inputs +
      'attribute vec4 _inkweather; attribute vec3 aCharacterTint;\n' +
      irisProjection +
      shader.vertexShader.replace(
        '#include <morphtarget_vertex>',
        `
        #include <morphtarget_vertex>
        vDye = aCharacterTint;
        vKind = _inkweather.w;
        float offsetY = irisOffset(position,transformed,vKind);
        vMapUv.y += offsetY;
        #ifdef USE_EMISSIVEMAP
          vEmissiveMapUv.y += offsetY;
        #endif
      `,
      );
    shader.fragmentShader =
      inputs +
      portraitLight +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `
        vec3 dyed = clamp(sRGBTransferOETF(diffuseColor).rgb*vDye,0.0,1.0);
        diffuseColor.rgb = sRGBTransferEOTF(vec4(dyed,1.)).rgb;
        #include <color_fragment>
      `,
        )
        .replace(
          '#include <opaque_fragment>',
          `
        #if NUM_DIR_LIGHTS > 0
          vec3 keyDir = directionalLights[0].direction;
          float facing = dot(normal,keyDir);
          float skin = 1.-smoothstep(.008,.017,abs(vKind-.66));
          float wash = mix(smoothstep(-.08,.22,facing),smoothstep(-.42,.62,facing),skin);
          vec3 bounce = mix(vec3(.70,.74,.91),vec3(.99,.842,.861),skin);
          if (vKind < .67) {
            outgoingLight = mix(outgoingLight,diffuseColor.rgb,skin*.31);
            outgoingLight *= mix(bounce,vec3(1.014,1.014,1.032),wash);
          }
          vec3 accent = portraitAccent(dyed,normal,keyDir,vKind,wash,0.,vec2(roughnessFactor,metalnessFactor));
          vec3 display = sRGBTransferOETF(vec4(max(outgoingLight,vec3(0.)),1.)).rgb;
          outgoingLight = sRGBTransferEOTF(vec4(display+accent,1.)).rgb;
        #endif
        #include <opaque_fragment>
      `,
        );
  };
  mesh.material = mat;
  return mat;
}
