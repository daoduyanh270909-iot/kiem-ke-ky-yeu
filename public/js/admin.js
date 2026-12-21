(() => {
  const state = {
    groups: [],
    stats: null,
    settings: { eventTitle: 'Kiểm kê đồ kỷ yếu', itemsNote: '' },
    searchQuery: '',
    currentGroupId: null,
    currentGroupDetail: null,
    qrGroup: null,
    searchTimer: null,
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function statusBadge(status) {
    if (status === 'returned') {
      return '<span class="badge badge-returned">Đã trả</span>';
    }
    if (status === 'holding') {
      return '<span class="badge badge-holding">Đang giữ</span>';
    }
    return '<span class="badge badge-not_received">Chưa nhận</span>';
  }

  function formatTime(iso) {
    if (!iso) return '';
    // SQLite CURRENT_TIMESTAMP is UTC "YYYY-MM-DD HH:MM:SS"
    const normalized = iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z';
    const d = new Date(normalized);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  }

  function pct(part, total) {
    if (!total) return 0;
    return Math.round((part / total) * 100);
  }

  function toast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : null;
    if (!res.ok) {
      throw new Error((data && data.error) || `Lỗi ${res.status}`);
    }
    return data;
  }

  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }

  function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
  }

  function renderStats(stats) {
    state.stats = stats;
    document.getElementById('stat-total').textContent = stats.totalMembers;
    document.getElementById('stat-received').textContent = stats.received;
    document.getElementById('stat-holding').textContent = stats.holding;
    document.getElementById('stat-returned').textContent = stats.returned;

    const rPct = pct(stats.received, stats.totalMembers);
    const tPct = pct(stats.returned, stats.totalMembers);
    document.getElementById('prog-receive-label').textContent =
      `${stats.received}/${stats.totalMembers} (${rPct}%)`;
    document.getElementById('prog-receive-bar').style.width = `${rPct}%`;
    document.getElementById('prog-return-label').textContent =
      `${stats.returned}/${stats.totalMembers} (${tPct}%)`;
    document.getElementById('prog-return-bar').style.width = `${tPct}%`;
  }

  function renderGroups(groups) {
    state.groups = groups;
    const container = document.getElementById('groups-container');

    if (!groups.length) {
      if (state.searchQuery) {
        container.innerHTML = `
          <div class="empty-state" style="grid-column: 1 / -1;">
            <h3>Không tìm thấy kết quả</h3>
            <p>Không có nhóm hoặc thành viên nào khớp với "${escapeHtml(state.searchQuery)}".</p>
          </div>`;
      } else {
        container.innerHTML = `
          <div class="empty-state" style="grid-column: 1 / -1;">
            <h3>Chưa có nhóm nào</h3>
            <p>Bấm "+ Thêm nhóm" hoặc "Nhập hàng loạt" để bắt đầu tạo danh sách kiểm kê.</p>
          </div>`;
      }
      return;
    }

    container.innerHTML = groups
      .map((g) => {
        const recPct = pct(g.received, g.total);
        const retPct = pct(g.returned, g.total);
        const leaderText = g.leaderName ? `Trưởng nhóm: ${escapeHtml(g.leaderName)}` : 'Chưa đặt trưởng nhóm';

        let matchesHtml = '';
        if (state.searchQuery && g.matchedMembers && g.matchedMembers.length) {
          matchesHtml = `
            <div class="group-card-matches">
              ${g.matchedMembers
                .map(
                  (m) => `
                <div class="match-item">
                  <span>${escapeHtml(m.fullName)}</span>
                  ${statusBadge(m.status)}
                </div>`
                )
                .join('')}
            </div>`;
        }

        return `
          <article class="group-card">
            <div class="group-card-head">
              <div>
                <div class="group-name">${escapeHtml(g.name)}</div>
                <div class="group-leader">${leaderText}</div>
              </div>
              <span class="group-count-pill">${g.total} người</span>
            </div>
            <div class="group-progress">
              <div>
                <div class="progress-row-head">
                  <span>Nhận đồ</span>
                  <span>${g.received}/${g.total}</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill receive" style="width: ${recPct}%"></div>
                </div>
              </div>
              <div>
                <div class="progress-row-head">
                  <span>Trả đồ</span>
                  <span>${g.returned}/${g.total}</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill return" style="width: ${retPct}%"></div>
                </div>
              </div>
            </div>
            ${matchesHtml}
            <div class="group-card-actions">
              <button class="btn btn-sm" type="button" data-action="qr" data-id="${g.id}">Hiện QR</button>
              <button class="btn btn-sm btn-primary" type="button" data-action="detail" data-id="${g.id}">Chi tiết</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  async function loadSettings() {
    const s = await api('/api/admin/settings');
    state.settings = s;
    document.getElementById('event-title').textContent = s.eventTitle;
    document.title = `${s.eventTitle} - Quản trị`;
  }

  async function refreshDashboard() {
    try {
      const q = state.searchQuery ? `?q=${encodeURIComponent(state.searchQuery)}` : '';
      const [stats, groups] = await Promise.all([
        api('/api/admin/stats'),
        api(`/api/admin/groups${q}`),
      ]);
      renderStats(stats);
      renderGroups(groups);
      const now = new Date().toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      document.getElementById('sync-note').textContent = `Cập nhật lúc ${now} (tự động mỗi 5s)`;
    } catch (err) {
      document.getElementById('sync-note').textContent = `Lỗi cập nhật: ${err.message}`;
    }
  }

  async function showQrModal(groupId) {
    try {
      const detail = await api(`/api/admin/groups/${groupId}`);
      state.qrGroup = detail;
      const qrSrc = `/api/admin/groups/${detail.id}/qr.png?t=${Date.now()}`;

      document.getElementById('qr-modal-title').textContent = `Mã QR - ${detail.name}`;
      document.getElementById('qr-modal-leader').textContent = detail.leaderName
        ? `Trưởng nhóm: ${detail.leaderName}`
        : '';
      document.getElementById('qr-modal-img').src = qrSrc;
      document.getElementById('qr-modal-url').value = detail.publicUrl;
      document.getElementById('btn-qr-open').href = detail.publicUrl;

      document.getElementById('qr-fs-title').textContent = detail.name;
      document.getElementById('qr-fs-sub').textContent = detail.leaderName
        ? `Trưởng nhóm: ${detail.leaderName} — quét mã để xác nhận nhận / trả đồ`
        : 'Trưởng nhóm quét mã để xác nhận nhận / trả đồ';
      document.getElementById('qr-fs-img').src = qrSrc;

      document.getElementById('print-title').textContent = detail.name;
      document.getElementById('print-sub').textContent = detail.leaderName
        ? `${state.settings.eventTitle} • Trưởng nhóm: ${detail.leaderName}`
        : state.settings.eventTitle;
      document.getElementById('print-img').src = qrSrc;
      document.getElementById('print-url').textContent = detail.publicUrl;

      openModal('modal-qr');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function renderDetailModal(detail) {
    state.currentGroupDetail = detail;
    document.getElementById('detail-title').textContent = detail.name;
    document.getElementById('detail-leader-text').textContent = detail.leaderName
      ? `Trưởng nhóm: ${detail.leaderName}`
      : 'Chưa đặt trưởng nhóm';

    const total = detail.members.length;
    const received = detail.members.filter((m) => m.receivedAt).length;
    const returned = detail.members.filter((m) => m.returnedAt).length;
    document.getElementById('detail-summary-text').textContent =
      `Tổng: ${total} • Đã nhận: ${received}/${total} • Đã trả: ${returned}/${total}`;

    const tbody = document.getElementById('detail-members-body');
    if (!detail.members.length) {
      tbody.innerHTML =
        '<tr><td colspan="6" style="text-align:center; color:#6b7280; padding:20px;">Nhóm chưa có thành viên nào.</td></tr>';
      return;
    }

    tbody.innerHTML = detail.members
      .map((m, idx) => {
        const recInfo = m.receivedAt
          ? `${escapeHtml(formatTime(m.receivedAt))}<div class="cell-sub">${escapeHtml(m.receivedBy)} (${m.receivedSource === 'qr' ? 'QR' : 'Admin'})</div>`
          : '<span class="cell-sub">—</span>';

        const retInfo = m.returnedAt
          ? `${escapeHtml(formatTime(m.returnedAt))}<div class="cell-sub">${escapeHtml(m.returnedBy)} (${m.returnedSource === 'qr' ? 'QR' : 'Admin'})</div>`
          : '<span class="cell-sub">—</span>';

        const buttons = [];
        if (m.status === 'not_received') {
          buttons.push(
            `<button class="btn btn-sm btn-primary" type="button" data-maction="receive" data-mid="${m.id}">Đã nhận</button>`
          );
        } else if (m.status === 'holding') {
          buttons.push(
            `<button class="btn btn-sm btn-success" type="button" data-maction="return" data-mid="${m.id}">Đã trả</button>`
          );
        }

        buttons.push(
          `<button class="btn btn-sm" type="button" data-maction="edit" data-mid="${m.id}">Sửa</button>`
        );
        buttons.push(
          `<button class="btn btn-sm btn-danger-outline" type="button" data-maction="delete" data-mid="${m.id}">Xoá</button>`
        );

        return `
          <tr>
            <td>${idx + 1}</td>
            <td><strong>${escapeHtml(m.fullName)}</strong></td>
            <td>${statusBadge(m.status)}</td>
            <td>${recInfo}</td>
            <td>${retInfo}</td>
            <td><div class="cell-actions">${buttons.join('')}</div></td>
          </tr>
        `;
      })
      .join('');
  }

  async function openDetailModal(groupId) {
    state.currentGroupId = groupId;
    try {
      const detail = await api(`/api/admin/groups/${groupId}`);
      renderDetailModal(detail);
      openModal('modal-detail');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function reloadDetail() {
    if (!state.currentGroupId) return;
    const detail = await api(`/api/admin/groups/${state.currentGroupId}`);
    renderDetailModal(detail);
  }

  // Event listeners: close modals
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  function requireNonEmpty(input, message) {
    const val = input.value.trim();
    if (!val) {
      input.setCustomValidity(message);
      input.reportValidity();
      input.focus();
      return null;
    }
    input.setCustomValidity('');
    return val;
  }

  function syncMemberRows() {
    const list = document.getElementById('add-group-members-list');
    const rows = Array.from(list.querySelectorAll('.member-row'));
    rows.forEach((row, idx) => {
      row.querySelector('.member-row-index').textContent = String(idx + 1);
      const input = row.querySelector('.member-row-input');
      input.setAttribute('aria-label', `Thành viên ${idx + 1}`);
      input.placeholder = idx === 0 ? 'VD: Nguyễn Văn A' : `Họ tên thành viên ${idx + 1}`;
      const removeBtn = row.querySelector('.member-row-remove');
      removeBtn.setAttribute('aria-label', `Xoá thành viên ${idx + 1}`);
      removeBtn.disabled = rows.length <= 1;
    });
  }

  function addMemberRow(value = '', shouldFocus = false) {
    const list = document.getElementById('add-group-members-list');
    const row = document.createElement('div');
    row.className = 'member-row';

    const indexEl = document.createElement('span');
    indexEl.className = 'member-row-index';

    const input = document.createElement('input');
    input.className = 'form-control member-row-input';
    input.type = 'text';
    input.required = true;
    input.maxLength = 120;
    input.value = value;

    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn btn-sm btn-danger-outline member-row-remove';
    removeBtn.type = 'button';
    removeBtn.title = 'Xoá dòng này';
    removeBtn.textContent = '×';

    row.append(indexEl, input, removeBtn);
    list.appendChild(row);
    syncMemberRows();

    if (shouldFocus) {
      input.focus();
      input.scrollIntoView({ block: 'nearest' });
    }
  }

  function resetMemberRows() {
    const list = document.getElementById('add-group-members-list');
    list.innerHTML = '';
    addMemberRow('', false);
  }

  document.addEventListener('input', (e) => {
    const target = e.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      target.setCustomValidity('');
    }
  });

  document.getElementById('btn-add-member-row').addEventListener('click', () => {
    addMemberRow('', true);
  });

  document.getElementById('add-group-members-list').addEventListener('click', (e) => {
    const removeBtn = e.target.closest('.member-row-remove');
    if (!removeBtn) return;
    const list = document.getElementById('add-group-members-list');
    const rows = list.querySelectorAll('.member-row');
    if (rows.length <= 1) return;
    removeBtn.closest('.member-row').remove();
    syncMemberRows();
  });

  // Header buttons
  document.getElementById('btn-add-group').addEventListener('click', () => {
    document.getElementById('form-add-group').reset();
    resetMemberRows();
    openModal('modal-add-group');
    document.getElementById('add-group-name').focus();
  });

  document.getElementById('btn-import').addEventListener('click', () => {
    document.getElementById('import-result').innerHTML = '';
    openModal('modal-import');
  });

  document.getElementById('btn-settings').addEventListener('click', async () => {
    try {
      await loadSettings();
      document.getElementById('setting-title').value = state.settings.eventTitle;
      document.getElementById('setting-note').value = state.settings.itemsNote;
      openModal('modal-settings');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Search
  const searchInput = document.getElementById('search-input');
  const searchClear = document.getElementById('search-clear');
  searchInput.addEventListener('input', () => {
    const val = searchInput.value.trim();
    searchClear.classList.toggle('hidden', !val);
    state.searchQuery = val;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(refreshDashboard, 200);
  });
  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    state.searchQuery = '';
    searchClear.classList.add('hidden');
    refreshDashboard();
  });

  // Add group submit
  document.getElementById('form-add-group').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('add-group-name');
    const leaderInput = document.getElementById('add-group-leader');
    const name = requireNonEmpty(nameInput, 'Vui lòng nhập tên nhóm');
    if (name === null) return;
    const leaderName = requireNonEmpty(leaderInput, 'Vui lòng nhập tên trưởng nhóm');
    if (leaderName === null) return;

    const memberInputs = Array.from(
      document.querySelectorAll('#add-group-members-list .member-row-input')
    );
    if (!memberInputs.length) {
      addMemberRow('', true);
      return;
    }

    const members = [];
    for (const input of memberInputs) {
      const val = requireNonEmpty(input, 'Vui lòng nhập họ tên thành viên');
      if (val === null) return;
      members.push(val);
    }

    try {
      await api('/api/admin/groups', {
        method: 'POST',
        body: JSON.stringify({ name, leaderName, members }),
      });
      closeModal('modal-add-group');
      toast(`Đã tạo nhóm "${name}"`, 'success');
      await refreshDashboard();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Bulk import submit
  document.getElementById('form-import').addEventListener('submit', async (e) => {
    e.preventDefault();
    const importInput = document.getElementById('import-text');
    const text = requireNonEmpty(importInput, 'Vui lòng nhập dữ liệu cần thêm');
    if (text === null) return;
    const resultEl = document.getElementById('import-result');
    resultEl.innerHTML = '';

    try {
      const res = await api('/api/admin/import', {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      let html = `<div class="alert alert-success">Đã tạo <strong>${res.groupsCreated}</strong> nhóm mới và <strong>${res.membersCreated}</strong> thành viên.</div>`;
      if (res.skippedLines && res.skippedLines.length) {
        html += `<div class="alert alert-warning">Bỏ qua ${res.skippedLines.length} dòng lỗi: ${res.skippedLines
          .slice(0, 5)
          .map((s) => `dòng ${s.line} (${escapeHtml(s.reason)})`)
          .join(', ')}</div>`;
      }
      resultEl.innerHTML = html;
      toast('Nhập dữ liệu thành công', 'success');
      await refreshDashboard();
    } catch (err) {
      resultEl.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
    }
  });

  // Settings submit
  document.getElementById('form-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const eventTitle = requireNonEmpty(
      document.getElementById('setting-title'),
      'Vui lòng nhập tiêu đề sự kiện'
    );
    if (eventTitle === null) return;
    const itemsNote = document.getElementById('setting-note').value.trim();
    try {
      const updated = await api('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ eventTitle, itemsNote }),
      });
      state.settings = updated;
      document.getElementById('event-title').textContent = updated.eventTitle;
      document.title = `${updated.eventTitle} - Quản trị`;
      closeModal('modal-settings');
      toast('Đã lưu cài đặt', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Group cards actions
  document.getElementById('groups-container').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    if (btn.dataset.action === 'qr') showQrModal(id);
    if (btn.dataset.action === 'detail') openDetailModal(id);
  });

  // QR modal buttons
  document.getElementById('btn-copy-qr-url').addEventListener('click', async () => {
    const url = document.getElementById('qr-modal-url').value;
    try {
      await navigator.clipboard.writeText(url);
      toast('Đã sao chép đường dẫn', 'success');
    } catch {
      const input = document.getElementById('qr-modal-url');
      input.select();
      document.execCommand('copy');
      toast('Đã sao chép đường dẫn', 'success');
    }
  });

  document.getElementById('btn-qr-fullscreen').addEventListener('click', () => {
    document.getElementById('qr-fs-overlay').classList.remove('hidden');
  });

  document.getElementById('btn-qr-fs-close').addEventListener('click', () => {
    document.getElementById('qr-fs-overlay').classList.add('hidden');
  });

  document.getElementById('btn-qr-print').addEventListener('click', () => {
    window.print();
  });

  // Detail modal buttons
  document.getElementById('btn-detail-qr').addEventListener('click', () => {
    if (state.currentGroupId) showQrModal(state.currentGroupId);
  });

  document.getElementById('btn-detail-edit-group').addEventListener('click', () => {
    if (!state.currentGroupDetail) return;
    document.getElementById('edit-group-name').value = state.currentGroupDetail.name;
    document.getElementById('edit-group-leader').value = state.currentGroupDetail.leaderName || '';
    openModal('modal-edit-group');
  });

  document.getElementById('form-edit-group').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.currentGroupId) return;
    const name = requireNonEmpty(
      document.getElementById('edit-group-name'),
      'Vui lòng nhập tên nhóm'
    );
    if (name === null) return;
    const leaderName = requireNonEmpty(
      document.getElementById('edit-group-leader'),
      'Vui lòng nhập tên trưởng nhóm'
    );
    if (leaderName === null) return;
    try {
      await api(`/api/admin/groups/${state.currentGroupId}`, {
        method: 'PUT',
        body: JSON.stringify({ name, leaderName }),
      });
      closeModal('modal-edit-group');
      toast('Đã cập nhật nhóm', 'success');
      await reloadDetail();
      await refreshDashboard();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('btn-detail-rotate').addEventListener('click', async () => {
    if (!state.currentGroupId) return;
    if (!confirm('Đổi mã QR sẽ làm mã QR cũ không còn dùng được nữa. Tiếp tục?')) return;
    try {
      await api(`/api/admin/groups/${state.currentGroupId}/rotate-token`, { method: 'POST' });
      toast('Đã tạo mã QR mới', 'success');
      await reloadDetail();
      await refreshDashboard();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('btn-detail-delete-group').addEventListener('click', async () => {
    if (!state.currentGroupDetail) return;
    const ok = confirm(
      `Xoá nhóm "${state.currentGroupDetail.name}" và toàn bộ thành viên, lịch sử nhận/trả bên trong?`
    );
    if (!ok) return;
    try {
      await api(`/api/admin/groups/${state.currentGroupId}`, { method: 'DELETE' });
      closeModal('modal-detail');
      state.currentGroupId = null;
      state.currentGroupDetail = null;
      toast('Đã xoá nhóm', 'success');
      await refreshDashboard();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('form-add-member').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.currentGroupId) return;
    const input = document.getElementById('detail-new-member');
    const name = requireNonEmpty(input, 'Vui lòng nhập họ tên thành viên');
    if (name === null) return;
    try {
      await api(`/api/admin/groups/${state.currentGroupId}/members`, {
        method: 'POST',
        body: JSON.stringify({ names: [name] }),
      });
      input.value = '';
      toast('Đã thêm thành viên', 'success');
      await reloadDetail();
      await refreshDashboard();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('detail-members-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-maction]');
    if (!btn || !state.currentGroupDetail) return;
    const action = btn.dataset.maction;
    const memberId = Number(btn.dataset.mid);
    const member = state.currentGroupDetail.members.find((m) => m.id === memberId);
    if (!member) return;

    try {
      if (action === 'receive') {
        await api(`/api/admin/members/${memberId}/transactions`, {
          method: 'POST',
          body: JSON.stringify({ type: 'receive', confirmedBy: 'Admin' }),
        });
        toast(`Đã đánh dấu nhận: ${member.fullName}`, 'success');
      } else if (action === 'return') {
        await api(`/api/admin/members/${memberId}/transactions`, {
          method: 'POST',
          body: JSON.stringify({ type: 'return', confirmedBy: 'Admin' }),
        });
        toast(`Đã đánh dấu trả: ${member.fullName}`, 'success');
      } else if (action === 'edit') {
        const nextName = prompt('Sửa họ tên thành viên:', member.fullName);
        if (nextName === null) return;
        const trimmed = nextName.trim();
        if (!trimmed) return toast('Họ tên không được để trống', 'error');
        await api(`/api/admin/members/${memberId}`, {
          method: 'PUT',
          body: JSON.stringify({ fullName: trimmed }),
        });
        toast('Đã cập nhật tên thành viên', 'success');
      } else if (action === 'delete') {
        if (!confirm(`Xoá thành viên "${member.fullName}" khỏi nhóm?`)) return;
        await api(`/api/admin/members/${memberId}`, { method: 'DELETE' });
        toast(`Đã xoá: ${member.fullName}`, 'success');
      }
      await reloadDetail();
      await refreshDashboard();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Init
  resetMemberRows();
  (async () => {
    try {
      await loadSettings();
    } catch (err) {
      toast(err.message, 'error');
    }
    await refreshDashboard();
    setInterval(refreshDashboard, 5000);
  })();
})();
