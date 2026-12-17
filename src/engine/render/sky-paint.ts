// The painted sky the paint pass (paint-shader.ts) draws behind everything and mirrors in
// water and puddles: a deep turquoise overhead fading to a pale horizon, towering cumulus
// standing round the horizon (painted clouds from an atlas, see painted-textures.ts) that sail
// with the wind, a grey deck that closes over them in bad weather, stars at night, and far
// mountain ranges along the horizon. A GLSL chunk: it reads the paint pass's sun and sky
// uniforms, its cloud atlas (uClouds) and the shared noise lattice.

// The sky and its reflections share the same light. Evaluate the uniform-only
// expressions at the four corners of the paint quad, with no interpolation.
export const skyLightingVertex = /* glsl */ `
uniform vec3 uSun, uSunColor, uShade, uZenith, uHorizon;
uniform float uNight, uOvercast, uCloud;
uniform vec2 uDrift;
flat out vec4 vCloudLight;
flat out vec4 vCloudShade;
flat out vec4 vSkyPhase;
flat out vec4 vValleyLight;
flat out vec4 vSunPhase;
void skyLighting() {
  float openSky = (1.0 - uNight) * (1.0 - uOvercast);
  float amber = openSky * (1.0 - smoothstep(0.05, 0.54, uSun.y));
  vec3 cloudLit = mix(mix(vec3(0.97, 0.96, 0.93), clamp(uSunColor, 0.0, 1.0), 0.44), vec3(0.2, 0.24, 0.36), uNight);
  vec3 cloudShade = mix(uShade, uZenith, 0.25) * vec3(1.22, 1.15, 1.06);
  vec3 rainGrey = vec3(0.54, 0.63, 0.73) * mix(1.0, 0.3, uNight);
  cloudLit = mix(cloudLit, rainGrey, uOvercast * 0.75 + uCloud * 0.15);
  cloudShade = mix(cloudShade, rainGrey * 0.72, uOvercast * 0.8);
  // By day a cloud is bare paper with a thin lavender wash under it.
  // (the closed grey deck of bad weather keeps its own even tone)
  float deck = smoothstep(0.62, 0.95, uCloud);
  cloudShade = mix(cloudShade, mix(vec3(0.66, 0.67, 0.78), vec3(0.58, 0.69, 0.84), deck), mix(0.66, 0.47, deck) * openSky);
  cloudLit = mix(cloudLit, vec3(1.0, 0.975, 0.91), 0.5 * openSky * (1.0 - amber));
  cloudShade += vec3(0.075, -0.065, -0.025) * amber;
  cloudLit += vec3(0.018, 0.009, 0.003) * openSky;
  vCloudLight = vec4(cloudLit, openSky);
  vCloudShade = vec4(cloudShade, amber);
  float sunTurn = atan(uSun.z, uSun.x) / 6.2832;
  float sail = dot(uDrift, vec2(0.35, 0.94)) * 0.00016;
  float storm = smoothstep(0.36, 0.85, uCloud);
  float starClear = (1.0 - smoothstep(0.28, 0.62, uCloud)) * (1.0 - smoothstep(0.05, 0.30, uOvercast));
  vSkyPhase = vec4(sunTurn, sail, storm, starClear);
  // Horizontal sun direction, diffuse light and haze are shared by all materials.
  float byDay = 1.0 - 0.6 * uNight;
  float daylight = (1.0 - uNight) * (1.0 - uOvercast * 0.78);
  vSunPhase = vec4(normalize(uSun.xz + 1e-5), byDay, daylight);
  vValleyLight = vec4(mix(uZenith, uHorizon, 0.46) * vec3(0.84, 0.94, 1.05), smoothstep(0.18, 0.85, uCloud));
}`;

export const skyGLSL = /* glsl */ `
flat in vec4 vCloudLight;
flat in vec4 vCloudShade;
flat in vec4 vSkyPhase;
flat in vec4 vValleyLight;
flat in vec4 vSunPhase;
/** Brightest the sky is painted by day. Past this the glow pass burns cream out to white. */
vec3 onPaper(vec3 c, float day) {
  float peak = max(c.r, max(c.g, c.b));
  float over = max(0.0, peak - 0.74);
  return c * mix(1.0, (min(peak, 0.74) + over / (1.0 + 2.6 * over)) / max(peak, 1e-3), day);
}
/** Sky colour near the horizon, which is also the colour of distant haze. */
vec3 horizonOf(vec3 rd) {
  // warmer towards the sun
  float toward = pow(max(0.0, dot(normalize(rd.xz + 1e-5), vSunPhase.xy)), 3.0);
  // and cream rather than white by day, like the unpainted foot of the loading picture
  vec3 paper = uHorizon * mix(vec3(1.0), vec3(1.02, 0.965, 0.87), vCloudLight.w * (1.0 - vCloudShade.w));
  return onPaper(paper + (uSunColor - vec3(0.9)) * 0.12 * toward * (1.0 - uNight), vCloudLight.w);
}

/**
 * One ring of painted cumulus standing round the horizon. The ring is cut into \`count\` cells
 * and a cell holds one cloud from the atlas (two columns by three rows) or none: \`amount\` is
 * the share of cells that hold one. \`turn\` is the way the ray looks, in turns round the
 * horizon, and \`el\` how high, in radians; a cloud's foot stands about \`base\` radians up.
 * Light follows the sun without changing the cloud's shape. Returns its light in x
 * (grey underneath .. white on top) and its opacity in y.
 */
vec2 cumulusRing(float turn, float el, float count, float base, float seed, float amount, float sunTurn) {
  float x = turn * count;
  float cell = floor(x);
  float id = mod(cell, count);
  float chance = hash21(vec2(seed + 3.1, id * 2.11 + 0.5));
  float presence = smoothstep(chance, chance + 0.09, amount);
  if (presence <= 0.0) return vec2(0.0);
  vec2 h = hash22(vec2(id * 1.37 + 0.5, seed));
  // narrower than its cell and set anywhere inside it, so it never crosses into the next
  float w = 0.7 + 0.3 * h.x;
  float off = (h.y - 0.5) * (1.0 - w);
  float u = (fract(x) - 0.5 - off) / w + 0.5;
  float v = (el - base * (0.75 + 0.5 * h.y)) / (w * 6.2832 / count * 0.667);
  if (u <= 0.0 || u >= 1.0 || v <= 0.0 || v >= 1.0) return vec2(0.0);
  float pick = floor(hash21(vec2(id + 11.0, seed * 1.7)) * 5.999);
  vec2 paint = texture2D(uClouds, vec2((mod(pick, 2.0) + u) * 0.5, (floor(pick * 0.5) + 1.0 - v) / 3.0)).rg;
  // Change the lighting without flipping the silhouette.
  float sunSide = sin((sunTurn - (cell + 0.5 + off) / count) * 6.2832);
  paint.x = clamp(paint.x + sunSide * (u - 0.5) * 0.24, 0.0, 1.0);
  // Fade out before sampling stops at the atlas tile's edge.
  float edge = min(min(u, 1.0 - u), min(v, 1.0 - v));
  return vec2(paint.x, paint.y * presence * smoothstep(0.0, 0.035, edge));
}

/** Painted sky along a world-space ray: a deep turquoise overhead fading to a pale horizon,
 * with big cumulus clouds, white on the sunny side and blue-violet underneath. */
vec3 skyPaint(vec3 rd, vec3 haze) {
  float e = rd.y;
  // High cirrus is a broken, wind-swept wash behind the painted cumulus.
  // Only build an opaque low ceiling in unsettled weather. The same ray is
  // used for the sky and its reflection, including the changing cloud edges.
  if (e <= -0.01) return haze;
  float above = smoothstep(-0.01, 0.1, e);
  float storm = vSkyPhase.z;
  float openSky = vCloudLight.w;
  float towardSun = max(0.0, dot(rd, uSun));
  float halo = pow(towardSun, 8.0);
  vec2 cuv = rd.xz / (e + 0.32) - uDrift * 0.0015;
  float broad = vnoise(cuv * 2.3);
  float body = 0.0;
  float lit = 0.0;
  if (storm > 0.0) {
    vec2 billow = cuv * 2.0 + vec2(broad, vnoise(cuv * 2.3 + 3.1)) * 0.72;
    float n = fbm3(billow);
    float thr = mix(0.61, 0.17, storm);
    body = smoothstep(thr - 0.05, thr + 0.11, n) * above * storm;
    lit = smoothstep(0.0, 1.0, (n - fbm2(billow + uSun.xz * 0.12)) * 4.0 + 0.49);
  }
  vec3 cloudLit = vCloudLight.rgb;
  vec3 cloudShade = vCloudShade.rgb;
  float amber = vCloudShade.w;
  vec3 cloud = mix(cloudShade, cloudLit, lit);
  // An opaque rain-cloud deck completely covers the stars and painted cloud rings below.
  // Their contribution to the final mix is exactly zero, including in water reflections.
  if (body >= 1.0) return cloud;
  vec3 c = mix(haze, mix(uHorizon, uZenith, 0.49), smoothstep(-0.02, 0.2, e));
  c = mix(c, uZenith, smoothstep(0.2, 0.85, e));
  c *= mix(vec3(1.0), vec3(0.78, 0.95, 1.04), openSky * smoothstep(0.04, 0.42, e));
  c += openSky * (1.0 - smoothstep(0.0, 0.18, e)) * vec3(0.034, 0.012, 0.0);
  float grain = 0.5;
  if (openSky > 0.0) {
    // The loading picture's sky: cream at its foot, celadon above it and a quiet blue overhead,
    // laid on wet. The pigment gathers in some places, leaves the paper bare in others, and
    // dries to a faint line where one wash ran into the next.
    float noon = openSky * (1.0 - amber);
    vec3 wash = mix(vec3(0.97, 0.92, 0.81), vec3(0.69, 0.84, 0.83), smoothstep(0.0, 0.26, e));
    wash = mix(wash, vec3(0.40, 0.65, 0.75), smoothstep(0.16, 0.86, e));
    c = mix(c, wash, 0.74 * noon);
    // With the sun low the same washes turn coral and rose under a dusty violet.
    vec3 ember = mix(vec3(0.97, 0.72, 0.55), vec3(0.89, 0.75, 0.74), smoothstep(0.02, 0.28, e));
    ember = mix(ember, vec3(0.48, 0.57, 0.73), smoothstep(0.20, 0.80, e));
    float sunward = 0.5 + 0.5 * dot(normalize(rd.xz + 1e-5), vSunPhase.xy);
    c = mix(c, ember * mix(vec3(0.94, 0.97, 1.02), vec3(1.0), sunward), amber * (0.44 + 0.34 * sunward));
    grain = vnoise(cuv * 5.3 + 2.0);
    float wet = fbm2(cuv * 0.87 + vec2(7.1, 2.6)) + 0.10 * (grain - 0.5);
    float lift = smoothstep(0.04, 0.34, e) * openSky;
    c = mix(c, vec3(0.95, 0.94, 0.88) * mix(vec3(1.0), uHorizon, amber), 0.34 * (1.0 - smoothstep(0.26, 0.60, wet)) * lift);
    float dried = smoothstep(0.0, 0.035, wet - 0.50) * (1.0 - smoothstep(0.035, 0.16, wet - 0.50));
    c *= 1.0 - vec3(0.055, 0.030, 0.016) * dried * lift;
  }
  // The sun is paper left bare: a warm clearing in the wash, not light added on top.
  c = mix(c, vec3(1.0, 0.93, 0.79) * mix(vec3(1.0), uSunColor, 0.4 * amber), (0.30 * halo + 0.52 * pow(towardSun, 55.0)) * openSky);
  if (openSky > 0.0 && storm < 1.0 && e > 0.08) {
    vec2 strands = vec2(2.6 * cuv.x + 1.9 * cuv.y, 11.0 * e + 2.6 * cuv.y + broad * 2.1);
    float fibre = fbm2(strands + 4.7);
    float veil = smoothstep(0.48, 0.85, fibre * 0.64 + broad * 0.36);
    c = mix(c, cloudLit, veil * openSky * (1.0 - storm) * smoothstep(0.08, 0.36, e) * 0.34);
  }
  // stars, only on clear nights (hidden by thick cloud cover, rain and thunderstorms)
  if (uNight > 0.0 && vSkyPhase.w > 0.0 && e > 0.02) {
    vec2 sp = rd.xz / (max(e, 0.0) + 0.3) * 160.0;
    float star = step(0.9975, hash21(floor(sp))) * smoothstep(0.02, 0.25, e) * uNight * vSkyPhase.w;
    c += vec3(star * 0.8);
  }
  // The painted cumulus: three rings round the horizon, the far ones small, low and pale with
  // haze, the near ones towering. More of them as the weather clouds over, until the grey deck
  // covers them. They sail round with the wind, the near ones fastest.
  // Every ring starts above the lowest possible cloud foot (0.035 * 0.75 radians).
  if (e <= 0.026 || e >= 0.92) return mix(onPaper(c, openSky), cloud, body);
  float turn = atan(rd.z, rd.x) / 6.2832;
  float sunTurn = vSkyPhase.x;
  float el = asin(clamp(e, -1.0, 1.0));
  // Normalise the wind projection to turns. The painted rings sit closer than the
  // high cloud layer, so a few seconds of wind should visibly carry their silhouettes.
  float sail = vSkyPhase.y;
  for (int ring = 0; ring < 3; ring++) {
    float far = 1.0 - float(ring) * 0.5;
    float count = ring == 0 ? 19.0 : ring == 1 ? 11.0 : 6.0;
    float base = ring == 0 ? 0.035 : ring == 1 ? 0.085 : 0.17;
    if (el <= base * 0.75 || el > base * 1.25 + 4.192 / count) continue;
    float amount = (ring == 0 ? 0.65 : ring == 1 ? 0.49 : 0.34) + uCloud * 0.79;
    float moved = fract(sail * (1.0 + float(ring)));
    vec2 k = cumulusRing(turn + moved, el, count, base, 17.0 + 9.0 * float(ring), amount, sunTurn + moved);
    if (k.y <= 0.0) continue;
    // A pearl midtone separates the cool foot from the sunny cap. Backlit
    // edges catch warm light just inside the atlas silhouette.
    float tone = k.x + (grain - 0.5) * 0.22 * openSky;
    float cap = 0.74 * smoothstep(0.44, 0.98, tone) + 0.26 * smoothstep(0.74, 0.93, tone);
    vec3 heap = mix(cloudShade, cloudLit, cap);
    heap += (1.0 - k.y) * (0.03 + 0.22 * halo) * openSky * uSunColor;
    heap += vec3(0.052, 0.024, -0.012) * amber * cap;
    heap = mix(heap, haze, 0.5 * far);
    // The foot is washed out with clean water: peach from the land below, then nothing.
    float foot = smoothstep(base * 0.8, base * 1.25 + 0.9 / count, el);
    heap = mix(heap, vec3(0.97, 0.86, 0.77) * mix(vec3(1.0), uHorizon, amber), 0.42 * (1.0 - foot) * openSky);
    float body = k.y * mix(1.0, mix(0.30, 0.95, foot), openSky);
    c = mix(c, heap, body * above);
  }
  return mix(onPaper(c, openSky), cloud, body);
}

/**
 * A rainbow round the point opposite the sun: the primary bow 40–42.5° out, violet inside and
 * red outside, the sky a little brighter within it, and a fainter secondary bow at 50–54° with
 * its colours the other way round. Washed in unevenly, like paint. Returns the bow's colour and,
 * in w, how much of it to lay over the sky.
 */
vec3 bowColour(float t) {
  vec3 c = clamp(abs(fract((1.0 - t) * 0.8 + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  return mix(c, vec3(0.85), 0.1);
}
vec4 rainbowOf(vec3 rd) {
  float a = degrees(acos(clamp(dot(rd, -uSun), -1.0, 1.0)));
  if (a < 30.0 || a > 56.0) return vec4(0.0);
  float t1 = (a - 39.8) / 2.8;
  float t2 = (54.2 - a) / 3.8;
  float band1 = smoothstep(0.0, 0.18, t1) * smoothstep(1.0, 0.82, t1);
  // Most rainbows are single primary bows; a faint double bow only appears on rare peak sun-after-rain moments.
  float doubleBow = smoothstep(0.88, 0.99, uRainbow) * step(0.86, hash21(floor(uDrift * 0.002 + vec2(3.7, 9.1))));
  float band2 = smoothstep(0.0, 0.18, t2) * smoothstep(1.0, 0.82, t2) * 0.24 * doubleBow;
  vec3 c = band1 > band2 ? bowColour(clamp(t1, 0.0, 1.0)) : bowColour(clamp(t2, 0.0, 1.0));
  // the sky is a little brighter inside the bow
  float inside = 0.12 * smoothstep(30.0, 38.0, a) * smoothstep(40.5, 39.0, a);
  // thicker in some stretches of the arc than others, and gone into the ground
  float wash = clamp(0.35 + 0.9 * fbm2(rd.xz * 2.2 + rd.y * 3.0 + 5.0), 0.0, 1.0);
  float body = max(band1, band2) * 0.55 * wash;
  return vec4(mix(vec3(1.0), c, body / max(body + inside, 1e-4)), (body + inside) * smoothstep(-0.03, 0.04, rd.y));
}
/** A rainbow laid over a colour: the bow's own hue, not a pale wash added on top. */
vec3 withRainbow(vec3 c, vec4 bow) {
  return mix(c, c * 0.55 + bow.rgb * 0.62, bow.a);
}

/**
 * Far mountain ranges painted along the horizon behind everything: two layers of ridges, the
 * far one pale and hazy, the near one bluer and darker. Sampled around a circle so there is no
 * seam. Returns the colour and, in w, how much of it covers the sky here.
 */
vec4 farRanges(vec3 rd, vec3 haze) {
  if (rd.y > 0.16) return vec4(0.0);
  vec2 dir = normalize(rd.xz + 1e-5);
  float e = rd.y;
  vec3 far = mix(haze, mix(uZenith, uShade, 0.4), 0.48);
  vec3 near = mix(haze, mix(uShade * vec3(0.7, 0.92, 0.91), uZenith, 0.35), 0.68);
  float fold = vnoise(dir * 38.0 + 4.2);
  float h1 = 0.036 + 0.112 * fbm2(dir * 3.0 + 11.0) + (fold - 0.5) * 0.018;
  float h2 = 0.016 + 0.084 * fbm2(dir * 5.5 + 29.0) + (vnoise(dir * 63.0) - 0.5) * 0.009;
  float m1 = 1.0 - smoothstep(h1 - 0.002, h1 + 0.002, e);
  float m2 = 1.0 - smoothstep(h2 - 0.002, h2 + 0.002, e);
  far = mix(far, uSunColor, smoothstep(0.65, 0.86, fold) * 0.18 * (1.0 - uNight));
  // lighter towards their feet, where the haze is thickest
  far = mix(haze, far, smoothstep(-0.02, h1, e) * 0.85 + 0.15);
  near = mix(haze, near, smoothstep(-0.02, h2, e) * 0.8 + 0.2);
  vec3 c = mix(far, near, m2);
  return vec4(c, max(m1, m2));
}`;
