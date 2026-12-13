// Rasterize once on a small software canvas. Painting a full-screen CSS radial
// gradient for the first time can stall the compositor as the transfer starts.
function paper(): string {
  const canvas = document.createElement('canvas');
  const r = 64;
  canvas.width = canvas.height = r * 2;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '#eff0e3';
  const wash = ctx.createRadialGradient(r, r, 0, r, r, r * Math.SQRT2);
  wash.addColorStop(0, '#fff9e7');
  wash.addColorStop(1, '#dae7df');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return `#eff0e3 url(${canvas.toDataURL()}) center / 100% 100% no-repeat`;
}

/** A short paper-coloured dissolve. The opaque frame hides the destination being stood up. */
export class TravelVeil {
  private el: HTMLDivElement | null = null;
  show(amount: number, waiting = false): void {
    if (typeof document === 'undefined') return;
    if (!this.el && amount > 0) {
      this.el = document.createElement('div');
      this.el.setAttribute('aria-hidden', 'true');
      this.el.dataset.travelVeil = '';
      this.el.style.cssText =
        'position:fixed;inset:0;pointer-events:none;z-index:80;opacity:0;display:grid;place-items:center;color:#605443;letter-spacing:.12em';
      this.el.style.background = paper();
      document.body.append(this.el);
    }
    if (this.el) {
      this.el.style.opacity = String(Math.max(0, Math.min(1, amount)));
      const text = waiting ? '正在准备落点…' : '';
      if (this.el.textContent !== text) this.el.textContent = text;
    }
  }
  dispose(): void {
    this.el?.remove();
    this.el = null;
  }
}
