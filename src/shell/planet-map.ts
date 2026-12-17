import { planetLabels, type PlanetGeography } from '@/world/planet/geography';
import { chartAt, type Direction, type SurfacePoint } from '@/world/planet/surface';
import { footprintLayer, NEARBY_RADIUS } from './planet-footprints';
import { nearbyTerrain } from './planet-nearby';
import { settlementLabelY, type LabelBox, type PlanetSettlement } from './planet-settlements';
import './planet-map.css';

const WIDTH = 1024,
  HEIGHT = WIDTH / 2;
const TAU = 2 * Math.PI;
const tints = [
  [151, 174, 113],
  [164, 163, 140],
  [107, 157, 126],
  [198, 156, 106],
] as const;
const atlases = new WeakMap<PlanetGeography, Uint8ClampedArray>();

export function planetMapPage(preview: boolean): string {
  const name = preview ? '星球预览' : '星球地图';
  const locate = preview ? '回到初始视角' : '定位到我';
  return `<section class="planet-map" aria-label="${name}">
    <div class="planet-stage"><div class="planet-sphere">
      <canvas tabindex="0" aria-label="${name}" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Enter"></canvas>
      <div class="planet-labels"></div>
    </div></div>
    <div class="planet-actions">
      <button type="button" class="planet-close" data-a="back" aria-label="关闭地图" title="关闭地图">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
      <button type="button" data-locate aria-label="${locate}" title="${locate}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/></svg>
      </button>
      <button type="button" data-resume hidden aria-label="恢复自转" title="恢复自转">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6v12m8-12v12" stroke-width="3.5"/></svg>
      </button>
    </div>
  </section>`;
}

/** The same broad coast shapes as the terrain, at kilometre-scale texel spacing. */
function atlas(planet: PlanetGeography): Uint8ClampedArray {
  const saved = atlases.get(planet);
  if (saved) return saved;
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 3);
  const sinLon = new Float64Array(WIDTH),
    cosLon = new Float64Array(WIDTH);
  const grid = (angle: number) => Math.max(0, 1 - Math.abs(Math.sin(angle * 6)) * 24);
  const meridians = new Float32Array(WIDTH);
  for (let x = 0; x < WIDTH; x++) {
    const lon = TAU * ((x + 0.5) / WIDTH - 0.5);
    sinLon[x] = Math.sin(lon);
    cosLon[x] = Math.cos(lon);
    meridians[x] = grid(lon);
  }
  for (let y = 0; y < HEIGHT; y++) {
    const lat = Math.PI * (0.5 - (y + 0.5) / HEIGHT);
    const north = Math.sin(lat),
      ring = Math.cos(lat),
      parallel = grid(lat);
    for (let x = 0; x < WIDTH; x++) {
      const p = planet.project({ x: ring * sinLon[x]!, y: north, z: ring * cosLon[x]! });
      const shore = planet.coast(p.x, p.z),
        i = (y * WIDTH + x) * 3;
      const ink = 1 - 0.12 * Math.max(parallel, meridians[x]! * ring);
      if (shore > 0) {
        const tint = tints[chartAt(p.x, p.z)]!;
        const sand = Math.exp(-shore / 5500),
          inland = Math.min(1, shore / 150000);
        pixels[i] = (tint[0] + sand * 59 - inland * 12) * ink;
        pixels[i + 1] = (tint[1] + sand * 36 - inland * 8) * ink;
        pixels[i + 2] = (tint[2] + sand * 41 - inland * 12) * ink;
      } else {
        const shelf = Math.exp(shore / 14000);
        pixels[i] = (57 + shelf * 92 + 9 * ring) * ink;
        pixels[i + 1] = (114 + shelf * 67 + 12 * ring) * ink;
        pixels[i + 2] = (132 + shelf * 36 + 10 * ring) * ink;
      }
    }
  }
  atlases.set(planet, pixels);
  return pixels;
}

/** Latitude and screen size determine the entire lookup. During ordinary spin only
 * a longitude offset changes. Sub-texel interpolation keeps the slow rotation smooth. */
function globeRaster(ctx: CanvasRenderingContext2D, texture: Uint8ClampedArray) {
  let size = 0,
    tilt = NaN;
  let projection = new Uint32Array(0),
    first = new Uint16Array(0);
  let picture: ImageData;
  return (diameter: number, lat: number, lon: number) => {
    if (size !== diameter || ctx.canvas.width !== diameter) {
      size = diameter;
      ctx.canvas.width = ctx.canvas.height = size;
      picture = ctx.createImageData(size, size);
      projection = new Uint32Array(size * size);
      first = new Uint16Array(size);
      tilt = NaN;
    }
    if (lat !== tilt) {
      tilt = lat;
      const radius = size / 2,
        ca = Math.cos(lat),
        sa = Math.sin(lat);
      for (let y = 0; y < size; y++) {
        const screenY = (radius - y - 0.5) / radius;
        const start = Math.ceil(radius - radius * Math.sqrt(Math.max(0, 1 - screenY * screenY)) - 0.5);
        const north = screenY;
        const span = 1 - north * north;
        first[y] = start;
        for (let x = start; x < size - start; x++) {
          const east = (x + 0.5 - radius) / radius;
          const front = Math.sqrt(Math.max(0, span - east * east));
          const height = Math.max(-1, Math.min(1, sa * front + ca * north));
          const row = Math.min(HEIGHT - 1, Math.floor((0.5 - Math.asin(height) / Math.PI) * HEIGHT));
          const longitude = Math.atan2(east, ca * front - sa * north);
          const column = Math.floor(((longitude / TAU + 0.5) * WIDTH - 0.5) * 256);
          const i = y * size + x;
          projection[i] = row * WIDTH * 256 + (column & (WIDTH * 256 - 1));
          picture.data[i * 4 + 3] = 255;
        }
      }
    }
    const dest = picture.data;
    const offset = Math.round((lon / TAU) * WIDTH * 256);
    for (let y = 0; y < size; y++) {
      const start = y * size + first[y]!,
        end = (y + 1) * size - first[y]!;
      for (let i = start; i < end; i++) {
        const sample = projection[i]!,
          row = (sample >>> 8) & ~(WIDTH - 1);
        const u = (sample + offset) & (WIDTH * 256 - 1),
          column = u >>> 8;
        const a = (row + column) * 3,
          b = (row + ((column + 1) & (WIDTH - 1))) * 3;
        const weight = (u & 255) / 256;
        for (let k = 0; k < 3; k++) {
          const channel = texture[a + k]!;
          dest[i * 4 + k] = channel + (texture[b + k]! - channel) * weight;
        }
      }
    }
    ctx.putImageData(picture, 0, 0);
  };
}

export function mountPlanetMap(
  root: HTMLElement,
  planet: PlanetGeography,
  position: SurfacePoint | null,
  visited: ReadonlySet<number>,
  elevation: (x: number, z: number) => number,
  debugTravel?: (point: SurfacePoint) => boolean,
  waypoints: readonly { x: number; z: number; name: string; unlocked: boolean }[] = [],
  settlements: readonly PlanetSettlement[] = [],
): () => void {
  const canvas = root.querySelector('canvas')!;
  const globeName = canvas.getAttribute('aria-label')!;
  const resume = root.querySelector<HTMLButtonElement>('[data-resume]')!;
  const labels = root.querySelector<HTMLElement>('.planet-labels')!;
  const trails = position ? footprintLayer(visited) : null;
  const here = position && planet.direction(position.x, position.z);
  const homeLon = here ? Math.atan2(here.x, here.z) : 0,
    homeLat = here ? Math.asin(here.y) : 0;
  const lifetime = new AbortController(),
    events = { signal: lifetime.signal };
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let rotation: 'spinning' | 'paused' | 'reduced' = motion.matches ? 'reduced' : 'spinning';
  let lon = homeLon,
    lat = homeLat,
    nearby = false,
    frame = 0;
  let previous: number | null = null,
    dirty = true,
    diameter = 0;
  let drag: { id: number; x: number; y: number; startX: number; startY: number; moved: boolean } | undefined;

  const makeMark = (kind: string, name: string) => {
    const el = document.createElement('span');
    el.className = 'planet-mark ' + kind;
    el.textContent = name;
    labels.append(el);
    return el;
  };
  const hint = debugTravel ? document.createElement('p') : undefined;
  if (hint) {
    hint.className = 'planet-test-hint';
    hint.setAttribute('role', 'status');
    hint.textContent = '开发测试 · Shift + 点击传送';
    root.append(hint);
  }
  const mark = ({ direction, kind, name }: { direction: Direction; kind: string; name: string }) => ({
    n: direction,
    el: makeMark(kind, name),
    halfWidth: 0,
    halfHeight: 0,
  });
  const marks = [...planetLabels(planet), ...waypoints.map(point => ({
    direction: planet.direction(point.x, point.z),
    kind: point.unlocked ? 'waypoint' : 'waypoint locked',
    name: point.name,
  }))].map(mark);
  const towns = settlements.map(town => mark({ ...town, kind: 'settlement ' + town.kind }));
  const pin = here && makeMark('pin', '');
  if (pin) {
    pin.setAttribute('role', 'img');
    pin.setAttribute('aria-label', '我的位置');
  }
  const ctx = canvas.getContext('2d');
  const renderSurface = ctx && globeRaster(ctx, atlas(planet));
  const renderNearby = ctx && position && nearbyTerrain(ctx, planet, elevation, NEARBY_RADIUS);
  function draw() {
    const zoom = nearby ? planet.radius / NEARBY_RADIUS : 1;
    if (nearby) renderNearby?.(diameter, lat, lon);
    else renderSurface?.(diameter, lat, lon);
    const cl = Math.cos(lon),
      sl = Math.sin(lon),
      ca = Math.cos(lat),
      sa = Math.sin(lat);
    const screen = (n: Direction) => {
      const meridian = n.x * sl + n.z * cl;
      return {
        x: 50 + 50 * zoom * (n.x * cl - n.z * sl),
        y: 50 - 50 * zoom * (n.y * ca - meridian * sa),
        depth: meridian * ca + n.y * sa,
      };
    };
    if (ctx && trails) trails.draw(ctx, screen, nearby);
    const player = here && screen(here);
    const occupied: LabelBox[] = [];
    const pinBox = nearby && player && player.depth > 0
      ? { x: player.x, y: player.y, halfWidth: pinRadius, halfHeight: pinRadius }
      : undefined;
    for (const { n, el, halfWidth, halfHeight } of marks) {
      const p = screen(n);
      const nearPin =
        player &&
        player.depth > 0 &&
        Math.abs(p.x - player.x) < halfWidth + 1.5 &&
        Math.abs(p.y - player.y) < halfHeight + 1.5;
      // On the globe a travel point near the middle of its land would sit on the land's own name.
      const waypoint = el.classList.contains('waypoint');
      const name = !nearby && waypoint && occupied.find(box =>
        Math.abs(box.x - p.x) < box.halfWidth + halfWidth && Math.abs(box.y - p.y) < box.halfHeight + halfHeight);
      const y = nearPin ? player.y - halfHeight - 1.8
        : name ? name.y + (p.y < name.y ? -1 : 1) * (name.halfHeight + halfHeight) : p.y;
      const edge = Math.hypot(Math.abs(p.x - 50) + halfWidth, Math.abs(y - 50) + halfHeight);
      const opacity = Math.max(0, Math.min(1, (49.8 - edge) / 2, (p.depth - 0.12) * 8));
      el.style.visibility = opacity > 0 ? 'visible' : 'hidden';
      if (opacity === 0) continue;
      el.style.opacity = opacity.toFixed(2);
      el.style.left = p.x + '%';
      el.style.top = y + '%';
      if (nearby === waypoint) occupied.push({ x: p.x, y, halfWidth, halfHeight });
    }
    if (nearby) {
      for (const { n, el, halfWidth, halfHeight } of towns) {
        const p = screen(n);
        const box = { x: p.x, y: p.y, halfWidth, halfHeight };
        const y = p.depth > 0 ? settlementLabelY(box, occupied, pinBox) : undefined;
        el.style.visibility = y === undefined ? 'hidden' : 'visible';
        if (y === undefined) continue;
        el.style.left = p.x + '%';
        el.style.top = y + '%';
        occupied.push({ ...box, y });
      }
    }
    if (pin && player) {
      pin.hidden = player.depth <= 0 || Math.hypot(player.x - 50, player.y - 50) > 50;
      pin.style.left = player.x + '%';
      pin.style.top = player.y + '%';
    }
  }

  function schedule() {
    if (!frame && !document.hidden && !lifetime.signal.aborted) frame = requestAnimationFrame(tick);
  }
  function tick(now: number) {
    frame = 0;
    const rotating = rotation === 'spinning' && !nearby && !drag;
    if (rotating && previous !== null && now - previous < 1000 / 30 && !dirty) {
      schedule();
      return;
    }
    if (rotating && previous !== null) lon = (lon + (Math.min(now - previous, 150) * TAU) / 90000) % TAU;
    previous = rotating ? now : null;
    if (dirty || rotating) draw();
    dirty = false;
    if (rotating) schedule();
  }
  function refresh() {
    dirty = true;
    schedule();
  }
  let pinRadius = 0;
  function measure() {
    const width = Math.max(1, canvas.getBoundingClientRect().width);
    diameter = Math.max(2, Math.min(800, Math.round(width * Math.min(1.5, devicePixelRatio))));
    pinRadius = pin ? ((pin.offsetWidth || 16) * 50) / width : 0;
    for (const mark of [...marks, ...towns]) {
      mark.halfWidth = (mark.el.offsetWidth * 50) / width;
      mark.halfHeight = (mark.el.offsetHeight * 50) / width;
    }
    refresh();
  }
  function setRotation(value: typeof rotation) {
    rotation = value;
    resume.hidden = value !== 'paused';
    previous = null;
    refresh();
  }
  function setNearby(value: boolean) {
    nearby = value;
    root.classList.toggle('nearby', nearby);
    if (!nearby) for (const town of towns) town.el.style.visibility = 'hidden';
    canvas.setAttribute('aria-label', nearby ? '附近足迹与村庄归属' : globeName);
  }
  function showFootprints(center: Direction) {
    setNearby(true);
    lon = Math.atan2(center.x, center.z);
    lat = Math.asin(center.y);
    setRotation('paused');
  }

  function pan(east: number, north: number) {
    setRotation('paused');
    if (!nearby) {
      lon += east;
      lat = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, lat + north));
      return;
    }
    // Translate in the local east/north frame, including when panning across a pole.
    const scale = NEARBY_RADIUS / planet.radius;
    const radial = Math.cos(lat) - north * scale * Math.sin(lat);
    lon += Math.atan2(east * scale, radial);
    lat = Math.atan2(Math.sin(lat) + north * scale * Math.cos(lat), Math.hypot(radial, east * scale));
  }

  resume.addEventListener(
    'click',
    () => {
      setNearby(false);
      setRotation('spinning');
      canvas.focus({ preventScroll: true });
    },
    events,
  );
  motion.addEventListener(
    'change',
    () => {
      if (rotation !== 'paused') setRotation(motion.matches ? 'reduced' : 'spinning');
    },
    events,
  );
  root.querySelector('[data-locate]')!.addEventListener(
    'click',
    () => {
      setNearby(false);
      lon = homeLon;
      lat = homeLat;
      previous = null;
      refresh();
      canvas.focus({ preventScroll: true });
    },
    events,
  );
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (drag || e.button !== 0) return;
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      drag = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };
      previous = null;
    },
    events,
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
      drag.moved = true;
      const scale = (nearby ? 2 : 3) / canvas.clientWidth;
      pan((drag.x - e.clientX) * scale, (e.clientY - drag.y) * scale);
      drag.x = e.clientX;
      drag.y = e.clientY;
    },
    events,
  );
  canvas.addEventListener(
    'pointerup',
    (e) => {
      if (drag?.id !== e.pointerId || drag.moved) return;
      const rect = canvas.getBoundingClientRect();
      if (e.shiftKey && debugTravel) {
        const scale = nearby ? NEARBY_RADIUS / planet.radius : 1;
        const u = 2 * (e.clientX - rect.left) / rect.width - 1;
        const v = 1 - 2 * (e.clientY - rect.top) / rect.height;
        if (u * u + v * v > 1) return;
        const east = u * scale;
        const north = v * scale;
        const front = Math.sqrt(Math.max(0, 1 - east * east - north * north));
        const meridian = Math.cos(lat) * front - Math.sin(lat) * north;
        const point = planet.project({
          x: Math.sin(lon) * meridian + Math.cos(lon) * east,
          y: Math.sin(lat) * front + Math.cos(lat) * north,
          z: Math.cos(lon) * meridian - Math.sin(lon) * east,
        });
        if (!debugTravel(point) && hint) hint.textContent = '当前无法传送，请稍后重试';
        return;
      }
      if (!trails || nearby) return;
      const point = trails.at(
        (100 * (e.clientX - rect.left)) / rect.width,
        (100 * (e.clientY - rect.top)) / rect.height,
        1400 / rect.width,
      );
      if (point) showFootprints(point);
    },
    events,
  );
  canvas.addEventListener(
    'lostpointercapture',
    (e) => {
      if (drag?.id !== e.pointerId) return;
      drag = undefined;
      refresh();
    },
    events,
  );
  canvas.addEventListener(
    'keydown',
    (e) => {
      const step = (10 * TAU) / 360;
      switch (e.key) {
        case 'ArrowLeft':
          pan(-step, 0);
          break;
        case 'ArrowRight':
          pan(step, 0);
          break;
        case 'ArrowUp':
          pan(0, step);
          break;
        case 'ArrowDown':
          pan(0, -step);
          break;
        case 'Enter':
          if (!here || !visited.size) return;
          if (nearby) {
            setNearby(false);
            refresh();
          } else showFootprints(here);
          break;
        default:
          return;
      }
      e.preventDefault();
    },
    events,
  );
  root.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      root.querySelector<HTMLButtonElement>('[data-a="back"]')!.click();
    },
    events,
  );
  document.addEventListener(
    'visibilitychange',
    () => {
      cancelAnimationFrame(frame);
      frame = 0;
      previous = null;
      if (!document.hidden) refresh();
    },
    events,
  );
  const observer = new ResizeObserver(measure);
  observer.observe(canvas);
  document.fonts?.addEventListener('loadingdone', measure, events);
  measure();
  canvas.focus({ preventScroll: true });
  return () => {
    lifetime.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
