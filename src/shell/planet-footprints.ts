import { footprintGroups } from '@/world/planet/footprints';
import type { Direction } from '@/world/planet/surface';

export const NEARBY_RADIUS = 2000;
type Project = (point: Direction) => { x: number; y: number; depth: number };

/** A small gilt stamp on the paper atlas. Its halo stays visible under the red position pin. */
function makeStamp() {
  const image = document.createElement('canvas');
  image.width = image.height = 64;
  const ctx = image.getContext('2d')!;
  const halo = ctx.createRadialGradient(32, 32, 3, 32, 32, 32);
  halo.addColorStop(0, '#fff1a8');
  halo.addColorStop(0.32, '#ffcf6afa');
  halo.addColorStop(0.62, '#f5bf53aa');
  halo.addColorStop(1, '#f9cb6500');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 64, 64);
  const wash = document.createElement('canvas');
  wash.width = wash.height = 64;
  wash.getContext('2d')!.drawImage(image, 0, 0);
  ctx.beginPath();
  ctx.arc(32, 32, 19, 0, Math.PI * 2);
  ctx.strokeStyle = '#fff3bb';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(32, 19);
  ctx.lineTo(36, 28);
  ctx.lineTo(45, 32);
  ctx.lineTo(36, 36);
  ctx.lineTo(32, 45);
  ctx.lineTo(28, 36);
  ctx.lineTo(19, 32);
  ctx.lineTo(28, 28);
  ctx.closePath();
  ctx.fillStyle = '#fff4c7';
  ctx.fill();
  ctx.strokeStyle = '#966423';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  return { star: image, wash };
}

export function footprintLayer(visited: ReadonlySet<number>) {
  const groups = Array.from(footprintGroups(visited).values(), (cells) => ({
    cells,
    x: 0,
    y: 0,
    visible: false,
  }));
  const stamp = makeStamp();
  // The representative of each cluster is itself a visited cell.
  return {
    draw(ctx: CanvasRenderingContext2D, project: Project, nearby: boolean) {
      const size = ctx.canvas.width;
      ctx.fillStyle = nearby ? '#e8dec219' : '#e0d7bb29';
      ctx.fillRect(0, 0, size, size);
      if (nearby) {
        ctx.strokeStyle = '#58675c42';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 5]);
        ctx.beginPath();
        for (const metres of [500, 1000, 1500]) {
          const radius = (size * metres) / (2 * NEARBY_RADIUS);
          ctx.moveTo(size / 2 + radius, size / 2);
          ctx.arc(size / 2, size / 2, radius, 0, Math.PI * 2);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const width = nearby ? Math.max(18, size * 0.055) : Math.max(24, Math.min(44, size * 0.068));
      const draw = (image: HTMLCanvasElement, x: number, y: number, side: number) =>
        ctx.drawImage(image, (size * x) / 100 - side / 2, (size * y) / 100 - side / 2, side, side);
      for (const group of groups) {
        const p = project(group.cells[0]!);
        group.visible = !nearby && p.depth >= 0.015;
        // A cluster is under 12 km across. This generous cutoff also holds at the poles.
        if (p.depth < (nearby ? 0.999 : 0.015)) continue;
        if (nearby) {
          for (const cell of group.cells) {
            const point = project(cell);
            if (Math.hypot(point.x - 50, point.y - 50) >= 55) continue;
            ctx.globalAlpha = 0.48;
            draw(stamp.wash, point.x, point.y, size * 0.104);
            ctx.globalAlpha = 1;
            draw(stamp.star, point.x, point.y, width);
          }
        } else {
          ctx.globalAlpha = Math.min(1, p.depth * 6);
          draw(stamp.star, p.x, p.y, width);
          group.x = p.x;
          group.y = p.y;
        }
      }
      ctx.globalAlpha = 1;
    },
    /** Hit test in screen percentages. A click on a cluster opens its individual stamps. */
    at(x: number, y: number, tolerance: number): Direction | undefined {
      let best: Direction | undefined;
      for (const point of groups) {
        if (!point.visible) continue;
        const d = Math.hypot(x - point.x, y - point.y);
        if (d <= tolerance) {
          best = point.cells[0];
          tolerance = d;
        }
      }
      return best;
    },
  };
}
