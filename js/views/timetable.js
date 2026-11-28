// 課表：每週固定的課（自己上課用）。電腦上是一週的格子，手機上預設一天一天的清單
import { esc, todayKey, fmtShort, weekdayOf, orderedWeekdays, WEEKDAYS } from '../utils.js';
import { icon, toast, openModal, fieldError, confirmDialog } from '../ui.js';
import { store } from '../store.js';
import { classStatus, compareClasses, classTime, TAG_COLORS } from '../model.js';
import { tagVar, colorName } from '../tags.js';
import { emptyState } from '../components.js';
import { layoutBlocks } from './calendar.js';

const HOUR = 54; // 格子裡一小時的高度（px）
const ui = { mode: null }; // 'grid'｜'list'，第一次打開時依螢幕寬度決定

const toMin = (hhmm) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return h * 60 + m;
};
const pad2 = (n) => String(n).padStart(2, '0');
// 沒填下課時間的課，在格子裡先畫 50 分鐘
const endMin = (c) => (c.end ? toMin(c.end) : Math.min(toMin(c.start) + 50, 24 * 60));

function statusTag(c, today) {
  const st = classStatus(c, today);
  if (st === 'upcoming') return `<span class="tag">${fmtShort(c.from)} 開始</span>`;
  if (st === 'ended') return '<span class="tag">已結束</span>';
  return '';
}

function where(c) {
  return [c.room, c.teacher].filter(Boolean).map(esc).join('・');
}

// 要顯示哪幾天：週一到週五一定有，週末有課才顯示
function shownDays(classes, weekStart) {
  const used = new Set(classes.flatMap((c) => c.days));
  return orderedWeekdays(weekStart).filter((d) => (d >= 1 && d <= 5) || used.has(d));
}

function gridView(classes, days, today) {
  const todayWd = weekdayOf(today);
  const starts = classes.map((c) => toMin(c.start));
  const ends = classes.map(endMin);
  const startHour = Math.min(8, Math.floor(Math.min(...starts) / 60));
  const endHour = Math.max(17, Math.min(24, Math.ceil(Math.max(...ends) / 60)));
  const hours = [];
  for (let h = startHour; h < endHour; h++) hours.push(h);
  const top = (min) => ((min - startHour * 60) / 60) * HOUR;
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();

  const column = (d) => {
    const list = classes.filter((c) => c.days.includes(d)).map((c) => ({ c, start: toMin(c.start), end: endMin(c) }));
    const blocks = layoutBlocks(list).map(({ c, start, end, col, cols }) => {
      const height = Math.max(((end - start) / 60) * HOUR - 4, 26);
      const box = `top:${top(start) + 2}px;height:${height}px;left:calc(${(col / cols) * 100}% + 3px);width:calc(${100 / cols}% - 6px)`;
      const st = classStatus(c, today);
      return `<button type="button" class="tt-block${st === 'upcoming' ? ' is-upcoming' : ''}${height < 50 ? ' is-short' : ''}" style="--cc:${tagVar(c.color)};${box}" data-action="open-class" data-id="${esc(c.id)}" aria-label="${esc(`${WEEKDAYS[d]} ${classTime(c)} ${c.name}${c.room ? ` ${c.room}` : ''}`)}">
        <span class="tt-name">${esc(c.name)}</span>
        <span class="tt-meta">${classTime(c)}</span>
        ${c.room ? `<span class="tt-meta">${esc(c.room)}</span>` : ''}
      </button>`;
    }).join('');
    const isToday = d === todayWd;
    const nowLine = isToday && nowMin >= startHour * 60 && nowMin <= endHour * 60
      ? `<div class="day-now" style="top:${top(nowMin)}px" aria-hidden="true"></div>` : '';
    return `<div class="tt-col${isToday ? ' is-today' : ''}" style="background-size:100% ${HOUR}px">
      ${hours.map((h) => `<button type="button" class="tt-slot" style="top:${(h - startHour) * HOUR}px;height:${HOUR}px" data-action="tt-slot" data-day="${d}" data-time="${pad2(h)}:00" aria-label="在星期${WEEKDAYS[d]} ${pad2(h)}:00 新增課程"></button>`).join('')}
      ${blocks}${nowLine}
    </div>`;
  };

  return `<div class="tt-grid" style="--tt-cols:${days.length}">
    <div class="tt-head" aria-hidden="true"><span></span>${days.map((d) => `<span class="tt-wd${d === todayWd ? ' is-today' : ''}${d === 0 ? ' is-sun' : ''}">${WEEKDAYS[d]}</span>`).join('')}</div>
    <div class="tt-body" style="height:${hours.length * HOUR}px">
      <div class="tt-hours" aria-hidden="true">${hours.map((h) => `<span style="top:${(h - startHour) * HOUR}px">${pad2(h)}:00</span>`).join('')}</div>
      ${days.map(column).join('')}
    </div>
  </div>`;
}

function listView(classes, days, today) {
  const todayWd = weekdayOf(today);
  // 從今天開始排，今天的課在最上面
  const order = [...days.filter((d) => days.indexOf(d) >= days.indexOf(todayWd)), ...days.filter((d) => days.indexOf(d) < days.indexOf(todayWd))];
  const list = days.includes(todayWd) ? order : days;
  return `<div class="tt-list">${list.map((d) => {
    const day = classes.filter((c) => c.days.includes(d)).sort(compareClasses);
    return `<section class="tt-day${d === todayWd ? ' is-today' : ''}" aria-label="星期${WEEKDAYS[d]}">
      <h3 class="tt-day-title">星期${WEEKDAYS[d]}${d === todayWd ? '<span class="tag">今天</span>' : ''}</h3>
      ${day.length ? `<ul class="class-lines">${day.map((c) => classLine(c, today)).join('')}</ul>` : '<p class="hint">沒有課</p>'}
    </section>`;
  }).join('')}</div>`;
}

// 一堂課一行：總覽、課表清單、行事曆都用
export function classLine(c, today = todayKey(), { now = null } = {}) {
  const extra = where(c);
  let state = '';
  if (now !== null && c.start) {
    if (endMin(c) <= now) state = ' is-past';
    else if (toMin(c.start) <= now) state = ' is-now';
  }
  return `<li><button type="button" class="class-line${state}" style="--cc:${tagVar(c.color)}" data-action="open-class" data-id="${esc(c.id)}">
    <span class="class-time">${classTime(c) || '—'}</span>
    <span class="class-body"><span class="class-name">${esc(c.name)}${state === ' is-now' ? '<span class="tag tone-now">上課中</span>' : ''}${statusTag(c, today)}</span>${extra ? `<span class="class-where">${extra}</span>` : ''}</span>
  </button></li>`;
}

export default {
  render(state) {
    const today = todayKey();
    const all = state.classes.slice().sort(compareClasses);
    const current = all.filter((c) => classStatus(c, today) !== 'ended' && c.days.length && c.start);
    const ended = all.filter((c) => classStatus(c, today) === 'ended');
    ui.mode ||= typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches ? 'list' : 'grid';

    let body;
    if (!all.length) {
      body = emptyState('還沒有課表。把每週固定的課加進來，今天的課就會出現在總覽、行事曆和 LINE。', `<button type="button" class="btn primary" data-action="new-class">${icon('plus')}新增課程</button>`);
    } else if (!current.length) {
      body = emptyState('這學期還沒有課。', `<button type="button" class="btn primary" data-action="new-class">${icon('plus')}新增課程</button>`);
    } else {
      const days = shownDays(current, state.settings.weekStart);
      body = ui.mode === 'list' ? listView(current, days, today) : gridView(current, days, today);
    }

    return `
    <div class="tt-view">
      <div class="view-toolbar">
        ${current.length ? `<div class="chips" role="group" aria-label="課表的樣子">
          <button type="button" class="chip${ui.mode === 'grid' ? ' is-active' : ''}" aria-pressed="${ui.mode === 'grid'}" data-action="tt-mode" data-value="grid">格子</button>
          <button type="button" class="chip${ui.mode === 'list' ? ' is-active' : ''}" aria-pressed="${ui.mode === 'list'}" data-action="tt-mode" data-value="list">清單</button>
        </div>` : '<span></span>'}
        <button type="button" class="btn primary" data-action="new-class">${icon('plus')}新增課程</button>
      </div>
      ${body}
      ${current.length && ui.mode === 'grid' ? '<p class="cal-tip">提示：點空白的格子可以在那個時間新增課程。</p>' : ''}
      ${ended.length ? `<details class="tt-old"><summary>已經結束的課（${ended.length}）</summary>
        <ul class="class-lines">${ended.map((c) => classLine(c, today)).join('')}</ul></details>` : ''}
    </div>`;
  },

  actions: {
    'tt-mode'(el, e, ctx) {
      ui.mode = el.dataset.value;
      ctx.rerender();
    },
    'tt-slot'(el) {
      const start = el.dataset.time;
      openClassModal(null, { days: [Number(el.dataset.day)], start, end: `${pad2(Math.min(23, Number(start.slice(0, 2)) + 1))}:00` });
    },
  },

  onNew() {
    openClassModal();
  },
};

// ---------- 新增、編輯一堂課 ----------
export function openClassModal(cls = null, preset = {}) {
  const { weekStart } = store.state.settings;
  const used = new Set(store.state.classes.map((c) => c.color));
  const color = cls?.color || preset.color || TAG_COLORS.map((c) => c.id).find((id) => !used.has(id)) || TAG_COLORS[store.state.classes.length % TAG_COLORS.length].id;
  const c = { name: '', days: [], start: '', end: '', room: '', teacher: '', note: '', from: '', until: '', ...preset, ...(cls || {}), color };
  const body = `
    <div class="field"><label for="cm-name">課名</label>
      <input id="cm-name" name="name" value="${esc(c.name)}" maxlength="60" autocomplete="off" autofocus placeholder="例如：微積分"></div>
    <fieldset class="field" data-days-field><legend>星期幾上課</legend>
      <div class="day-picks">${orderedWeekdays(weekStart)
        .map((d) => `<label class="day-pick"><input type="checkbox" name="days" value="${d}"${c.days.includes(d) ? ' checked' : ''}><span>${WEEKDAYS[d]}</span></label>`)
        .join('')}</div>
    </fieldset>
    <div class="field-row">
      <div class="field"><label for="cm-start">上課時間</label><input id="cm-start" type="time" name="start" value="${esc(c.start)}"></div>
      <div class="field"><label for="cm-end">下課時間</label><input id="cm-end" type="time" name="end" value="${esc(c.end)}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="cm-room">教室</label><input id="cm-room" name="room" value="${esc(c.room)}" maxlength="40" autocomplete="off" placeholder="例如：A101"></div>
      <div class="field"><label for="cm-teacher">老師</label><input id="cm-teacher" name="teacher" value="${esc(c.teacher)}" maxlength="40" autocomplete="off"></div>
    </div>
    <fieldset class="field"><legend>顏色</legend>
      <div class="color-picks">${TAG_COLORS.map((x) => `<label class="color-pick" title="${x.name}"><input type="radio" name="color" value="${x.id}"${x.id === c.color ? ' checked' : ''} aria-label="${colorName(x.id)}色"><span style="--cc:${tagVar(x.id)}"></span></label>`).join('')}</div>
    </fieldset>
    <div class="field-row">
      <div class="field"><label for="cm-from">學期開始</label><input id="cm-from" type="date" name="from" value="${esc(c.from)}"></div>
      <div class="field"><label for="cm-until">學期結束</label><input id="cm-until" type="date" name="until" value="${esc(c.until)}"></div>
    </div>
    <p class="hint">學期的日期可以不填。填了的話，學期結束後這堂課就不會再出現在今天的行程裡。</p>
    <div class="field"><label for="cm-note">備註</label>
      <textarea id="cm-note" name="note" rows="2" maxlength="500" placeholder="例如：要帶課本、期中考 11/10">${esc(c.note)}</textarea></div>`;

  const extra = [];
  if (cls) {
    extra.push({
      label: '複製一份',
      icon: 'copy',
      className: 'ghost',
      onClick: () => {
        // 同一門課不同天、不同時間（例如週一早上、週三下午）：複製之後改時間就好
        const { id, createdAt, updatedAt, ...copy } = cls;
        setTimeout(() => openClassModal(null, copy), 0);
      },
    });
    extra.push({
      label: '刪除',
      icon: 'trash',
      className: 'ghost danger-text',
      closes: false,
      onClick: (form, close) => {
        confirmDialog('刪掉之後，今天的行程和 LINE 都不會再顯示這堂課。', {
          title: `刪除「${cls.name}」？`,
          confirmLabel: '刪除',
          danger: true,
        }).then((ok) => {
          if (!ok) return;
          close();
          const doc = store.removeDoc('classes', cls.id);
          toast('已刪除課程', { actionLabel: '復原', onAction: () => store.restore('classes', doc) });
        });
        return false;
      },
    });
  }

  openModal({
    title: cls ? '編輯課程' : '新增課程',
    body,
    submitLabel: cls ? '儲存' : '新增課程',
    extra,
    onOpen(form) {
      // 先填上課時間、還沒填下課：自動帶一小時後
      form.elements.start.addEventListener('change', () => {
        const s = form.elements.start.value;
        if (!s || form.elements.end.value) return;
        const m = Math.min(toMin(s) + 60, 23 * 60 + 59);
        form.elements.end.value = `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
      });
    },
    onSubmit(form) {
      const f = form.elements;
      const name = f.name.value.trim();
      const days = [...form.querySelectorAll('input[name="days"]:checked')].map((b) => Number(b.value));
      const start = f.start.value;
      const end = f.end.value;
      const from = f.from.value;
      const until = f.until.value;
      fieldError(form, 'name', '');
      fieldError(form, 'start', '');
      fieldError(form, 'end', '');
      fieldError(form, 'until', '');
      const daysField = form.querySelector('[data-days-field]');
      daysField.querySelector('.field-error')?.remove();
      let bad = false;
      if (!name) {
        fieldError(form, 'name', '請輸入課名');
        bad = true;
      }
      if (!days.length) {
        daysField.insertAdjacentHTML('beforeend', '<p class="field-error" role="alert">至少選一天</p>');
        bad = true;
      }
      if (!start) {
        fieldError(form, 'start', '請填上課時間');
        bad = true;
      } else if (!end) {
        fieldError(form, 'end', '請填下課時間');
        bad = true;
      } else if (end <= start) {
        fieldError(form, 'end', '下課時間要比上課時間晚');
        bad = true;
      }
      if (from && until && until < from) {
        fieldError(form, 'until', '學期結束要在開始之後');
        bad = true;
      }
      if (bad) return false;
      const data = { name, days, start, end, room: f.room.value.trim(), teacher: f.teacher.value.trim(), color: f.color.value || c.color, from, until, note: f.note.value.trim() };
      if (cls) {
        store.updateDoc('classes', cls.id, data);
        toast('已儲存');
      } else {
        store.addDoc('classes', data);
        toast(`已新增「${name}」`);
      }
      return true;
    },
  });
}
