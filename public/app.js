// =====================================================
// 面试工作平台 - 管理后台（给你看的）
// 功能：实时监控 · 日历视图 · 今日时间线 · 筛选搜索
// =====================================================

// ======================== API ========================
const API = {
  base: '',
  async get(path) { const r = await fetch(this.base + path); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || '请求失败'); } return r.json(); },
  async post(path, data) { const r = await fetch(this.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || '请求失败'); } return r.json(); },
  async put(path, data) { const r = await fetch(this.base + path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || '请求失败'); } return r.json(); },
  async del(path) { const r = await fetch(this.base + path, { method: 'DELETE' }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || '请求失败'); } return r.json(); },
  async upload(path, file) { const fd = new FormData(); fd.append('file', file); const r = await fetch(this.base + path, { method: 'POST', body: fd }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || '上传失败'); } return r.json(); },
};

// ======================== 常量 ========================
const STATUS_LABEL = { pending: '待预约', booked: '已预约', completed: '已完成', cancelled: '已取消', slots_ready: '待选择' };
const STATUS_CLASS = { pending: 'badge-pending', booked: 'badge-booked', completed: 'badge-completed', cancelled: 'badge-cancelled', slots_ready: 'badge-pending' };

const POSITION_GROUPS = {
  '技术岗': ['决策算法', '感控运控', '视觉感知'],
  '新媒体运营': ['新媒体运营'],
  '销售岗': ['销售专员', '销售助理'],
};
const POSITION_TO_GROUP = {};
for (const [group, positions] of Object.entries(POSITION_GROUPS)) {
  for (const p of positions) POSITION_TO_GROUP[p] = group;
}

function generateTimeSlots() {
  const slots = [];
  for (let h = 14; h < 22; h++) {
    for (let m = 0; m < 60; m += 10) {
      const start = `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
      const endM = m + 10;
      const endH = h + (endM >= 60 ? 1 : 0);
      const endMin = endM >= 60 ? 0 : endM;
      slots.push(`${start}-${String(endH).padStart(2,'0')}:${String(endMin).padStart(2,'0')}`);
    }
  }
  return slots;
}
const TIME_SLOTS = generateTimeSlots();
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const POLL_INTERVAL = 5000;

// ======================== 工具函数 ========================
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isThisWeek(dateStr) {
  const now = new Date(); const d = new Date(dateStr);
  const start = new Date(now); start.setDate(now.getDate() - now.getDay() + 1); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(start.getDate() + 6); end.setHours(23, 59, 59, 999);
  return d >= start && d <= end;
}
function isThisMonth(dateStr) {
  const now = new Date(); const d = new Date(dateStr);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
}
function timeToMinutes(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }

// ======================== 通知声音 ========================
function playNotificationSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [523.25, 659.25, 783.99].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = freq; osc.type = 'sine';
      const t = ctx.currentTime + i * 0.1;
      gain.gain.setValueAtTime(0.22, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      osc.start(t); osc.stop(t + 0.35);
    });
  } catch (e) { /* 静默 */ }
}

// ======================== Toast ========================
let toastTimer = null;
function toast(msg, type = 'info', duration = 3000) {
  const old = document.querySelector('.toast');
  if (old) old.remove();
  clearTimeout(toastTimer);
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  document.body.appendChild(el);
  toastTimer = setTimeout(() => el.remove(), duration);
}

// ======================== 主应用 ========================
const App = {
  candidates: [],
  prevSnapshot: '',
  currentView: localStorage.getItem('hr_view') || 'list',
  filters: { status: 'all', date: 'all', group: 'all', search: '' },
  pollingTimer: null,
  newCandidates: new Set(),

  async init() {
    document.getElementById('app').innerHTML = '<div class="empty-state"><div class="icon">⏳</div><p>加载中...</p></div>';
    await this.load();
    this.render();
    this.startPolling();
  },

  async load() {
    this.candidates = await API.get('/api/candidates');
  },

  // ============== 实时检测变化 ==============
  makeSnapshot() {
    return JSON.stringify(this.candidates.map(c => ({
      id: c.id, status: c.status, booked_slot: c.booked_slot, name: c.name
    })));
  },

  detectChanges() {
    if (!this.prevSnapshot) { this.prevSnapshot = this.makeSnapshot(); return; }
    const snap = this.makeSnapshot();
    if (snap === this.prevSnapshot) return;
    const old = JSON.parse(this.prevSnapshot);
    const cur = JSON.parse(snap);
    // 检测新预约
    const newBookings = cur.filter(c =>
      c.status === 'booked' && c.booked_slot &&
      !old.find(o => o.id === c.id && (o.status === 'booked' || o.status === 'completed'))
    );
    if (newBookings.length > 0) {
      playNotificationSound();
      newBookings.forEach(c => this.newCandidates.add(c.id));
      const names = newBookings.map(c => c.name || '应聘者').join('、');
      toast(`🎉 ${names} 提交了面试预约！`, 'success', 5000);
      this.flashTitle(`新预约: ${newBookings[0].name || '应聘者'}`);
    }
    // 检测状态变化
    const statusChanges = cur.filter(c => {
      const oldC = old.find(o => o.id === c.id);
      return oldC && oldC.status !== c.status && c.status !== 'booked';
    });
    if (statusChanges.length > 0) {
      toast(`📋 ${statusChanges.length} 个候选人状态已更新`, 'info', 2500);
    }
    this.prevSnapshot = snap;
  },

  flashTitle(msg) {
    const orig = document.title;
    document.title = `🔔 ${msg}`;
    setTimeout(() => { document.title = orig; }, 3000);
  },

  startPolling() {
    this.prevSnapshot = this.makeSnapshot();
    this.pollingTimer = setInterval(async () => {
      try {
        await this.load();
        this.detectChanges();
        this.renderContent();
        this.updateStats();
      } catch (e) { /* 静默 */ }
    }, POLL_INTERVAL);
  },

  // ============== 筛选 ==============
  getFilteredCandidates() {
    let list = [...this.candidates];
    if (this.filters.status !== 'all') list = list.filter(c => c.status === this.filters.status);
    if (this.filters.date === 'today') { const t = todayStr(); list = list.filter(c => c.booked_slot && c.booked_slot.date === t); }
    else if (this.filters.date === 'week') list = list.filter(c => c.booked_slot && isThisWeek(c.booked_slot.date));
    else if (this.filters.date === 'month') list = list.filter(c => c.booked_slot && isThisMonth(c.booked_slot.date));
    if (this.filters.group !== 'all') {
      list = list.filter(c => POSITION_TO_GROUP[c.position] === this.filters.group);
    }
    if (this.filters.search.trim()) {
      const q = this.filters.search.trim().toLowerCase();
      list = list.filter(c => (c.name || '').toLowerCase().includes(q) || (c.position || '').toLowerCase().includes(q) || (c.department || '').toLowerCase().includes(q) || (c.phone || '').includes(q));
    }
    list.sort((a, b) => {
      const order = { booked: 0, completed: 1, pending: 2, slots_ready: 2, cancelled: 3 };
      const od = (order[a.status] || 9) - (order[b.status] || 9);
      if (od !== 0) return od;
      if (a.status === 'booked' && b.status === 'booked') {
        const aS = a.booked_slot ? `${a.booked_slot.date} ${a.booked_slot.time_slot}` : '';
        const bS = b.booked_slot ? `${b.booked_slot.date} ${b.booked_slot.time_slot}` : '';
        return aS.localeCompare(bS);
      }
      return (b.updated_at || '').localeCompare(a.updated_at || '');
    });
    return list;
  },

  // ============== 主渲染 ==============
  render() {
    this.renderLayout();
    this.renderContent();
  },

  renderLayout() {
    const total = this.candidates.length;
    const pending = this.candidates.filter(c => c.status === 'pending' || c.status === 'slots_ready').length;
    const bookedToday = this.candidates.filter(c => c.status === 'booked' && c.booked_slot && c.booked_slot.date === todayStr()).length;
    const bookedWeek = this.candidates.filter(c => c.status === 'booked' && c.booked_slot && isThisWeek(c.booked_slot.date)).length;
    const bookedTotal = this.candidates.filter(c => c.status === 'booked').length;
    const completedTotal = this.candidates.filter(c => c.status === 'completed').length;

    document.getElementById('app').innerHTML = `
      <div class="header">
        <div class="header-left">
          <div><h1>📋 面试工作平台</h1><span class="sub">招聘管理 · 自助预约</span></div>
        </div>
        <div class="header-actions">
          <span class="live-indicator"><span class="live-dot"></span> 实时</span>
          <button class="btn btn-primary" onclick="App.showAddModal()">＋ 创建招聘岗位</button>
        </div>
      </div>
      <div class="stats-grid" id="stats-grid">
        <div class="stat-card" onclick="App.setFilter('status','all')">
          <div class="num blue">${total}</div>
          <div class="label">应聘总人数</div>
        </div>
        <div class="stat-card" onclick="App.setFilter('status','pending')">
          <div class="num orange">${pending}</div>
          <div class="label">待预约</div>
        </div>
        <div class="stat-card" onclick="App.setFilter('status','booked')">
          <div class="num green">${bookedTotal}</div>
          <div class="label">已预约面试</div>
          ${bookedToday > 0 ? `<div class="sub">今日 ${bookedToday} 场</div>` : ''}
        </div>
        <div class="stat-card" onclick="App.setFilter('date','week')">
          <div class="num purple">${bookedWeek}</div>
          <div class="label">本周面试</div>
        </div>
        <div class="stat-card stat-card-sm" onclick="App.setFilter('status','completed')">
          <div class="num" style="color:#94A3B8">${completedTotal}</div>
          <div class="label">已完成</div>
        </div>
      </div>
      ${this.renderTabBar()}
      ${this.renderFilterBar()}
      <div id="content-area"><div class="empty-state"><div class="icon">⏳</div><p>加载中...</p></div></div>
    `;
  },

  updateStats() {
    const grid = document.getElementById('stats-grid');
    if (!grid) return;
    const total = this.candidates.length;
    const pending = this.candidates.filter(c => c.status === 'pending' || c.status === 'slots_ready').length;
    const bookedToday = this.candidates.filter(c => c.status === 'booked' && c.booked_slot && c.booked_slot.date === todayStr()).length;
    const bookedWeek = this.candidates.filter(c => c.status === 'booked' && c.booked_slot && isThisWeek(c.booked_slot.date)).length;
    const bookedTotal = this.candidates.filter(c => c.status === 'booked').length;
    const completedTotal = this.candidates.filter(c => c.status === 'completed').length;
    grid.innerHTML = `
      <div class="stat-card" onclick="App.setFilter('status','all')">
        <div class="num blue">${total}</div><div class="label">应聘总人数</div>
      </div>
      <div class="stat-card" onclick="App.setFilter('status','pending')">
        <div class="num orange">${pending}</div><div class="label">待预约</div>
      </div>
      <div class="stat-card" onclick="App.setFilter('status','booked')">
        <div class="num green">${bookedTotal}</div><div class="label">已预约面试</div>
        ${bookedToday > 0 ? `<div class="sub">今日 ${bookedToday} 场</div>` : ''}
      </div>
      <div class="stat-card" onclick="App.setFilter('date','week')">
        <div class="num purple">${bookedWeek}</div><div class="label">本周面试</div>
      </div>
      <div class="stat-card stat-card-sm" onclick="App.setFilter('status','completed')">
        <div class="num" style="color:#94A3B8">${completedTotal}</div><div class="label">已完成</div>
      </div>
    `;
  },

  // ============== Tab 栏 ==============
  renderTabBar() {
    return `
      <div class="tab-bar">
        <div class="tab ${this.currentView === 'list' ? 'active' : ''}" onclick="App.switchView('list')">📋 列表视图</div>
        <div class="tab ${this.currentView === 'calendar' ? 'active' : ''}" onclick="App.switchView('calendar')">📅 日历视图</div>
        <div class="tab ${this.currentView === 'today' ? 'active' : ''}" onclick="App.switchView('today')">⏰ 今日安排</div>
      </div>
    `;
  },

  switchView(view) {
    this.currentView = view;
    localStorage.setItem('hr_view', view);
    this.newCandidates.clear();
    // 重新渲染布局
    this.renderLayout();
    this.renderContent();
  },

  // ============== 筛选栏 ==============
  renderFilterBar() {
    return `
      <div class="filter-bar">
        <div class="filter-group">
          <select class="filter-select" onchange="App.setFilter('status', this.value)">
            <option value="all" ${this.filters.status === 'all' ? 'selected' : ''}>全部状态</option>
            <option value="pending" ${this.filters.status === 'pending' ? 'selected' : ''}>⏳ 待预约</option>
            <option value="booked" ${this.filters.status === 'booked' ? 'selected' : ''}>✅ 已预约</option>
            <option value="completed" ${this.filters.status === 'completed' ? 'selected' : ''}>✔️ 已完成</option>
            <option value="cancelled" ${this.filters.status === 'cancelled' ? 'selected' : ''}>🗑️ 已取消</option>
          </select>
        </div>
        <div class="filter-group">
          <select class="filter-select" onchange="App.setFilter('date', this.value)">
            <option value="all" ${this.filters.date === 'all' ? 'selected' : ''}>全部日期</option>
            <option value="today" ${this.filters.date === 'today' ? 'selected' : ''}>📅 今天</option>
            <option value="week" ${this.filters.date === 'week' ? 'selected' : ''}>📅 本周</option>
            <option value="month" ${this.filters.date === 'month' ? 'selected' : ''}>📅 本月</option>
          </select>
        </div>
        <div class="filter-group">
          <select class="filter-select" onchange="App.setFilter('group', this.value)">
            <option value="all" ${this.filters.group === 'all' ? 'selected' : ''}>全部分组</option>
            <option value="技术岗" ${this.filters.group === '技术岗' ? 'selected' : ''}>🔧 技术岗</option>
            <option value="新媒体运营" ${this.filters.group === '新媒体运营' ? 'selected' : ''}>📱 新媒体运营</option>
            <option value="销售岗" ${this.filters.group === '销售岗' ? 'selected' : ''}>💼 销售岗</option>
          </select>
        </div>
        <div class="filter-group filter-search-group">
          <input class="filter-input" type="text" placeholder="🔍 搜索姓名/岗位/部门..."
            value="${this.filters.search}"
            oninput="App.setFilter('search', this.value)">
          ${this.filters.search ? '<button class="filter-clear" onclick="App.clearSearch()">✕</button>' : ''}
        </div>
        ${this.hasActiveFilters() ? `<button class="btn btn-ghost btn-xs" onclick="App.resetFilters()" style="color:#64748B;flex-shrink:0">清除筛选 ×</button>` : ''}
      </div>
    `;
  },

  hasActiveFilters() { return this.filters.status !== 'all' || this.filters.date !== 'all' || this.filters.group !== 'all' || this.filters.search.trim() !== ''; },

  setFilter(key, value) {
    this.filters[key] = value;
    // 更新筛选栏和内容
    const bar = document.querySelector('.filter-bar');
    if (bar) bar.outerHTML = this.renderFilterBar();
    this.renderContent();
  },

  clearSearch() {
    this.filters.search = '';
    const bar = document.querySelector('.filter-bar');
    if (bar) bar.outerHTML = this.renderFilterBar();
    this.renderContent();
  },

  resetFilters() {
    this.filters = { status: 'all', date: 'all', group: 'all', search: '' };
    this.renderLayout();
    this.renderContent();
  },

  // ============== 内容渲染 ==============
  renderContent() {
    const area = document.getElementById('content-area');
    if (!area) return;
    const filtered = this.getFilteredCandidates();
    switch (this.currentView) {
      case 'calendar': area.innerHTML = this.renderCalendarView(); break;
      case 'today': area.innerHTML = this.renderTodayView(filtered); break;
      default: area.innerHTML = this.renderListView(filtered); break;
    }
  },

  // ============== 列表视图 ==============
  renderListView(list) {
    if (list.length === 0) {
      return `<div class="empty-state"><div class="icon">🔍</div><p>${this.hasActiveFilters() ? '没有匹配的候选人' : '还没有招聘岗位，点击右上角创建'}</p>
        ${this.hasActiveFilters() ? '<button class="btn btn-outline" onclick="App.resetFilters()" style="margin-top:12px">清除筛选条件</button>' : ''}</div>`;
    }
    return `<div class="candidate-list">${list.map(c => this.renderCard(c)).join('')}</div>`;
  },

  renderCard(c) {
    const isNew = this.newCandidates.has(c.id);
    const hasName = c.name && c.name !== '';
    const linkUrl = c.book_token ? `${location.origin}/book?token=${c.book_token}` : '';
    const statusIcons = { pending: '⏳', booked: '✅', completed: '✔️', cancelled: '🗑️', slots_ready: '📋' };

    return `
      <div class="candidate-card ${isNew ? 'card-new' : ''}" data-id="${c.id}">
        <div class="card-main">
          <div class="card-avatar"><div class="avatar-circle ${c.status}">${hasName ? c.name[0] : '?'}</div></div>
          <div class="card-info">
            <div class="card-info-top">
              <span class="name">${hasName ? c.name : '<span style="color:#94A3B8;font-weight:400">待应聘者填写</span>'}</span>
              <span class="badge ${STATUS_CLASS[c.status] || 'badge-pending'}">${statusIcons[c.status] || ''} ${STATUS_LABEL[c.status] || c.status}</span>
            </div>
            <div class="meta">
              <span>${c.position || '未填岗位'}</span>
              ${c.position && POSITION_TO_GROUP[c.position] ? `<span class="pos-group-tag">${POSITION_TO_GROUP[c.position]}</span>` : ''}
              ${c.department ? `<span>${c.department}</span>` : ''}
              ${c.phone ? `<span>${c.phone}</span>` : ''}
            </div>
          </div>
          <div class="card-time-info">
            ${c.booked_slot ? `
              <div class="booked-time-badge">
                <span class="bt-date">${c.booked_slot.date}</span>
                <span class="bt-time">${c.booked_slot.time_slot}</span>
              </div>
            ` : (c.status === 'pending' || c.status === 'slots_ready') ? `<div class="waiting-badge">等待选择</div>` : ''}
          </div>
        </div>
        <div class="card-details">
          ${c.resume_path ? `<div class="detail-item">📄 <a href="/api/candidates/${c.id}/resume" target="_blank" class="detail-link">查看简历</a></div>` : ''}
          <div class="detail-item">
            💻 <span class="detail-label">会议号：</span>
            <input type="text" class="detail-input meeting-input" placeholder="输入会议号" value="${c.meeting_link || ''}"
              onchange="App.setMeeting(${c.id}, this.value)" onfocus="this.select()">
            ${c.meeting_link ? `<span class="detail-copy-btn" onclick="App.copyText('${c.meeting_link}')" title="复制">📋</span>` : ''}
          </div>
          ${c.notes ? `<div class="detail-item detail-notes">📝 <span class="detail-label">备注：</span><span class="notes-text">${c.notes}</span></div>` : ''}
        </div>
        <div class="card-actions">
          ${linkUrl ? `
          <a href="${linkUrl}" target="_blank" class="btn btn-outline btn-xs" style="color:#3B82F6;text-decoration:none">🔗 打开预约链接</a>
          <span class="copy-link" onclick="event.stopPropagation();App.copyLink('${linkUrl}', this)">📋 复制</span>
          ` : ''}
          <button class="btn btn-outline btn-xs" onclick="App.showNotesModal(${c.id}, '${(c.notes || '').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\\/g, '\\\\')}')">📝 备注</button>
          ${c.status === 'booked' ? `<button class="btn btn-success btn-xs" onclick="App.complete(${c.id})">✅ 完成面试</button>` : ''}
          ${c.status === 'completed' ? `<button class="btn btn-outline btn-xs" onclick="App.resetStatus(${c.id})">↩ 重置</button>` : ''}
          <button class="btn btn-ghost btn-xs" style="color:#EF4444" onclick="App.deleteCandidate(${c.id})">🗑 删除</button>
        </div>
      </div>
    `;
  },

  // ============== 日历视图 ==============
  renderCalendarView() {
    const now = new Date();
    const today = todayStr();
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(now); d.setDate(d.getDate() + i);
      const str = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const dowInt = d.getDay();
      days.push({ date: str, dow: WEEKDAYS[dowInt], md: `${d.getMonth() + 1}/${d.getDate()}`, isWeekend: dowInt === 0 || dowInt === 6 });
    }

    const booked = {};
    this.candidates.filter(c => c.status === 'booked' && c.booked_slot).forEach(c => {
      booked[`${c.booked_slot.date}_${c.booked_slot.time_slot}`] = c;
    });

    const hasAny = Object.keys(booked).length > 0;
    if (!hasAny) return `<div class="empty-state"><div class="icon">📅</div><p>暂无已预约的面试</p></div>`;

    let html = '<div class="calendar-wrapper"><div class="cal-scroll">';
    // 表头
    html += '<div class="cal-header">';
    html += '<div class="cal-time-header">时间</div>';
    days.forEach(d => {
      html += `<div class="cal-day-header ${d.date === today ? 'cal-today' : ''} ${d.isWeekend ? 'cal-weekend' : ''}">
        <span class="cal-dow">${d.dow}</span><span class="cal-md">${d.md}</span>
        ${d.isWeekend ? '<span class="cal-rest">休息</span>' : ''}
      </div>`;
    });
    html += '</div>';
    // 每行
    TIME_SLOTS.forEach(ts => {
      html += '<div class="cal-row">';
      html += `<div class="cal-time">${ts}</div>`;
      days.forEach(d => {
        const key = `${d.date}_${ts}`;
        const c = booked[key];
        const isPast = d.date < today;
        html += `<div class="cal-cell ${c ? 'cal-cell-booked' : d.isWeekend ? 'cal-cell-weekend' : isPast ? 'cal-cell-past' : 'cal-cell-empty'}">`;
        if (c) {
          html += `<div class="cal-event" title="${c.name || '未知'} · ${c.position || ''}" onclick="App.showCandidateDetail(${c.id})">
            <span class="cal-event-avatar ${c.status}">${(c.name || '?')[0]}</span>
            <span class="cal-event-name">${c.name || '未知'}</span>
          </div>`;
        }
        html += '</div>';
      });
      html += '</div>';
    });
    html += '</div></div>';
    return html;
  },

  // ============== 今日安排视图 ==============
  renderTodayView() {
    const today = todayStr();
    const todayBookings = this.candidates.filter(c =>
      c.status === 'booked' && c.booked_slot && c.booked_slot.date === today
    ).sort((a, b) => a.booked_slot.time_slot.localeCompare(b.booked_slot.time_slot));
    const todayCompleted = this.candidates.filter(c =>
      c.status === 'completed' && c.booked_slot && c.booked_slot.date === today
    ).sort((a, b) => a.booked_slot.time_slot.localeCompare(b.booked_slot.time_slot));

    if (todayBookings.length === 0 && todayCompleted.length === 0) {
      return `<div class="empty-state"><div class="icon">🎉</div><p>今天没有面试安排，好好休息！</p></div>`;
    }

    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();

    let html = '<div class="today-view">';
    html += `<div class="today-header"><h3>📅 ${today}</h3><span class="today-count">${todayBookings.length} 场面试</span></div>`;

    if (todayBookings.length > 0) {
      html += '<div class="timeline">';
      todayBookings.forEach((c) => {
        const [start] = c.booked_slot.time_slot.split('-');
        const startMin = timeToMinutes(start);
        const isPast = startMin + 10 < curMin;
        const isNow = startMin <= curMin && curMin <= startMin + 60;

        html += `<div class="timeline-item ${isPast ? 'timeline-past' : ''} ${isNow ? 'timeline-now' : ''}">
          <div class="timeline-dot ${isPast ? 'dot-done' : isNow ? 'dot-current' : 'dot-upcoming'}"></div>
          <div class="timeline-line"></div>
          <div class="timeline-time"><span class="tl-time">${c.booked_slot.time_slot}</span></div>
          <div class="timeline-content">
            <div class="tl-header">
              <span class="tl-name">${c.name || '未知'}</span>
              <span class="tl-position">${c.position || ''}</span>
              ${c.department ? `<span class="tl-dept">${c.department}</span>` : ''}
            </div>
            <div class="tl-body">
              ${c.meeting_link ? `<div class="tl-meeting">💻 <span class="meeting-link-text">${c.meeting_link}</span> <button class="btn btn-ghost btn-xs" onclick="App.copyText('${c.meeting_link}')">📋</button></div>` : '<span style="color:#94A3B8;font-size:13px">未设置会议号</span>'}
              ${c.phone ? `<span class="tl-phone">📞 ${c.phone}</span>` : ''}
              ${c.resume_path ? `<a href="/api/candidates/${c.id}/resume" target="_blank" class="tl-resume">📄 查看简历</a>` : ''}
            </div>
            <div class="tl-actions">
              ${isPast ? `<span class="badge badge-completed">已完成</span>` : `<button class="btn btn-success btn-xs" onclick="App.complete(${c.id})">✅ 标记完成</button>`}
              <input type="text" class="detail-input tl-meeting-input" placeholder="会议号" value="${c.meeting_link || ''}" onchange="App.setMeeting(${c.id}, this.value)">
            </div>
          </div>
        </div>`;
      });
      html += '</div>';
    }

    if (todayCompleted.length > 0) {
      html += `<div class="today-section"><div class="today-subheader">✅ 今日已完成 (${todayCompleted.length})</div>`;
      todayCompleted.forEach(c => {
        html += `<div class="today-mini-card">
          <span class="tmc-name">${c.name || '未知'}</span>
          <span class="tmc-time">${c.booked_slot?.time_slot || ''}</span>
          <span class="tmc-status">已完成</span>
        </div>`;
      });
      html += '</div>';
    }

    html += '</div>';
    return html;
  },

  // ============== 候选人详情弹窗 ==============
  showCandidateDetail(id) {
    const c = this.candidates.find(x => x.id === id);
    if (!c) return;
    const linkUrl = c.book_token ? `${location.origin}/book?token=${c.book_token}` : '';
    const m = document.createElement('div');
    m.className = 'modal-overlay';
    m.innerHTML = `
      <div class="modal" style="width:400px">
        <div class="modal-hd"><h3>${c.name || '未知'} · ${c.position || ''}</h3><button class="close" onclick="this.closest('.modal-overlay').remove()">✕</button></div>
        <div class="modal-bd">
          <div style="display:grid;gap:10px;font-size:14px">
            <div><span style="color:#94A3B8">部门：</span>${c.department || '未设置'}</div>
            <div><span style="color:#94A3B8">电话：</span>${c.phone || '未填写'}</div>
            <div><span style="color:#94A3B8">状态：</span><span class="badge ${STATUS_CLASS[c.status]}">${STATUS_LABEL[c.status]}</span></div>
            ${c.booked_slot ? `<div><span style="color:#94A3B8">面试时间：</span><strong>${c.booked_slot.date} ${c.booked_slot.time_slot}</strong></div>` : ''}
            ${c.meeting_link ? `<div><span style="color:#94A3B8">会议号：</span>${c.meeting_link}</div>` : ''}
            ${c.notes ? `<div><span style="color:#94A3B8">备注：</span>${c.notes}</div>` : ''}
            ${c.resume_path ? `<div><a href="/api/candidates/${c.id}/resume" target="_blank" class="btn btn-outline btn-xs">📄 查看简历</a></div>` : ''}
            ${linkUrl ? `<div><span style="color:#94A3B8">预约链接：</span><div class="copy-link" onclick="App.copyLink('${linkUrl}', this)">🔗 复制</div></div>` : ''}
          </div>
        </div>
        <div class="modal-ft"><button class="btn btn-outline" onclick="this.closest('.modal-overlay').remove()">关闭</button></div>
      </div>
    `;
    document.body.appendChild(m);
  },

  // ============== 创建招聘岗位（一键生成） ==============
  showAddModal() {
    const m = document.createElement('div');
    m.className = 'modal-overlay';
    m.innerHTML = `
      <div class="modal" style="width:420px">
        <div class="modal-hd"><h3>创建招聘岗位</h3><button class="close" onclick="this.closest('.modal-overlay').remove()">✕</button></div>
        <div class="modal-bd">
          <p style="font-size:14px;color:#475569;text-align:center;padding:10px 0">
            生成一个预约链接，发给应聘者<br>
            由应聘者自行填写所有信息并选择面试时间👇
          </p>
        </div>
        <div class="modal-ft" style="justify-content:center">
          <button class="btn btn-outline" onclick="this.closest('.modal-overlay').remove()">取消</button>
          <button class="btn btn-solid" id="add-btn" style="padding:10px 32px">✨ 生成预约链接</button>
        </div>
      </div>
    `;
    document.body.appendChild(m);
    document.getElementById('add-btn').onclick = async () => {
      const btn = document.getElementById('add-btn');
      btn.disabled = true; btn.textContent = '生成中...';
      try {
        const r = await API.post('/api/candidates', { name: '', position: '', department: '', notes: '' });
        toast('✅ 预约链接已生成！', 'success');
        m.remove();
        await this.load(); this.render();
        // 生成后自动复制链接提示
        setTimeout(() => {
          const card = document.querySelector(`.candidate-card[data-id="${r.id}"]`);
          if (card) {
            const copyBtn = card.querySelector('.copy-link');
            if (copyBtn) {
              copyBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
              copyBtn.style.animation = 'glow-green 1.5s ease-out';
            }
          }
        }, 300);
      } catch (e) { toast(e.message, 'error'); btn.disabled = false; btn.textContent = '✨ 生成预约链接'; }
    };
  },

  // ============== 备注弹窗 ==============
  showNotesModal(id, notes) {
    const m = document.createElement('div');
    m.className = 'modal-overlay';
    m.innerHTML = `
      <div class="modal" style="width:420px">
        <div class="modal-hd"><h3>📝 备注</h3><button class="close" onclick="this.closest('.modal-overlay').remove()">✕</button></div>
        <div class="modal-bd"><textarea id="edit-notes" rows="4" style="width:100%">${notes}</textarea></div>
        <div class="modal-ft">
          <button class="btn btn-outline" onclick="this.closest('.modal-overlay').remove()">取消</button>
          <button class="btn btn-solid" id="notes-save">保存</button>
        </div>
      </div>
    `;
    document.body.appendChild(m);
    document.getElementById('edit-notes').focus();
    document.getElementById('notes-save').onclick = async () => {
      try {
        await API.put(`/api/candidates/${id}`, { notes: document.getElementById('edit-notes').value });
        toast('备注已保存', 'success');
        m.remove();
        await this.load(); this.render();
      } catch (e) { toast(e.message, 'error'); }
    };
  },

  // ============== 会议号 ==============
  async setMeeting(id, link) {
    try { await API.put(`/api/candidates/${id}`, { meeting_link: link }); toast('会议号已保存', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  },

  // ============== 复制 ==============
  copyLink(url, el) { this.copyToClipboard(url, el, '✅ 已复制', '🔗 复制预约链接'); },
  copyText(text) { this.copyToClipboard(text, null); toast('已复制到剪贴板', 'info'); },

  copyToClipboard(text, el, successText, resetText) {
    navigator.clipboard.writeText(text).then(() => {
      if (el) { el.textContent = successText; el.classList.add('copied'); setTimeout(() => { el.textContent = resetText; el.classList.remove('copied'); }, 2000); }
    }).catch(() => {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      if (el) { el.textContent = successText; setTimeout(() => { el.textContent = resetText; }, 2000); }
    });
  },

  // ============== 完成 / 重置 / 删除 ==============
  async complete(id) { if (!confirm('确认该候选人已完成面试？')) return; try { await API.put(`/api/candidates/${id}`, { status: 'completed' }); toast('✅ 已标记完成', 'success'); await this.load(); this.render(); } catch (e) { toast(e.message, 'error'); } },
  async resetStatus(id) { try { await API.put(`/api/candidates/${id}`, { status: 'booked' }); toast('已重置为已预约', 'success'); await this.load(); this.render(); } catch (e) { toast(e.message, 'error'); } },
  async deleteCandidate(id) { if (!confirm('确定永久删除该记录？（不可恢复）')) return; try { await API.del(`/api/candidates/${id}`); toast('🗑️ 已永久删除', 'success'); await this.load(); this.render(); } catch (e) { toast(e.message, 'error'); } },
};

// ==================== 启动 ====================
document.addEventListener('DOMContentLoaded', () => App.init());
