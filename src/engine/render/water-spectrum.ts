// Each spectrum is a few directional gravity waves. Integral cycles per render-origin
// step keep phases continuous even on the far side of the planet. Compile dispersion,
// unit vectors and pixel cutoffs once, outside the fragment shader.
const PERIOD = 512;
const TAU = Math.PI * 2;

export function gravityWave(x: number, z: number, weight: number) {
  const n = Math.hypot(x, z);
  const k = TAU * n / PERIOD;
  return { kx: x * TAU / PERIOD, kz: z * TAU / PERIOD, omega: Math.sqrt(9.81 * k),
    dx: x / n, dz: z / n, wavelength: PERIOD / n, weight };
}

export const windWaves = [
  gravityWave(24, 51, 0.34), gravityWave(-34, 82, 0.29),
  gravityWave(117, 36, 0.21), gravityWave(47, 203, 0.16),
];
// Short waves on sheltered water, spread over a half circle. Each axis
// supports both travel directions, with the wind selecting the lee side.
export const pondWaves = [
  gravityWave(201, 13, 0.18), gravityWave(246, 151, 0.19),
  gravityWave(183, 313, 0.16), gravityWave(-36, 427, 0.19),
  gravityWave(-274, 432, 0.15), gravityWave(-581, 253, 0.13),
];
export const seaWaves = [
  // A spread of nearby frequencies produces moving groups instead of a
  // standing checkerboard from two strong perpendicular swells.
  gravityWave(3, 5, 0.105), gravityWave(-1, 8, 0.12), gravityWave(5, 8, 0.14),
  gravityWave(-5, 10, 0.10), gravityWave(1, 13, 0.10), gravityWave(-3, 16, 0.095),
  gravityWave(11, 15, 0.09), gravityWave(1, 24, 0.08), gravityWave(-13, 26, 0.07),
  gravityWave(20, 31, 0.06), gravityWave(3, 46, 0.04),
];

const f = (v: number) => v.toFixed(9);

function waveSum(name: string, waves: typeof windWaves) {
  const terms = waves.map(({ kx, kz, omega, dx, dz, wavelength, weight }) =>
    `waveTerm(dot(p, vec2(${f(kx)}, ${f(kz)})) - ${f(omega)} * t,
      vec2(${f(dx)}, ${f(dz)}), ${f(weight)}, pixel * ${f(1 / wavelength)})`);
  return `vec4 ${name}(vec2 p, float t, float pixel) {
  return ${terms.join('\n       + ')};
}`;
}

// The derivative of sin(a) + 0.18 sin²(a) gives a steep light-facing shoulder and
// a broad trough. xy = scaled slope, z = signed height, w = narrow crest coverage.
// Fade crests first, then the underlying waves, before they alias in the distance.
export const waveFieldGLSL = /* glsl */ `
vec4 waveTerm(float phase, vec2 axis, float weight, float pixel) {
  float h = sin(phase);
  float shoulder = cos(phase) * (1.0 + 0.36 * h);
  float tip = smoothstep(0.88, 0.995, h) * (1.0 - smoothstep(0.045, 0.16, pixel));
  return vec4(axis * shoulder, h + 0.18 * (h*h - 0.5), tip)
       * (weight * (1.0 - smoothstep(0.15, 0.40, pixel)));
}
${waveSum('windField', windWaves)}
${waveSum('oceanField', seaWaves)}

// Linear slope only. Vary amplitude rather than rotating the wave vectors,
// so a turning wind never shifts the phase across the whole lake.
vec2 pondTerm(float phase, float travel, vec2 axis, vec2 windDir, float weight, float pixel) {
  float alignment = dot(axis, windDir);
  float slope = cos(phase - sign(alignment) * travel) * alignment * alignment;
  return axis * (slope * weight * (1.0 - smoothstep(0.10, 0.32, pixel)));
}
vec2 pondField(vec2 p, float t, vec2 windDir, float pixel) {
  return ${pondWaves.map(({ kx, kz, omega, dx, dz, wavelength, weight }) =>
    `pondTerm(dot(p, vec2(${f(kx)}, ${f(kz)})), ${f(omega)} * t,
      vec2(${f(dx)}, ${f(dz)}), windDir, ${f(weight)}, pixel * ${f(1 / wavelength)})`).join('\n       + ')};
}

// The noise lattice repeats every 256 texels. At integral multiples of 1/32
// texel per metre the wrapped coordinate has no discontinuity on rebasing.
vec2 waterCoord(vec2 localPoint) {
  return localPoint + mod(uOrigin + 4096.0, 8192.0) - 4096.0;
}
`;
