import type { TravelDestination } from '@/systems/scenes/scene-manager';
import './travel-picker.css';

const labels = { gate: '跨洲大传送阵', altar: '村镇祭坛', ink: '墨泉', mark: '墨迹标记', waypoint: '野外传送点' };
const available = (d: TravelDestination) => !d.here && !d.lockedReason;
const distance = (m: number) => m >= 1000 ? `${(m / 1000).toFixed(1)} 公里` : `${Math.round(m)} 米`;

export function travelPickerPage(ink: boolean): string {
  return `<section class="travel-picker" aria-labelledby="travel-title">
    <h2 id="travel-title">${ink ? '玄墨传送阵' : '明澜传送阵'}</h2>
    <div class="travel-filters">
      <input type="search" aria-label="搜索传送点" placeholder="搜索地点、大洲或类型" />
      <label><input type="checkbox" checked /> 只看可传送</label>
    </div>
    <div class="travel-destinations" role="group" aria-label="传送目的地"></div>
    <p class="travel-selection" role="status">请选择目的地</p>
    <footer>
      <button type="button" data-a="back">返回</button>
      <button type="button" class="primary" data-travel-confirm disabled>确认传送</button>
    </footer>
  </section>`;
}

export function mountTravelPicker(
  root: HTMLElement,
  destinations: () => readonly TravelDestination[],
  depart: (id: string) => boolean,
): void {
  const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
  const unlocked = root.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  const list = root.querySelector<HTMLElement>('.travel-destinations')!;
  const summary = root.querySelector<HTMLElement>('.travel-selection')!;
  const confirm = root.querySelector<HTMLButtonElement>('[data-travel-confirm]')!;
  let selected: TravelDestination | undefined;
  let options = destinations();

  function updateSelection(): void {
    confirm.disabled = !selected;
    summary.textContent = selected ? `前往 ${selected.name} · ${distance(selected.distance)}` : '请选择目的地';
  }

  function showResults(): void {
    const query = search.value.trim().toLocaleLowerCase();
    const items = options.filter(d => (!unlocked.checked || available(d)) &&
      `${d.name} ${d.continent} ${labels[d.kind]}`.toLocaleLowerCase().includes(query));
    items.sort((a, b) => Number(available(b)) - Number(available(a)) || a.distance - b.distance);
    if (!items.some(d => d.id === selected?.id)) selected = undefined;
    list.replaceChildren();
    list.scrollTop = 0;
    for (const d of items) {
      const row = document.createElement('label');
      row.className = 'travel-option';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'travel-destination';
      radio.checked = d.id === selected?.id;
      radio.disabled = !available(d);
      radio.onchange = () => {
        selected = d;
        updateSelection();
      };
      const place = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = d.name;
      const details = document.createElement('small');
      details.textContent = `${d.continent} · ${labels[d.kind]}`;
      place.append(name, details);
      const status = document.createElement('span');
      status.className = 'travel-option-status';
      status.textContent = d.here ? '当前所在' : d.lockedReason ?? distance(d.distance);
      row.append(radio, place, status);
      list.append(row);
    }
    if (!items.length) {
      const empty = document.createElement('p');
      empty.textContent = query ? '没有符合搜索条件的地点' : '暂无可传送的地点，可取消筛选查看解锁条件';
      list.append(empty);
    }
    updateSelection();
  }

  search.oninput = showResults;
  unlocked.onchange = showResults;
  confirm.onclick = () => {
    const id = selected?.id;
    if (!id) return;
    options = destinations();
    if (options.some(d => d.id === id && available(d)) && depart(id)) return;
    selected = undefined;
    showResults();
    summary.textContent = '暂时无法前往，请重新选择目的地';
  };
  showResults();
}
