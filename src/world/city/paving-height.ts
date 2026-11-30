/** World-space paving triangles, bucketed so a walking foot only samples nearby faces. */
export class PavingHeight {
  private readonly rows = new Map<number, Map<number, number[]>>();
  private readonly triangles: number[] = [];

  add(quads: ArrayLike<number>): void {
    for (let q = 0; q < quads.length; q += 12) {
      for (const k of [3, 6]) {
        const ax = quads[q]!, ay = quads[q+1]!, az = quads[q+2]!;
        const bx = quads[q+k]!, by = quads[q+k+1]!, bz = quads[q+k+2]!;
        const cx = quads[q+k+3]!, cy = quads[q+k+4]!, cz = quads[q+k+5]!;
        const dx = bx-ax, dz = bz-az, ex = cx-ax, ez = cz-az;
        const det = dx*ez-dz*ex;
        if (Math.abs(det) < 1e-8) continue;
        const index = this.triangles.length;
        this.triangles.push(ax, ay, az, ez/det, -ex/det, -dz/det, dx/det, by-ay, cy-ay);
        for (let z = Math.floor(Math.min(az,bz,cz)/4); z <= Math.floor(Math.max(az,bz,cz)/4); z++) {
          let row = this.rows.get(z);
          if (!row) this.rows.set(z, row = new Map());
          for (let x = Math.floor(Math.min(ax,bx,cx)/4); x <= Math.floor(Math.max(ax,bx,cx)/4); x++) {
            let bucket = row.get(x);
            if (!bucket) row.set(x, bucket = []);
            bucket.push(index);
          }
        }
      }
    }
  }

  height(x: number, z: number, ground: number): number {
    const bucket = this.rows.get(Math.floor(z/4))?.get(Math.floor(x/4));
    if (!bucket) return ground;
    const t = this.triangles;
    for (const i of bucket) {
      const dx = x-t[i]!, dz = z-t[i+2]!;
      const u = dx*t[i+3]! + dz*t[i+4]!, v = dx*t[i+5]! + dz*t[i+6]!;
      if (u >= -1e-7 && v >= -1e-7 && u+v <= 1.0000001)
        ground = Math.max(ground, t[i+1]! + u*t[i+7]! + v*t[i+8]!);
    }
    return ground;
  }
}
