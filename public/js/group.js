(() => {
  const pathParts = window.location.pathname.split('/').filter(Boolean);
  const token = pathParts[1] || '';

  const state = {
    mode: 'receive', // 'receive' | 'return'
    data: null,
    selectedIds: new Set(),
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isEligible(member, mode) {
    if (mode === 'receive') return member.status === 'not_received';
    return member.status === 'holding';
  }

  function disabledReason(member, mode) {
    if (mode === 'receive') {
      if (member.status === 'holding') return 'Đã nhận';
      if (member.status === 'returned') return 'Đã nhận và đã trả';
      return '';
    }
    if (member.status === 'not_received') return 'Chưa nhận đồ';
    if (member.status === 'returned') return mode === 'exchange' ? 'Đã trả đồ' : 'Đã trả';
    return '';
  }

  function statusBadge(status) {
    if (status === 'returned') {
      return `<span class="status-indicator status-returned">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9"></circle>
          <path d="M8.5 12.5l2.3 2.3 4.7-4.8"></path>
        </svg>Đã trả</span>`;
    }
    if (status === 'holding') {
      return `<span class="status-indicator status-holding">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <circle cx="12" cy="12" r="9"></circle>
          <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none"></path>
        </svg>Đang giữ</span>`;
    }
    return `<span class="status-indicator status-not_received">
      <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="12" r="9"></circle>
      </svg>Chưa nhận</span>`;
  }

  function selectAllEligible() {
    state.selectedIds.clear();
    if (!state.data) return;
    for (const m of state.data.members) {
      if (isEligible(m, state.mode)) {
        state.selectedIds.add(m.id);
      }
    }
  }

  function updateSubmitButton() {
    const btn = document.getElementById('btn-submit');
    const count = state.selectedIds.size;
    const hasLeader = Boolean(state.data && (state.data.group.leaderName || '').trim());
    if (state.mode === 'receive') {
      btn.className = 'btn btn-primary btn-receive btn-lg';
      btn.textContent = count > 0 ? `Xác nhận NHẬN (${count} người)` : 'Xác nhận NHẬN đồ';
    } else if (state.mode === 'return') {
      btn.className = 'btn btn-primary btn-success btn-lg';
      btn.textContent = count > 0 ? `Xác nhận TRẢ (${count} người)` : 'Xác nhận TRẢ đồ';
    } else {
      btn.className = 'btn btn-primary btn-exchange btn-lg';
      btn.textContent = count > 0 ? `Xác nhận ĐỔI ĐỒ (${count} người)` : 'Xác nhận ĐỔI ĐỒ';
    }
    btn.disabled = count === 0 || !hasLeader;
  }

  function updateToggleAllButton() {
    const btn = document.getElementById('btn-toggle-all');
    const eligible = state.data
      ? state.data.members.filter((m) => isEligible(m, state.mode))
      : [];
    if (!eligible.length) {
      btn.disabled = true;
      btn.textContent = 'Không còn ai';
      return;
    }
    btn.disabled = false;
    const allSelected = eligible.every((m) => state.selectedIds.has(m.id));
    btn.textContent = allSelected ? 'Bỏ chọn tất cả' : 'Chọn tất cả';
  }

  function renderChecklist() {
    const list = document.getElementById('checklist');
    const title = document.getElementById('checklist-title');
    if (state.mode === 'receive') {
      title.textContent = 'Chọn thành viên nhận đồ';
    } else if (state.mode === 'return') {
      title.textContent = 'Chọn thành viên trả đồ';
    } else {
      title.textContent = 'Chọn thành viên đổi đồ';
    }

    const members = state.data ? state.data.members : [];
    if (!members.length) {
      list.innerHTML =
        '<div style="text-align:center; color: var(--ink-3); padding:16px;">Nhóm chưa có thành viên nào.</div>';
      updateToggleAllButton();
      updateSubmitButton();
      return;
    }

    list.innerHTML = members
      .map((m) => {
        const eligible = isEligible(m, state.mode);
        const checked = eligible && state.selectedIds.has(m.id);
        const reason = disabledReason(m, state.mode);
        const modeClass =
          state.mode === 'return' ? 'is-return' : state.mode === 'exchange' ? 'is-exchange' : '';
        const exchangeMeta =
          state.mode === 'exchange' && m.exchangeCount > 0 ? `Đã đổi đồ (${m.exchangeCount} lần)` : '';
        const subText = reason || exchangeMeta;
        return `
          <label class="check-item ${eligible ? '' : 'disabled'} ${checked ? 'is-checked' : ''} ${modeClass}">
            <input
              type="checkbox"
              data-id="${m.id}"
              ${checked ? 'checked' : ''}
              ${eligible ? '' : 'disabled'}
            >
            <div class="check-info">
              <div class="check-name">${escapeHtml(m.fullName)}</div>
              ${subText ? `<div class="check-reason">${escapeHtml(subText)}</div>` : ''}
            </div>
            ${statusBadge(m.status)}
          </label>
        `;
      })
      .join('');

    updateToggleAllButton();
    updateSubmitButton();
  }

  function renderData(data) {
    state.data = data;
    document.getElementById('loading-box').classList.add('hidden');
    document.getElementById('error-box').classList.add('hidden');
    document.getElementById('app-content').classList.remove('hidden');

    document.getElementById('leader-event-title').textContent = data.eventTitle;
    document.getElementById('leader-group-name').textContent = data.group.name;
    document.title = `${data.group.name} - ${data.eventTitle}`;

    const total = data.members.length;
    const received = data.members.filter((m) => m.status !== 'not_received').length;
    const returned = data.members.filter((m) => m.status === 'returned').length;
    document.getElementById('leader-summary').textContent =
      `${total} người · Đã nhận ${received}/${total} · Đã trả ${returned}/${total}`;

    const noteEl = document.getElementById('leader-items-note');
    if (data.itemsNote) {
      noteEl.textContent = data.itemsNote;
      noteEl.classList.remove('hidden');
    } else {
      noteEl.classList.add('hidden');
    }

    const leaderName = (data.group.leaderName || '').trim();
    document.getElementById('confirmed-by-display').textContent =
      leaderName || 'Chưa đặt trưởng nhóm';

    if (state.mode === 'exchange') {
      state.selectedIds.clear();
    } else {
      selectAllEligible();
    }
    renderChecklist();
  }

  function showFatalError(msg) {
    document.getElementById('loading-box').classList.add('hidden');
    document.getElementById('app-content').classList.add('hidden');
    document.getElementById('error-message').textContent = msg;
    document.getElementById('error-box').classList.remove('hidden');
  }

  function showFeedback(html) {
    document.getElementById('feedback-box').innerHTML = html;
  }

  async function loadGroup() {
    if (!token) {
      showFatalError('Đường dẫn mã QR không hợp lệ.');
      return;
    }
    try {
      const res = await fetch(`/api/public/g/${encodeURIComponent(token)}`);
      const data = await res.json();
      if (!res.ok) {
        showFatalError(data.error || 'Không tìm thấy nhóm.');
        return;
      }
      renderData(data);
    } catch {
      showFatalError('Không thể kết nối máy chủ. Vui lòng thử lại.');
    }
  }

  function switchTab(mode) {
    state.mode = mode;
    const recTab = document.getElementById('tab-receive');
    const retTab = document.getElementById('tab-return');
    const exTab = document.getElementById('tab-exchange');
    recTab.classList.toggle('active', mode === 'receive');
    recTab.setAttribute('aria-selected', mode === 'receive' ? 'true' : 'false');
    retTab.classList.toggle('active', mode === 'return');
    retTab.setAttribute('aria-selected', mode === 'return' ? 'true' : 'false');
    exTab.classList.toggle('active', mode === 'exchange');
    exTab.setAttribute('aria-selected', mode === 'exchange' ? 'true' : 'false');
    if (mode === 'exchange') {
      state.selectedIds.clear();
    } else {
      selectAllEligible();
    }
    renderChecklist();
  }

  document.getElementById('tab-receive').addEventListener('click', () => switchTab('receive'));
  document.getElementById('tab-return').addEventListener('click', () => switchTab('return'));
  document.getElementById('tab-exchange').addEventListener('click', () => switchTab('exchange'));

  document.getElementById('checklist').addEventListener('change', (e) => {
    const input = e.target;
    if (input.type !== 'checkbox') return;
    const id = Number(input.dataset.id);
    if (input.checked) state.selectedIds.add(id);
    else state.selectedIds.delete(id);
    updateToggleAllButton();
    updateSubmitButton();
  });

  document.getElementById('btn-toggle-all').addEventListener('click', () => {
    if (!state.data) return;
    const eligible = state.data.members.filter((m) => isEligible(m, state.mode));
    const allSelected = eligible.every((m) => state.selectedIds.has(m.id));
    if (allSelected) {
      state.selectedIds.clear();
    } else {
      selectAllEligible();
    }
    renderChecklist();
  });

  document.getElementById('btn-submit').addEventListener('click', async () => {
    const leaderName = (state.data?.group?.leaderName || '').trim();
    if (!leaderName) {
      showFeedback('<div class="alert alert-danger">Nhóm chưa có thông tin trưởng nhóm để xác nhận.</div>');
      return;
    }

    const memberIds = Array.from(state.selectedIds);
    if (!memberIds.length) {
      showFeedback('<div class="alert alert-danger">Vui lòng chọn ít nhất 1 thành viên.</div>');
      return;
    }

    const btn = document.getElementById('btn-submit');
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';

    try {
      const res = await fetch(`/api/public/g/${encodeURIComponent(token)}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: state.mode,
          memberIds,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showFeedback(`<div class="alert alert-danger">${escapeHtml(data.error || 'Xác nhận thất bại.')}</div>`);
        updateSubmitButton();
        return;
      }

      const actionLabel =
        state.mode === 'receive' ? 'NHẬN' : state.mode === 'return' ? 'TRẢ' : 'ĐỔI ĐỒ';
      let html = '';
      if (data.done && data.done.length) {
        html += `<div class="alert alert-success">Đã xác nhận <strong>${actionLabel}</strong> thành công cho <strong>${data.done.length}</strong> thành viên.</div>`;
      }
      if (data.skipped && data.skipped.length) {
        html += `<div class="alert alert-warning">Bỏ qua ${data.skipped.length} người: ${data.skipped
          .map((x) => `${escapeHtml(x.fullName || `#${x.id}`)} (${escapeHtml(x.reason)})`)
          .join(', ')}</div>`;
      }
      if (data.rejected && data.rejected.length) {
        html += `<div class="alert alert-danger">Không thể xác nhận ${data.rejected.length} người: ${data.rejected
          .map((x) => `${escapeHtml(x.fullName || `#${x.id}`)} (${escapeHtml(x.reason)})`)
          .join(', ')}</div>`;
      }
      showFeedback(html);
      await loadGroup();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      showFeedback('<div class="alert alert-danger">Lỗi kết nối máy chủ. Vui lòng thử lại.</div>');
      updateSubmitButton();
    }
  });

  loadGroup();
})();
