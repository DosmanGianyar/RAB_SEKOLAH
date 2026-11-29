
// Helper Baca Cookie Client (untuk CSRF Double-Submit Token)
function getCookieValue(name) {
  const prefix = `${name}=`;
  const parts = document.cookie ? document.cookie.split(';') : [];
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i].trim();
    if (item.startsWith(prefix)) {
      try {
        return decodeURIComponent(item.slice(prefix.length));
      } catch {
        return item.slice(prefix.length);
      }
    }
  }
  return '';
}

// Global Fetch Interceptor: Otomatis sisipkan X-CSRF-Token & deteksi sesi berakhir (401)
let lastUserActivityAt = Date.now();
let idleWarningShown = false;
let idleMonitorStarted = false;

(function installSecurityFetchInterceptor() {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function securedFetch(resource, init = {}) {
    const urlStr = typeof resource === 'string' ? resource : (resource && resource.url ? resource.url : '');
    let isSameOriginApi = false;
    try {
      const parsed = new URL(urlStr, window.location.origin);
      isSameOriginApi = parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
    } catch {
      isSameOriginApi = urlStr.startsWith('/api/');
    }

    const method = String((init && init.method) || (resource && resource.method) || 'GET').toUpperCase();
    let finalInit = init ? { ...init } : {};

    if (isSameOriginApi && ['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
      const csrfToken = getCookieValue('csrf_token');
      if (csrfToken) {
        const headers = new Headers(finalInit.headers || (resource instanceof Request ? resource.headers : undefined) || {});
        if (!headers.has('X-CSRF-Token')) {
          headers.set('X-CSRF-Token', csrfToken);
        }
        finalInit.headers = headers;
      }
    }

    if (isSameOriginApi) {
      lastUserActivityAt = Date.now();
      idleWarningShown = false;
    }

    const res = await nativeFetch(resource, finalInit);

    const isAuthPublicEndpoint =
      urlStr.includes('/api/auth/login') ||
      urlStr.includes('/api/auth/verify-2fa') ||
      urlStr.includes('/api/auth/active-user') ||
      urlStr.includes('/api/auth/logout');

    if (isSameOriginApi && !isAuthPublicEndpoint && res.status === 401 && typeof currentUser !== 'undefined' && currentUser) {
      showLoginScreen();
      if (typeof showNotification === 'function') {
        showNotification('Sesi berakhir demi keamanan. Silakan login kembali.', 'warning');
      }
    }
    return res;
  };
})();

// Deteksi Bidang Penanggung Jawab Otomatis berdasarkan Unit Akun
function detectDefaultBidang(unitBagian) {
  const u = String(unitBagian || '').toLowerCase();
  if (u.includes('kurikulum')) return 'KURIKULUM';
  if (u.includes('sarana') || u.includes('sarpras')) return 'SARPRAS';
  if (u.includes('humas')) return 'HUMAS';
  return 'KESISWAAN';
}
window.detectDefaultBidang = detectDefaultBidang;

// ==========================================================================
// E-RAB SEKOLAH - CLIENT LOGIC & MOBILE-FIRST INTERACTION
// FASE 1 & FASE 2: Plafon Anggaran, Dynamic Line Items, & Proposal Submission
// ==========================================================================

let currentUser = null;
let currentPosList = [];
let currentProposals = [];
let activeViewName = 'home';
let homeSnpChart = null;
let homeSerapanChart = null;
let latestSummaryData = null;
let currentProposalFilterTab = 'ALL';
let selectedSnpFilter = 'ALL';
let searchKeyword = '';
let selectedTrafficFilter = 'ALL';
let collapsedGroups = new Set();

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Format Rupiah Helper (Menggunakan Non-Breaking Space \u00A0 agar 'Rp' dan nominal tidak pernah terpisah baris)
function formatRupiah(val) {
  const num = Number(val) || 0;
  return 'Rp\u00A0' + num.toLocaleString('id-ID');
}

// Auto-Format Input Nominal dengan Pemisah Titik Tiap 3 Angka
function formatCurrencyInput(input) {
  if (!input) return;
  const cursorPos = input.selectionStart || 0;
  const originalLength = input.value.length;
  const rawValue = input.value.replace(/\D/g, '');

  if (!rawValue) {
    input.value = '';
    return;
  }

  // Format angka ribuan dengan titik (Standar Indonesia)
  const formatted = rawValue.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  input.value = formatted;

  // Pertahankan posisi kursor pengguna agar nyaman saat mengetik/menghapus
  const newLength = formatted.length;
  const newPos = Math.max(0, cursorPos + (newLength - originalLength));
  if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(newPos, newPos);
  }
}

// Helper untuk membaca nilai numerik murni dari input yang berformat titik
function parseRupiahInput(val) {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (!val) return 0;
  return Number(String(val).replace(/\D/g, '')) || 0;
}

// Otorisasi Penghapusan Khusus: Hanya Analisis SDM, Kepala Sekolah, dan Administrator
function canUserDelete() {
  return currentUser && ['ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role);
}

// Otorisasi Pengelolaan Pagu RKAS: Bendahara, Analisis SDM, Kepala Sekolah, dan Administrator (kecuali tahun arsip untuk non-Admin)
function canUserManagePagu() {
  if (!currentUser || !['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role)) {
    return false;
  }
  if (typeof isViewingArchiveYear === 'function' && isViewingArchiveYear() && currentUser.role !== 'ADMIN') {
    return false;
  }
  return true;
}

// SweetAlert2 Toast Notifikasi Pojok
function getSwalToast() {
  if (typeof Swal === 'undefined') return null;
  return Swal.mixin({
    toast: true,
    position: 'top-end',
    showConfirmButton: false,
    timer: 3500,
    timerProgressBar: true,
    didOpen: (toast) => {
      toast.addEventListener('mouseenter', Swal.stopTimer);
      toast.addEventListener('mouseleave', Swal.resumeTimer);
    }
  });
}

// Dialog Konfirmasi Keamanan Tingkat Tinggi dengan Centang Wajib (Mandatory Checkbox)
async function confirmDeleteWithSecurityCheckbox({ title, itemName, itemType, warningNotes, checkboxLabel }) {
  if (typeof Swal === 'undefined') {
    return { isConfirmed: confirm(`PERINGATAN:\n\nApakah Anda yakin ingin menghapus ${itemType}: "${itemName}"?\n${warningNotes}`) };
  }

  const checkboxId = 'swalSecurityCheckbox_' + Math.floor(Math.random() * 10000);
  const htmlContent = `
    <div style="text-align: left; font-size: 0.88rem; color: #334155; line-height: 1.5;">
      <div style="background: #fef2f2; border: 1.5px solid #fecaca; border-radius: 8px; padding: 12px; margin-bottom: 14px;">
        <div style="font-weight: 800; color: #991b1b; margin-bottom: 4px; display: flex; align-items: center; gap: 6px; font-size: 0.85rem;">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
            <line x1="12" y1="9" x2="12" y2="13"></line>
            <line x1="12" y1="17" x2="12.01" y2="17"></line>
          </svg>
          PERINGATAN OTORISASI KHUSUS
        </div>
        <div style="font-size: 0.8rem; color: #7f1d1d; line-height: 1.45;">
          ${warningNotes}
        </div>
      </div>

      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; margin-bottom: 14px;">
        <span style="color: #64748b; font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px;">${itemType}:</span>
        <div style="font-weight: 800; color: #0f172a; font-size: 0.95rem; margin-top: 3px;">
          ${escapeHtml(itemName)}
        </div>
      </div>

      <!-- Kotak Centang Pengaman Wajib -->
      <div style="background: #ffffff; border: 2px solid #cbd5e1; border-radius: 8px; padding: 12px 14px; user-select: none; transition: border-color 0.2s;" id="wrap_${checkboxId}">
        <label style="display: flex; align-items: flex-start; gap: 10px; cursor: pointer; margin-bottom: 0;">
          <input type="checkbox" id="${checkboxId}" style="width: 19px; height: 19px; margin-top: 2px; accent-color: #dc2626; cursor: pointer;">
          <span style="font-size: 0.82rem; font-weight: 700; color: #0f172a; line-height: 1.4;">
            ${checkboxLabel || 'Saya memahami konsekuensi penghapusan ini dan menyatakan data ini benar-benar akan dihapus permanen dari sistem.'}
          </span>
        </label>
      </div>
    </div>
  `;

  return await Swal.fire({
    title: `<span style="font-weight: 800; font-size: 1.18rem; color: #0f172a;">${title}</span>`,
    html: htmlContent,
    icon: 'warning',
    iconColor: '#dc2626',
    showCancelButton: true,
    confirmButtonColor: '#dc2626',
    cancelButtonColor: '#64748b',
    confirmButtonText: '<i class="ti ti-trash"></i> Ya, Hapus Sekarang',
    cancelButtonText: 'Batal',
    focusCancel: true,
    buttonsStyling: true,
    didOpen: () => {
      const confirmBtn = Swal.getConfirmButton();
      const checkbox = document.getElementById(checkboxId);
      const wrap = document.getElementById('wrap_' + checkboxId);
      
      // Awalnya tombol konfirmasi DISABLED (terkunci)
      confirmBtn.disabled = true;
      confirmBtn.style.opacity = '0.4';
      confirmBtn.style.cursor = 'not-allowed';
      confirmBtn.style.filter = 'grayscale(80%)';

      // Ketika pengguna mencentang, tombol konfirmasi AKTIF
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          confirmBtn.disabled = false;
          confirmBtn.style.opacity = '1';
          confirmBtn.style.cursor = 'pointer';
          confirmBtn.style.filter = 'none';
          if (wrap) wrap.style.borderColor = '#dc2626';
        } else {
          confirmBtn.disabled = true;
          confirmBtn.style.opacity = '0.4';
          confirmBtn.style.cursor = 'not-allowed';
          confirmBtn.style.filter = 'grayscale(80%)';
          if (wrap) wrap.style.borderColor = '#cbd5e1';
        }
      });
    }
  });
}

// Handler Hapus Usulan Pengajuan Kegiatan (Hanya Otoritas Khusus)
async function handleDeleteProposal(id, nama) {
  if (!canUserDelete()) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Akses Ditolak',
        text: 'Hanya akun Analisis SDM, Kepala Sekolah, dan Administrator yang memiliki hak untuk mengarsipkan usulan kegiatan.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Akses Ditolak: Hanya akun Analisis SDM, Kepala Sekolah, dan Administrator yang berhak mengarsipkan usulan.');
    }
    return;
  }

  const namaDisplay = nama || 'usulan ini';
  let alasanHapus = '';

  if (typeof Swal !== 'undefined') {
    const { value: formValues } = await Swal.fire({
      title: 'Arsipkan Usulan Kegiatan?',
      html: `
        <p style="font-size:0.82rem; color:var(--text-muted); margin-bottom:12px;">
          Usulan <strong>"${escapeHtml(namaDisplay)}"</strong> akan dipindahkan ke <strong>Kotak Sampah</strong>. Alokasi pagu anggaran akan otomatis dipulihkan ke kas sekolah. Usulan dapat dipulihkan sewaktu-waktu.
        </p>
        <div style="text-align:left;">
          <label style="font-size:0.75rem; font-weight:700; color:var(--text-main);">Alasan Pengarsipan (Opsional):</label>
          <input id="swalAlasanHapus" class="swal2-input" style="font-size:0.85rem; height:38px; margin:6px 0;" placeholder="Cth: Salah input pos anggaran / kegiatan dibatalkan">
        </div>
      `,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#e11d48',
      cancelButtonColor: '#64748b',
      confirmButtonText: '<i class="ti ti-archive"></i> Ya, Pindahkan ke Arsip',
      cancelButtonText: 'Batal',
      preConfirm: () => {
        return document.getElementById('swalAlasanHapus').value;
      }
    });

    if (formValues === undefined) return;
    alasanHapus = formValues || '';
  } else {
    if (!confirm(`Apakah Anda yakin ingin memindahkan usulan "${namaDisplay}" ke Kotak Sampah?`)) return;
    alasanHapus = prompt('Masukkan alasan pengarsipan (opsional):') || '';
  }

  if (typeof Swal !== 'undefined') {
    Swal.fire({
      title: 'Mengarsipkan Usulan...',
      text: 'Memulihkan pagu anggaran & memperbarui riwayat',
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading()
    });
  }

  try {
    const res = await fetch(`/api/pengajuan/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alasan: alasanHapus })
    });
    const result = await res.json();
    if (result.success) {
      closeDetailModal();
      await loadProposals();
      await loadPosAnggaran();
      await loadSummary();

      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Berhasil Dihapus',
          text: result.message,
          confirmButtonColor: '#059669',
          timer: 3000
        });
      } else {
        alert(`✅ ${result.message}`);
      }
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: 'Gagal Menghapus',
          text: result.message,
          confirmButtonColor: '#059669'
        });
      } else {
        alert(`❌ Gagal menghapus usulan: ${result.message}`);
      }
    }
  } catch (err) {
    console.error('Error saat menghapus proposal:', err);
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Kesalahan Sistem',
        text: 'Terjadi kesalahan jaringan atau server saat menghapus usulan.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Terjadi kesalahan jaringan atau server saat menghapus usulan.');
    }
  }
}

// Handler Hapus Pos Anggaran RKAS (Hanya Otoritas Khusus)
async function handleDeletePosAnggaran(id, nama) {
  if (!canUserDelete()) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Akses Ditolak',
        text: 'Hanya akun Analisis SDM, Kepala Sekolah, dan Administrator yang berhak menghapus pos anggaran.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Akses Ditolak: Hanya akun Analisis SDM, Kepala Sekolah, dan Administrator yang berhak menghapus pos anggaran.');
    }
    return;
  }

  const namaDisplay = nama || 'pos anggaran ini';
  const confirmation = await confirmDeleteWithSecurityCheckbox({
    title: 'Konfirmasi Hapus Pos Anggaran',
    itemType: 'Nama Pos RKAS',
    itemName: namaDisplay,
    warningNotes: 'Menghapus pos anggaran akan menghilangkannya dari buku besar RKAS sekolah. Pos ini hanya dapat dihapus jika tidak ada usulan kegiatan aktif yang sedang berjalan di dalamnya.',
    checkboxLabel: 'Saya telah memeriksa dan menyetujui penghapusan pos anggaran ini secara permanen dari buku besar RKAS.'
  });

  if (!confirmation || !confirmation.isConfirmed) return;

  // Tampilkan loading saat proses penghapusan
  if (typeof Swal !== 'undefined') {
    Swal.fire({
      title: 'Menghapus Pos Anggaran...',
      text: 'Memverifikasi relasi kegiatan & memperbarui buku besar',
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading()
    });
  }

  try {
    const res = await fetch(`/api/pos-anggaran/${id}`, {
      method: 'DELETE'
    });
    const result = await res.json();
    if (result.success) {
      closePosModal();
      await loadPosAnggaran();
      await loadSummary();

      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Berhasil Dihapus',
          text: result.message,
          confirmButtonColor: '#059669',
          timer: 3000
        });
      } else {
        alert(`✅ ${result.message}`);
      }
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: 'Tidak Dapat Dihapus',
          text: result.message,
          confirmButtonColor: '#059669'
        });
      } else {
        alert(`❌ Gagal menghapus pos anggaran: ${result.message}`);
      }
    }
  } catch (err) {
    console.error('Error saat menghapus pos anggaran:', err);
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Kesalahan Sistem',
        text: 'Terjadi kesalahan jaringan atau server saat menghapus pos anggaran.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Terjadi kesalahan jaringan atau server saat menghapus pos anggaran.');
    }
  }
}

window.canUserDelete = canUserDelete;
window.canUserManagePagu = canUserManagePagu;
window.handleDeleteProposal = handleDeleteProposal;
window.handleDeletePosAnggaran = handleDeletePosAnggaran;
window.confirmDeleteWithSecurityCheckbox = confirmDeleteWithSecurityCheckbox;

// --- Rich Text Editor (Summernote Lite dengan Mode HTML <>) ---
function sanitizeRichHtml(html) {
  if (!html) return '';
  let str = String(html);
  // Hapus tag berbahaya & event handler inline
  str = str.replace(/<\s*(script|iframe|object|embed|style|link|meta)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, '');
  str = str.replace(/<\s*(script|iframe|object|embed|link|meta)[^>]*\/?>/gi, '');
  str = str.replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  str = str.replace(/javascript\s*:/gi, '');
  return str;
}

function initRichTextEditors() {
  if (typeof window.$ === 'undefined' || typeof window.$.fn.summernote !== 'function') return;
  document.querySelectorAll('textarea.rich-text-editor').forEach(el => {
    const $el = window.$(el);
    if ($el.next('.note-editor').length) return;
    const minHeight = Number(el.getAttribute('rows')) >= 3 ? 135 : 95;
    $el.summernote({
      placeholder: el.getAttribute('placeholder') || 'Tulis teks atau sisipkan HTML (<>)...',
      tabsize: 2,
      minHeight,
      dialogsInBody: true,
      toolbar: [
        ['style', ['style']],
        ['font', ['bold', 'italic', 'underline', 'strikethrough', 'superscript', 'subscript', 'clear']],
        ['fontname', ['fontname', 'fontsize']],
        ['color', ['color']],
        ['para', ['ul', 'ol', 'paragraph', 'height']],
        ['table', ['table']],
        ['insert', ['link', 'hr']],
        ['view', ['fullscreen', 'codeview', 'help']]
      ],
      callbacks: {
        onChange: function (contents) {
          el.value = contents;
        }
      }
    });
  });
}

function setRichTextValue(id, val) {
  const el = document.getElementById(id);
  if (!el) return;
  const html = val || '';
  el.value = html;
  if (typeof window.$ !== 'undefined' && typeof window.$.fn.summernote === 'function') {
    const $el = window.$(el);
    if ($el.next('.note-editor').length) {
      $el.summernote('code', html);
    }
  }
}

function getRichTextValue(id) {
  const el = document.getElementById(id);
  if (!el) return '';
  let val = el.value || '';
  if (typeof window.$ !== 'undefined' && typeof window.$.fn.summernote === 'function') {
    const $el = window.$(el);
    if ($el.next('.note-editor').length) {
      val = $el.summernote('code') || '';
    }
  }
  const stripped = val.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  if (!stripped && !/<(img|table|hr|ul|ol|li)/i.test(val)) {
    return '';
  }
  el.value = val;
  return val.trim();
}

function syncAllRichTextEditors() {
  document.querySelectorAll('textarea.rich-text-editor').forEach(el => {
    if (el.id) getRichTextValue(el.id);
  });
}

// Initial Load
document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  enableDragToScroll();
  initRichTextEditors();
  loadActiveUser();

  // Inisialisasi baris belanja pertama pada form RAB
  addItemRow({
    kategori: 'Perlengkapan',
    deskripsi: 'Spanduk & Banner Kegiatan',
    volume: 1,
    satuan: 'Paket',
    harga_satuan: 250000
  });
});

/**
 * Memungkinkan pengguna menggeser SEMUA tabel horizontal secara bebas dengan klik-tahan-geser mouse
 * maupun sentuhan jari di HP/tablet secara responsif.
 */
function enableDragToScroll() {
  if (window._globalTableDragScrollInitialized) return;
  window._globalTableDragScrollInitialized = true;

  const SELECTOR = '.table-responsive, .draggable-table-container, .rab-excel-wrapper, .lpj-fixed-wrap, [data-drag-scroll]';
  let activeSlider = null;
  let startX = 0;
  let startScrollLeft = 0;
  let hasDragged = false;

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    // Jangan ganggu klik pada tombol, link, dropdown select, atau input yang sedang difokuskan
    if (e.target.closest('button, a, select, .btn, .aksi-dd, [onclick]')) return;
    const activeEl = document.activeElement;
    if (activeEl && (activeEl === e.target || activeEl.contains(e.target)) && /^(INPUT|TEXTAREA)$/.test(activeEl.tagName)) {
      return;
    }

    let slider = e.target.closest(SELECTOR);
    if (!slider) {
      // Cek juga pembungkus tabel umum dengan overflow-x: auto
      const tbl = e.target.closest('table');
      if (tbl && tbl.parentElement && tbl.parentElement.scrollWidth > tbl.parentElement.clientWidth + 4) {
        slider = tbl.parentElement;
      }
    }
    if (!slider || slider.scrollWidth <= slider.clientWidth + 4) return;

    activeSlider = slider;
    hasDragged = false;
    startX = e.pageX;
    startScrollLeft = slider.scrollLeft;
    slider.classList.add('is-dragging');
  });

  document.addEventListener('mousemove', (e) => {
    if (!activeSlider) return;
    const dx = e.pageX - startX;
    if (!hasDragged && Math.abs(dx) > 5) {
      hasDragged = true;
    }
    if (hasDragged) {
      e.preventDefault();
      activeSlider.scrollLeft = startScrollLeft - dx * 1.4;
    }
  });

  const endDrag = () => {
    if (!activeSlider) return;
    activeSlider.classList.remove('is-dragging');
    if (hasDragged) {
      // Cegah fokus input / klik tak sengaja setelah selesai menggeser tabel
      const suppressClick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      activeSlider.addEventListener('click', suppressClick, { capture: true, once: true });
      setTimeout(() => {
        if (activeSlider) activeSlider.removeEventListener('click', suppressClick, { capture: true });
      }, 60);
    }
    activeSlider = null;
    hasDragged = false;
  };

  document.addEventListener('mouseup', endDrag);
  window.addEventListener('blur', endDrag);
}
window.enableDragToScroll = enableDragToScroll;

function setupEventListeners() {
  // Autentikasi: Form Login, Form 2FA, & Tombol Logout
  const formLogin = document.getElementById('formLogin');
  if (formLogin) {
    formLogin.addEventListener('submit', handleLoginSubmit);
  }

  const formLogin2fa = document.getElementById('formLogin2fa');
  if (formLogin2fa) {
    formLogin2fa.addEventListener('submit', handle2faVerifySubmit);
  }

  const btnTogglePassword = document.getElementById('btnTogglePassword');
  if (btnTogglePassword) {
    btnTogglePassword.addEventListener('click', togglePasswordVisibility);
  }

  const btnLogout = document.getElementById('btnLogout');
  if (btnLogout) {
    btnLogout.addEventListener('click', handleLogout);
  }

  const btnModalLogout = document.getElementById('btnModalLogout');
  if (btnModalLogout) {
    btnModalLogout.addEventListener('click', () => {
      closeSecurityModal();
      handleLogout();
    });
  }

  // Modal Pusat Keamanan Akun (2FA & Sesi)
  const btnRoleSwitcher = document.getElementById('btnRoleSwitcher');
  if (btnRoleSwitcher) {
    btnRoleSwitcher.addEventListener('click', openSecurityModal);
  }

  // Modal Add Pos Anggaran
  const btnAddPos = document.getElementById('btnAddPos');
  if (btnAddPos) {
    btnAddPos.addEventListener('click', openAddPosModal);
  }
  document.getElementById('btnClosePosModal').addEventListener('click', closePosModal);
  document.getElementById('formPosAnggaran').addEventListener('submit', handleSavePosAnggaran);

  // Form Pengajuan RAB
  document.getElementById('formPengajuanRab').addEventListener('submit', handleSubmitProposal);

  // Form Pencairan Kas (Fase 4)
  const formCairkan = document.getElementById('formPencairanKas');
  if (formCairkan) {
    formCairkan.addEventListener('submit', handlePencairanSubmit);
  }

  // Form Submit LPJ (Fase 5: Halaman Editor & Modal Fallback)
  const formEditorLpj = document.getElementById('formEditorLpj');
  if (formEditorLpj) {
    formEditorLpj.addEventListener('submit', submitLpjFromEditor);
  }
  const formLpj = document.getElementById('formSubmitLpj');
  if (formLpj) {
    formLpj.addEventListener('submit', (e) => {
      e.preventDefault();
      submitLpjFromEditor(e);
    });
  }

  // Close modals on overlay click (kecuali modal dengan data-static-backdrop="true")
  window.addEventListener('click', (e) => {
    if (e.target.classList.contains('modal-overlay') && e.target.dataset.staticBackdrop !== 'true') {
      e.target.classList.remove('active');
    }
  });

  window.addEventListener('hashchange', restoreRouteFromHash);
}

// --- URL Hash & Session Route Persistence (Tetap di halaman terakhir saat Refresh) ---
let isRestoringRoute = false;
function setAppHash(hashVal) {
  if (isRestoringRoute || !hashVal) return;
  const cleanHash = String(hashVal).replace(/^#/, '');
  const target = '#' + cleanHash;
  try {
    sessionStorage.setItem('sidd_last_route', cleanHash);
  } catch (_) {}
  if (window.location.hash !== target) {
    history.replaceState(null, '', target);
  }
}

function restoreRouteFromHash() {
  let rawHash = (window.location.hash || '').replace(/^#/, '').trim();
  if (!rawHash) {
    try {
      rawHash = (sessionStorage.getItem('sidd_last_route') || '').replace(/^#/, '').trim();
      if (rawHash) {
        history.replaceState(null, '', '#' + rawHash);
      }
    } catch (_) {}
  }
  if (!rawHash || rawHash === 'home') {
    switchView('home');
    return;
  }

  const parts = rawHash.split('/');
  const route = parts[0];
  const sub = parts[1];

  isRestoringRoute = true;
  try {
    if (route === 'dashboard') {
      switchView('dashboard');
    } else if (route === 'ajukan') {
      switchView('ajukan');
      if (sub === 'riwayat') {
        switchRabSubTab('riwayat');
      }
    } else if (route === 'riwayat' || route === 'verifikasi') {
      switchView(route);
      if (sub && ['ALL', 'MENUNGGU_REVIEW', 'SIAP_CAIR', 'DICAIRKAN', 'SELESAI'].includes(sub)) {
        filterProposalTab(sub);
      }
    } else if (route === 'laporan') {
      switchView('laporan');
    } else if (route === 'auditlog') {
      switchView('auditlog');
    } else if (route === 'lpj' && sub && !isNaN(Number(sub))) {
      navigateToLpjEditor(Number(sub));
    } else {
      switchView('home');
    }
  } finally {
    isRestoringRoute = false;
  }
}

// --- Sub-Tab Switcher Pengajuan RAB (Form Baru vs Riwayat Proposal) ---
function switchRabSubTab(tabName) {
  const btnForm = document.getElementById('btnSubnavFormRab');
  const btnRiwayat = document.getElementById('btnSubnavRiwayatRab');
  const paneForm = document.getElementById('subTabRabForm');
  const paneRiwayat = document.getElementById('subTabRabRiwayat');

  if (tabName === 'riwayat') {
    if (btnForm) btnForm.classList.remove('active');
    if (btnRiwayat) btnRiwayat.classList.add('active');
    if (paneForm) paneForm.style.display = 'none';
    if (paneRiwayat) paneRiwayat.style.display = 'block';
    loadProposalsList();
    const baseRoute = activeViewName === 'verifikasi' ? 'verifikasi' : 'riwayat';
    setAppHash(`${baseRoute}/${currentProposalFilterTab || 'ALL'}`);
  } else {
    if (btnForm) btnForm.classList.add('active');
    if (btnRiwayat) btnRiwayat.classList.remove('active');
    if (paneForm) paneForm.style.display = 'block';
    if (paneRiwayat) paneRiwayat.style.display = 'none';
    populatePosDropdown();
    calculateGrandTotal();
    const selBidang = document.getElementById('selectBidangKegiatan');
    if (selBidang && currentUser && typeof detectDefaultBidang === 'function') {
      selBidang.value = detectDefaultBidang(currentUser.unit_bagian);
    }
    restoreProposalDraft();
    setAppHash('ajukan/form');
  }
}
window.switchRabSubTab = switchRabSubTab;

// --- 1. View Switching Logic (Mobile & Desktop) ---
function switchView(viewName) {
  activeViewName = viewName;

  // Sembunyikan semua tampilan
  document.querySelectorAll('.app-view').forEach(el => el.classList.remove('active'));

  // Update status tab desktop & logo brand
  document.querySelectorAll('.desktop-tab-btn').forEach(btn => btn.classList.remove('active'));
  const brandLogoEl = document.getElementById('brandLogo');
  if (brandLogoEl) brandLogoEl.classList.remove('active');
  // Update status navbar mobile
  document.querySelectorAll('.mobile-nav-bar .nav-item').forEach(btn => btn.classList.remove('active'));

  if (viewName === 'home') {
    const vHome = document.getElementById('viewHome');
    if (vHome) vHome.classList.add('active');
    if (brandLogoEl) brandLogoEl.classList.add('active');
    const navIndex = document.getElementById('navIndexHome');
    if (navIndex) navIndex.classList.add('active');
    loadSummaryStats();
    if (!currentPosList || currentPosList.length === 0) {
      loadPosAnggaran();
    } else {
      initOrUpdateHomeCharts();
    }
    updateHomeGreeting();
    setAppHash('home');
  } else if (viewName === 'dashboard') {
    const vDash = document.getElementById('viewDashboard');
    if (vDash) vDash.classList.add('active');
    const tabDesk = document.getElementById('tabDeskDashboard');
    if (tabDesk) tabDesk.classList.add('active');
    const navH = document.getElementById('navHome');
    if (navH) navH.classList.add('active');
    loadSummaryStats();
    loadPosAnggaran();
    setAppHash('dashboard');
  } else if (viewName === 'ajukan') {
    const vAjukan = document.getElementById('viewAjukan');
    if (vAjukan) vAjukan.classList.add('active');
    const tabDesk = document.getElementById('tabDeskAjukan');
    if (tabDesk) tabDesk.classList.add('active');
    const navAjukan = document.getElementById('navAjukan');
    if (navAjukan) navAjukan.classList.add('active');
    // Default tampilkan form
    switchRabSubTab('form');
  } else if (viewName === 'riwayat') {
    const vAjukan = document.getElementById('viewAjukan');
    if (vAjukan) vAjukan.classList.add('active');
    const tabDesk = document.getElementById('tabDeskAjukan');
    if (tabDesk) tabDesk.classList.add('active');
    const navAjukan = document.getElementById('navAjukan');
    if (navAjukan) navAjukan.classList.add('active');
    // Beralih ke sub-tab riwayat usulan & tampilkan semua usulan secara default
    switchRabSubTab('riwayat');
    filterProposalTab('ALL');
  } else if (viewName === 'verifikasi') {
    const vAjukan = document.getElementById('viewAjukan');
    if (vAjukan) vAjukan.classList.add('active');
    const tabVerif = document.getElementById('tabDeskVerifikasi');
    if (tabVerif) tabVerif.classList.add('active');
    const navVerif = document.getElementById('navVerifikasi');
    if (navVerif) navVerif.classList.add('active');
    // Beralih ke sub-tab riwayat usulan & tampilkan semua usulan secara default
    switchRabSubTab('riwayat');
    filterProposalTab('ALL');
  } else if (viewName === 'laporan') {
    const vLap = document.getElementById('viewLaporan');
    if (vLap) vLap.classList.add('active');
    const tabDesk = document.getElementById('tabDeskLaporan');
    if (tabDesk) tabDesk.classList.add('active');
    const navLaporan = document.getElementById('navLaporan');
    if (navLaporan) navLaporan.classList.add('active');
    loadProposalsList().then(() => renderLpjView());
    setAppHash('laporan');
  } else if (viewName === 'formLpj') {
    const viewLpj = document.getElementById('viewFormLpj');
    if (viewLpj) viewLpj.classList.add('active');
  } else if (viewName === 'auditlog') {
    if (!currentUser || !['ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role)) {
      showToast('Akses Ditolak: Halaman log audit hanya dapat diakses oleh Analisis SDM, Kepala Sekolah, dan Administrator.', 'warning');
      switchView('dashboard');
      return;
    }
    const vAudit = document.getElementById('viewAuditLog');
    if (vAudit) vAudit.classList.add('active');
    loadAuditLogsList();
    setAppHash('auditlog');
  }

  // Scroll to top saat berpindah tampilan
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// --- 2. User & Authentication Management ---

async function loadActiveUser() {
  try {
    const res = await fetch('/api/auth/active-user');
    if (!res.ok) {
      showLoginScreen();
      return;
    }
    const data = await res.json();
    if (data.success && data.user) {
      showAuthenticatedApp(data.user);
    } else {
      showLoginScreen();
    }
  } catch (err) {
    console.error('Error fetching active user:', err);
    showLoginScreen();
  }
}

function showLoginScreen() {
  currentUser = null;
  pending2faChallengeToken = null;
  is2faRecoveryMode = false;
  activeGlobalTahunAjaran = '';
  const loginScreen = document.getElementById('appLoginScreen');
  const appShell = document.getElementById('appAuthenticatedShell');
  if (loginScreen) loginScreen.style.display = 'flex';
  if (appShell) appShell.style.display = 'none';

  const formLogin = document.getElementById('formLogin');
  const form2fa = document.getElementById('formLogin2fa');
  if (formLogin) formLogin.style.display = 'block';
  if (form2fa) form2fa.style.display = 'none';

  // Sembunyikan alert saat membuka login
  const alertBox = document.getElementById('loginAlertBox');
  if (alertBox) alertBox.style.display = 'none';
}

async function showAuthenticatedApp(user) {
  currentUser = user;
  lastUserActivityAt = Date.now();
  idleWarningShown = false;
  startIdleSecurityMonitor();

  const loginScreen = document.getElementById('appLoginScreen');
  const appShell = document.getElementById('appAuthenticatedShell');

  renderUserHeader(currentUser);
  await loadTahunAjaranOptions();
  restoreRouteFromHash();

  if (loginScreen) loginScreen.style.display = 'none';
  if (appShell) appShell.style.display = 'block';

  loadSummaryStats();
  if (currentUser && currentUser.must_change_password) {
    openModalGantiPassword(true);
  }
}

function updateRolePermissionsUI(user) {
  const canManagePagu = user && ['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(user.role);
  const canSyncRkas = user && ['ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(user.role);
  const btnAddPos = document.getElementById('btnAddPos');
  if (btnAddPos) {
    btnAddPos.style.display = canManagePagu ? 'inline-flex' : 'none';
  }
  const btnSyncRkasEl = document.getElementById('btnSyncRkas');
  if (btnSyncRkasEl) {
    btnSyncRkasEl.style.display = canSyncRkas ? 'inline-flex' : 'none';
  }
  const canImportPagu = canManagePagu;
  const paguWrap = document.getElementById('paguManageDropdownWrap');
  if (paguWrap) paguWrap.style.display = canImportPagu ? 'inline-block' : 'none';
  const btnTmplPagu = document.getElementById('btnDownloadTemplatePagu');
  if (btnTmplPagu) btnTmplPagu.style.display = canImportPagu ? 'flex' : 'none';
  const btnUpPagu = document.getElementById('btnUploadPaguExcel');
  if (btnUpPagu) btnUpPagu.style.display = canImportPagu ? 'flex' : 'none';

  const adminDropWrap = document.getElementById('adminSettingsDropdownWrap');
  if (adminDropWrap) adminDropWrap.style.display = canImportPagu ? 'inline-block' : 'none';

  // Hak Akses Manajemen Akun Guru & Kontrol Sandi (Khusus Analisis SDM & Kepsek & Admin)
  const canManageGuru = user && ['ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(user.role);
  const pillCountAkunGuru = document.getElementById('pillCountAkunGuru');
  if (pillCountAkunGuru) {
    pillCountAkunGuru.style.display = canManageGuru ? 'inline-flex' : 'none';
  }
  const containerActionsSdm = document.getElementById('containerActionsSdm');
  if (containerActionsSdm) {
    containerActionsSdm.style.display = canManageGuru ? 'flex' : 'none';
  }
  const btnTambahAkunGuru = document.getElementById('btnTambahAkunGuru');
  if (btnTambahAkunGuru) {
    btnTambahAkunGuru.style.display = canManageGuru ? 'inline-flex' : 'none';
  }
  const btnKelolaAkunGuru = document.getElementById('btnKelolaAkunGuru');
  if (btnKelolaAkunGuru) {
    btnKelolaAkunGuru.style.display = canManageGuru ? 'inline-flex' : 'none';
  }

  // Hak Akses Buku Kas Umum (BKU): Khusus Bendahara, Analisis SDM, Kepsek, Admin (Guru tidak melihat arus kas sekolah)
  const canViewBku = user && ['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(user.role);
  const btnHomeBku = document.getElementById('btnHomeBku');
  if (btnHomeBku) btnHomeBku.style.display = canViewBku ? 'inline-flex' : 'none';
  const btnLaporanBku = document.getElementById('btnLaporanBku');
  if (btnLaporanBku) btnLaporanBku.style.display = canViewBku ? 'inline-flex' : 'none';

  // Hak Akses Log Aktivitas & Audit Pengawasan (Khusus Analisis SDM & Kepsek & Admin)
  const canViewAudit = user && ['ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(user.role);
  const btnDashboardAudit = document.getElementById('btnDashboardAuditLog');
  if (btnDashboardAudit) {
    btnDashboardAudit.style.display = canViewAudit ? 'inline-flex' : 'none';
  }
  const btnHeroAudit = document.getElementById('btnHeroAuditLog');
  if (btnHeroAudit) {
    btnHeroAudit.style.display = canViewAudit ? 'inline-flex' : 'none';
  }

  if (canManageGuru) {
    loadGuruStats();
  }
  if (typeof applyTahunAjaranUIState === 'function') {
    applyTahunAjaranUIState();
  }
}

// --- Manajemen Akun Guru, Reset Kata Sandi, & Ganti Sandi Mandiri ---

async function loadGuruStats() {
  try {
    const res = await fetch('/api/users/stats');
    if (!res.ok) return;
    const data = await res.json();
    if (data.success && data.stats) {
      const elText = document.getElementById('textCountAkunGuru');
      if (elText) elText.textContent = `${data.stats.totalGuru} Terdaftar`;
      const elModalTotal = document.getElementById('modalTotalGuruText');
      if (elModalTotal) elModalTotal.textContent = `${data.stats.totalGuru} Guru Terdaftar`;
    }
  } catch (err) {
    console.error('Error loading guru stats:', err);
  }
}

function openModalTambahGuru() {
  const form = document.getElementById('formTambahGuru');
  if (form) form.reset();
  const inputPass = document.getElementById('inputGuruPassword');
  if (inputPass) {
    inputPass.value = 'Dosman2026';
    inputPass.type = 'text';
    const icon = inputPass.parentElement ? inputPass.parentElement.querySelector('.btn-toggle-password i') : null;
    if (icon) icon.className = 'ti ti-eye-off';
  }
  const modal = document.getElementById('modalTambahGuru');
  if (modal) modal.classList.add('active');
}
window.openModalTambahGuru = openModalTambahGuru;

function closeModalTambahGuru() {
  const modal = document.getElementById('modalTambahGuru');
  if (modal) modal.classList.remove('active');
}
window.closeModalTambahGuru = closeModalTambahGuru;

function isiPasswordDefaultGuru() {
  const inputPass = document.getElementById('inputGuruPassword');
  if (inputPass) {
    inputPass.value = 'Dosman2026';
    inputPass.type = 'text';
  }
}
window.isiPasswordDefaultGuru = isiPasswordDefaultGuru;

function generateRandomGuruPassword() {
  const digits = Math.floor(1000 + Math.random() * 9000);
  const syms = ['#', '@', '!'];
  const sym = syms[Math.floor(Math.random() * syms.length)];
  const pass = `Dosman${sym}${digits}`;
  const inputPass = document.getElementById('inputGuruPassword');
  if (inputPass) {
    inputPass.value = pass;
    inputPass.type = 'text';
    const icon = inputPass.parentElement ? inputPass.parentElement.querySelector('.btn-toggle-password i') : null;
    if (icon) icon.className = 'ti ti-eye-off';
  }
}
window.generateRandomGuruPassword = generateRandomGuruPassword;

async function handleSimpanGuruBaru(e) {
  if (e) e.preventDefault();
  const nama = document.getElementById('inputGuruNama').value.trim();
  const nip = document.getElementById('inputGuruNip').value.trim();
  const unit = document.getElementById('inputGuruUnit').value.trim();
  const email = document.getElementById('inputGuruEmail').value.trim();
  const password = document.getElementById('inputGuruPassword').value.trim() || 'Dosman2026';

  const btnSubmit = document.getElementById('btnSubmitGuru');
  if (btnSubmit) {
    btnSubmit.disabled = true;
    btnSubmit.innerHTML = '<i class="ti ti-loader spin-icon"></i> Menyimpan...';
  }

  try {
    const res = await fetch('/api/users/guru', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nama_lengkap: nama,
        nip,
        unit_bagian: unit,
        email,
        password
      })
    });
    const data = await res.json();
    if (data.success) {
      closeModalTambahGuru();
      loadGuruStats();
      const credsText = `Akun si-DD SMAN 1 Gianyar\nNama: ${data.user.nama_lengkap}\nUsername/Email: ${data.user.email}\nKata Sandi: ${password}`;

      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Akun Guru Berhasil Didaftarkan!',
          html: `
            <div style="text-align: left; background: #f8fafc; padding: 14px; border-radius: 8px; border: 1.5px solid #cbd5e1; font-size: 0.85rem; line-height: 1.65;">
              <div style="margin-bottom: 5px;"><strong>Nama Lengkap:</strong> ${escapeHtml(data.user.nama_lengkap)}</div>
              <div style="margin-bottom: 5px;"><strong>Unit / Mapel:</strong> ${escapeHtml(data.user.unit_bagian)}</div>
              ${data.user.nip ? `<div style="margin-bottom: 5px;"><strong>NIP:</strong> ${escapeHtml(data.user.nip)}</div>` : ''}
              <div style="margin-bottom: 5px;"><strong>Username / Email Login:</strong> <code style="background:#e0f2fe; color:#0369a1; padding:2px 7px; border-radius:4px; font-weight:700;">${escapeHtml(data.user.email)}</code></div>
              <div><strong>Kata Sandi ${password === 'Dosman2026' ? '(Default)' : ''}:</strong> <code style="background:#ecfdf5; color:#047857; padding:2px 7px; border-radius:4px; font-weight:800; font-size:0.95rem;">${escapeHtml(password)}</code></div>
            </div>
            <p style="font-size: 0.78rem; color: #64748b; margin-top: 10px;">
              ${password === 'Dosman2026'
                ? 'Akun aktif dengan kata sandi default <strong>Dosman2026</strong>. Guru akan diarahkan mengganti sandi saat login pertama.'
                : 'Akun telah aktif. Bagikan username dan kata sandi di atas kepada guru bersangkutan.'}
            </p>
          `,
          confirmButtonText: '<i class="ti ti-copy"></i> Salin Info &amp; Selesai',
          confirmButtonColor: '#059669'
        }).then(() => {
          navigator.clipboard?.writeText(credsText).then(() => {
            showNotification('Username & kata sandi guru berhasil disalin ke clipboard.');
          }).catch(() => {});
        });
      } else {
        alert(`${data.message}\nUsername: ${data.user.email}\nPassword: ${password}`);
      }
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({ icon: 'error', title: 'Gagal Mendaftarkan Akun', text: data.message });
      } else {
        alert(data.message);
      }
    }
  } catch (err) {
    console.error('Error create guru:', err);
    alert('Terjadi kesalahan koneksi saat mendaftarkan akun guru.');
  } finally {
    if (btnSubmit) {
      btnSubmit.disabled = false;
      btnSubmit.innerHTML = '<i class="ti ti-check"></i> Simpan &amp; Aktifkan Akun';
    }
  }
}
window.handleSimpanGuruBaru = handleSimpanGuruBaru;

// --- Kelola Penandatangan Dokumen ---
async function openModalPenandatangan() {
  const modal = document.getElementById('modalPenandatangan');
  if (modal) modal.classList.add('active');
  const box = document.getElementById('penandatanganContainer');
  if (!box) return;
  box.innerHTML = '<div style="text-align:center; padding:20px; color: var(--text-muted);">Memuat...</div>';
  try {
    const res = await fetch('/api/penandatangan');
    const data = await res.json();
    if (!data.success) throw new Error(data.message);
    box.innerHTML = data.data.map(r => `
      <div style="border:1px solid var(--border, #e2e8f0); border-radius:10px; padding:10px 12px; background:#fff;">
        <div style="display:grid; grid-template-columns: 1.2fr 1.4fr 1fr auto; gap:8px; align-items:end;">
          <div><label class="form-label" style="font-size:0.72rem;">Jabatan</label>
            <input type="text" class="form-input" id="sgJabatan_${r.kode}" value="${escapeHtml(r.jabatan)}"></div>
          <div><label class="form-label" style="font-size:0.72rem;">Nama Lengkap &amp; Gelar</label>
            <input type="text" class="form-input" id="sgNama_${r.kode}" value="${escapeHtml(r.nama)}"></div>
          <div><label class="form-label" style="font-size:0.72rem;">NIP</label>
            <input type="text" class="form-input" id="sgNip_${r.kode}" value="${escapeHtml(r.nip || '')}" placeholder="kosongkan jika tidak ada"></div>
          <button type="button" class="btn btn-success btn-sm" onclick="simpanPenandatangan('${r.kode}', this)"><i class="ti ti-device-floppy"></i> Simpan</button>
        </div>
      </div>`).join('');
  } catch (err) {
    box.innerHTML = '<div style="color:#b91c1c; padding:12px;">Gagal memuat: ' + escapeHtml(err.message) + '</div>';
  }
}
window.openModalPenandatangan = openModalPenandatangan;

function closeModalPenandatangan() {
  const modal = document.getElementById('modalPenandatangan');
  if (modal) modal.classList.remove('active');
}
window.closeModalPenandatangan = closeModalPenandatangan;

async function simpanPenandatangan(kode, btn) {
  const payload = {
    jabatan: document.getElementById('sgJabatan_' + kode).value.trim(),
    nama: document.getElementById('sgNama_' + kode).value.trim(),
    nip: document.getElementById('sgNip_' + kode).value.trim()
  };
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/penandatangan/' + kode, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.success) {
      if (typeof showNotification === 'function') showNotification('Penandatangan berhasil disimpan.');
      else alert('Tersimpan.');
    } else {
      alert(data.message || 'Gagal menyimpan.');
    }
  } catch (err) {
    alert('Kesalahan jaringan: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}
window.simpanPenandatangan = simpanPenandatangan;

// --- Dropdown Aksi (menu fixed agar tidak terpotong tabel) ---
function closeAksiMenus() {
  document.querySelectorAll('.aksi-dd-menu.open').forEach(m => {
    m.classList.remove('open');
    // kembalikan menu ke baris asalnya (jika masih ada di DOM)
    if (m._home && m._home.isConnected) m._home.appendChild(m);
    else m.remove();
  });
}
window.closeAksiMenus = closeAksiMenus;

function toggleAksiMenu(event, btn) {
  event.stopPropagation();
  const menu = btn.parentElement.querySelector('.aksi-dd-menu');
  if (!menu) return;
  menu._home = btn.parentElement;
  const wasOpen = menu.classList.contains('open');
  closeAksiMenus();
  if (wasOpen) return;
  // Pindahkan ke <body> agar lepas dari stacking context tabel/kartu (z-index selalu paling atas)
  document.body.appendChild(menu);
  menu.classList.add('open');
  const r = btn.getBoundingClientRect();
  const mh = menu.offsetHeight;
  const mw = menu.offsetWidth;
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  let left = r.right - mw;
  if (left < 8) left = 8;
  menu.style.top = top + 'px';
  menu.style.left = left + 'px';
}
window.toggleAksiMenu = toggleAksiMenu;
document.addEventListener('click', closeAksiMenus);
window.addEventListener('scroll', closeAksiMenus, true);
window.addEventListener('resize', closeAksiMenus);

function openModalDaftarGuru() {
  const modal = document.getElementById('modalKelolaGuru');
  if (modal) modal.classList.add('active');
  loadDaftarGuru();
}
window.openModalDaftarGuru = openModalDaftarGuru;

function closeModalDaftarGuru() {
  const modal = document.getElementById('modalKelolaGuru');
  if (modal) modal.classList.remove('active');
}
window.closeModalDaftarGuru = closeModalDaftarGuru;

async function loadDaftarGuru() {
  const container = document.getElementById('daftarGuruContainer');
  if (!container) return;
  container.innerHTML = '<div style="text-align:center; padding: 25px; color: var(--text-muted);"><i class="ti ti-loader spin-icon" style="font-size: 1.4rem;"></i> Memuat daftar guru...</div>';

  try {
    const res = await fetch('/api/users/guru');
    const data = await res.json();
    if (data.success && data.users) {
      const elModalTotal = document.getElementById('modalTotalGuruText');
      if (elModalTotal) elModalTotal.textContent = `${data.users.length} Guru Terdaftar`;

      if (data.users.length === 0) {
        container.innerHTML = '<div style="text-align:center; padding: 30px; color: var(--text-muted);">Belum ada akun guru terdaftar. Klik tombol Tambah Guru Baru di atas.</div>';
        return;
      }

      container.innerHTML = '';
      data.users.forEach(u => {
        const isLocked = Boolean(u.locked_until && Date.parse(u.locked_until) > Date.now());
        const safeNameAttr = escapeHtml(u.nama_lengkap).replace(/'/g, "\\'");
        const safeEmailAttr = escapeHtml(u.email).replace(/'/g, "\\'");
        const card = document.createElement('div');
        card.className = 'guru-item-card';
        card.innerHTML = `
          <div class="guru-item-left">
            <div class="guru-avatar-circle">${escapeHtml(u.nama_lengkap.charAt(0))}</div>
            <div class="guru-info-wrap">
              <div class="guru-name-title">
                ${escapeHtml(u.nama_lengkap)}
                ${u.totp_enabled ? '<span class="badge bg-green-lt" style="font-size:0.65rem; margin-left:6px;"><i class="ti ti-shield-check"></i> 2FA</span>' : ''}
                ${isLocked ? '<span class="badge bg-red-lt" style="font-size:0.65rem; margin-left:6px;"><i class="ti ti-lock"></i> Terkunci</span>' : ''}
              </div>
              <div class="guru-meta-sub">
                <span>📧 <code>${escapeHtml(u.email)}</code></span>
                ${u.nip ? `<span>• NIP: ${escapeHtml(u.nip)}</span>` : ''}
                <span>• ${escapeHtml(u.unit_bagian)}</span>
              </div>
            </div>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
            ${isLocked ? `
              <button type="button" class="btn btn-sm btn-warning" onclick="handleUnlockGuru(${u.id}, '${safeNameAttr}')" title="Buka kunci akun akibat gagal login">
                <i class="ti ti-lock-open"></i> Buka Kunci
              </button>
            ` : ''}
            ${u.totp_enabled ? `
              <button type="button" class="btn btn-sm btn-outline-danger" onclick="handleReset2faGuru(${u.id}, '${safeNameAttr}')" title="Nonaktifkan 2FA jika perangkat Authenticator hilang">
                <i class="ti ti-shield-off"></i> Reset 2FA
              </button>
            ` : ''}
            <button type="button" class="btn-reset-sandi" onclick="handleResetPasswordGuru(${u.id}, '${safeNameAttr}', '${safeEmailAttr}')" title="Reset kata sandi akun guru ke default (Dosman2026)">
              <i class="ti ti-key"></i> Reset Sandi
            </button>
          </div>
        `;
        container.appendChild(card);
      });
    } else {
      container.innerHTML = `<div style="color:var(--rose); padding: 15px;">${data.message || 'Gagal memuat data guru.'}</div>`;
    }
  } catch (err) {
    console.error('Error fetching guru list:', err);
    container.innerHTML = '<div style="color:var(--rose); padding: 15px;">Terjadi kesalahan jaringan saat memuat data guru.</div>';
  }
}
window.loadDaftarGuru = loadDaftarGuru;

async function handleResetPasswordGuru(id, nama, email) {
  if (typeof Swal === 'undefined') {
    const ok = confirm(`Reset kata sandi ${nama} ke "Dosman2026"?`);
    if (ok) {
      const res = await fetch(`/api/users/${id}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: 'Dosman2026' })
      });
      const data = await res.json();
      alert(data.message);
      loadDaftarGuru();
    }
    return;
  }

  Swal.fire({
    title: 'Reset Kata Sandi Guru?',
    html: `
      <div style="font-size: 0.85rem; color: #475569; text-align: left; line-height: 1.5; margin-bottom: 12px;">
        Anda akan mereset kata sandi akun untuk:
        <div style="font-weight: 700; color: #0f172a; margin-top: 4px;">${escapeHtml(nama)}</div>
        <div style="color: #64748b;">${escapeHtml(email)}</div>
      </div>
      <p style="font-size: 0.8rem; color: #64748b; margin-bottom: 6px; text-align: left;">
        Kata sandi akan otomatis direset kembali ke standar default sekolah:
      </p>
      <div style="background: #f1f5f9; padding: 10px; border-radius: 6px; font-weight: 800; font-family: monospace; font-size: 1.15rem; color: #0f172a; border: 1px solid #cbd5e1; margin-bottom: 8px;">
        Dosman2026
      </div>
    `,
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#d97706',
    cancelButtonColor: '#94a3b8',
    confirmButtonText: '<i class="ti ti-check"></i> Ya, Reset ke Dosman2026',
    cancelButtonText: 'Batal'
  }).then(async (result) => {
    if (result.isConfirmed) {
      try {
        const res = await fetch(`/api/users/${id}/reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ newPassword: 'Dosman2026' })
        });
        const data = await res.json();
        if (data.success) {
          Swal.fire({
            icon: 'success',
            title: 'Kata Sandi Direset!',
            html: `
              <p style="font-size: 0.85rem; color: #334155;">Kata sandi akun <strong>${escapeHtml(nama)}</strong> berhasil direset ke:</p>
              <div style="background: #ecfdf5; color: #047857; padding: 10px; border-radius: 6px; font-weight: bold; font-family: monospace; font-size: 1.1rem; border: 1px solid #a7f3d0; margin: 8px 0;">
                Dosman2026
              </div>
              <p style="font-size: 0.75rem; color: #64748b;">Silakan sampaikan kepada guru bersangkutan.</p>
            `,
            confirmButtonColor: '#059669'
          });
          loadDaftarGuru();
        } else {
          Swal.fire({ icon: 'error', title: 'Gagal Mereset', text: data.message });
        }
      } catch (err) {
        Swal.fire({ icon: 'error', title: 'Kesalahan Sistem', text: 'Terjadi gangguan saat mereset kata sandi.' });
      }
    }
  });
}
window.handleResetPasswordGuru = handleResetPasswordGuru;

async function handleUnlockGuru(id, nama) {
  try {
    const res = await fetch(`/api/users/${id}/unlock`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showNotification(data.message || `Kunci akun ${nama} dibuka.`);
      loadDaftarGuru();
    } else {
      alert(data.message || 'Gagal membuka kunci akun.');
    }
  } catch {
    alert('Terjadi kesalahan jaringan.');
  }
}
window.handleUnlockGuru = handleUnlockGuru;

async function handleReset2faGuru(id, nama) {
  const ok = typeof Swal !== 'undefined'
    ? (await Swal.fire({
        title: 'Reset 2FA Guru?',
        text: `Nonaktifkan paksa 2FA untuk akun ${nama}? Gunakan fitur ini hanya jika HP/Authenticator guru hilang.`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#dc2626',
        confirmButtonText: 'Ya, Reset 2FA',
        cancelButtonText: 'Batal'
      })).isConfirmed
    : confirm(`Nonaktifkan paksa 2FA untuk akun ${nama}?`);
  if (!ok) return;

  try {
    const res = await fetch(`/api/users/${id}/reset-2fa`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showNotification(data.message || `2FA akun ${nama} telah direset.`);
      loadDaftarGuru();
    } else {
      alert(data.message || 'Gagal mereset 2FA.');
    }
  } catch {
    alert('Terjadi kesalahan jaringan.');
  }
}
window.handleReset2faGuru = handleReset2faGuru;

// --- Ganti Kata Sandi Pribadi (Semua Akun) ---

function updatePasswordStrengthUI(pw) {
  const meter = document.getElementById('passwordStrengthMeter');
  const text = document.getElementById('passwordStrengthText');
  if (!meter || !text) return;

  const val = String(pw || '');
  if (!val) {
    meter.style.width = '0%';
    meter.style.background = '#e2e8f0';
    text.textContent = '';
    return;
  }

  let score = 0;
  if (val.length >= 8) score++;
  if (val.length >= 12) score++;
  if (/[A-Z]/.test(val)) score++;
  if (/[a-z]/.test(val)) score++;
  if (/[0-9]/.test(val)) score++;
  if (/[^A-Za-z0-9]/.test(val)) score++;

  if (val.length < 8 || !/[A-Z]/.test(val) || !/[a-z]/.test(val) || !/[0-9]/.test(val)) {
    meter.style.width = '33%';
    meter.style.background = '#ef4444';
    text.style.color = '#dc2626';
    text.textContent = 'Belum memenuhi syarat (Min. 8 karakter, huruf besar, huruf kecil & angka)';
  } else if (score <= 4) {
    meter.style.width = '68%';
    meter.style.background = '#f59e0b';
    text.style.color = '#d97706';
    text.textContent = 'Kekuatan Sedang (Disarankan tambah simbol seperti @, #, !)';
  } else {
    meter.style.width = '100%';
    meter.style.background = '#10b981';
    text.style.color = '#059669';
    text.textContent = 'Kata Sandi Kuat & Aman';
  }
}
window.updatePasswordStrengthUI = updatePasswordStrengthUI;

function openModalGantiPassword(isForced = false) {
  const form = document.getElementById('formGantiPassword');
  if (form) form.reset();
  updatePasswordStrengthUI('');
  const notice = document.getElementById('forceChangePassNotice');
  if (notice) notice.style.display = isForced ? 'block' : 'none';
  const modal = document.getElementById('modalGantiPassword');
  if (modal) modal.classList.add('active');
}
window.openModalGantiPassword = openModalGantiPassword;

function closeModalGantiPassword() {
  const modal = document.getElementById('modalGantiPassword');
  if (modal) modal.classList.remove('active');
}
window.closeModalGantiPassword = closeModalGantiPassword;

async function handleGantiPasswordSubmit(e) {
  if (e) e.preventDefault();
  const oldPass = document.getElementById('inputPassOld').value;
  const newPass = document.getElementById('inputPassNew').value;
  const confirmPass = document.getElementById('inputPassConfirm').value;

  if (newPass !== confirmPass) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({ icon: 'error', title: 'Konfirmasi Sandi Tidak Cocok', text: 'Kata sandi baru dan ulangi kata sandi harus sama persis.' });
    } else {
      alert('Kata sandi baru dan ulangi kata sandi tidak cocok!');
    }
    return;
  }

  if (newPass.length < 8 || !/[A-Z]/.test(newPass) || !/[a-z]/.test(newPass) || !/[0-9]/.test(newPass)) {
    const msg = 'Kata sandi baru minimal 8 karakter serta wajib mengandung huruf besar (A-Z), huruf kecil (a-z), dan angka (0-9).';
    if (typeof Swal !== 'undefined') {
      Swal.fire({ icon: 'warning', title: 'Kata Sandi Kurang Kuat', text: msg });
    } else {
      alert(msg);
    }
    return;
  }

  const btnSubmit = document.getElementById('btnSubmitGantiPass');
  if (btnSubmit) {
    btnSubmit.disabled = true;
    btnSubmit.innerHTML = '<i class="ti ti-loader spin-icon"></i> Memperbarui...';
  }

  try {
    const res = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        oldPassword: oldPass,
        newPassword: newPass
      })
    });
    const data = await res.json();
    if (data.success) {
      if (currentUser) currentUser.must_change_password = false;
      const notice = document.getElementById('forceChangePassNotice');
      if (notice) notice.style.display = 'none';
      closeModalGantiPassword();
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Kata Sandi Berhasil Diperbarui!',
          text: 'Sesi perangkat lain telah diputus otomatis. Gunakan kata sandi baru Anda untuk login berikutnya.',
          confirmButtonColor: '#059669'
        });
      } else {
        alert('Kata sandi berhasil diperbarui!');
      }
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({ icon: 'error', title: 'Gagal Mengubah Sandi', text: data.message });
      } else {
        alert(data.message);
      }
    }
  } catch (err) {
    console.error('Error changing password:', err);
    alert('Terjadi kesalahan jaringan saat memperbarui kata sandi.');
  } finally {
    if (btnSubmit) {
      btnSubmit.disabled = false;
      btnSubmit.innerHTML = '<i class="ti ti-check"></i> Perbarui Kata Sandi';
    }
  }
}
window.handleGantiPasswordSubmit = handleGantiPasswordSubmit;

function togglePasswordInput(inputId) {
  const el = document.getElementById(inputId);
  if (!el) return;
  const isPass = el.type === 'password';
  el.type = isPass ? 'text' : 'password';

  const btn = el.parentElement ? el.parentElement.querySelector('.btn-toggle-password i') : null;
  if (btn) {
    btn.className = isPass ? 'ti ti-eye-off' : 'ti ti-eye';
  }
}
window.togglePasswordInput = togglePasswordInput;

function renderUserHeader(user) {
  document.getElementById('userNameDisplay').textContent = user.nama_lengkap;
  document.getElementById('userRoleDisplay').textContent = user.role.replace('_', ' ');
  document.getElementById('userAvatarInitial').textContent = user.nama_lengkap.charAt(0);
  const shield = document.getElementById('header2faShield');
  if (shield) {
    shield.style.display = user.totp_enabled ? 'inline-block' : 'none';
  }
  updateRolePermissionsUI(user);
}

// State Login 2FA
let pending2faChallengeToken = null;
let is2faRecoveryMode = false;

// Handler Submit Form Login Resmi
async function handleLoginSubmit(e) {
  if (e) e.preventDefault();
  const ident = document.getElementById('loginIdentifier').value.trim();
  const pass = document.getElementById('loginPassword').value;
  await performLogin(ident, pass);
}

async function performLogin(identifier, password) {
  const alertBox = document.getElementById('loginAlertBox');
  const alertMsg = document.getElementById('loginAlertMessage');
  const submitBtn = document.getElementById('btnLoginSubmit');

  if (alertBox) alertBox.style.display = 'none';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="spin-icon">
        <circle cx="12" cy="12" r="10" stroke-opacity="0.25"></circle>
        <path d="M12 2a10 10 0 0 1 10 10"></path>
      </svg>
      <span>Memverifikasi Akun...</span>
    `;
  }

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password })
    });
    const data = await res.json();

    if (!res.ok || !data.success) {
      if (alertBox && alertMsg) {
        alertMsg.textContent = data.message || 'Gagal masuk. Periksa kembali NIP/Email dan password Anda.';
        alertBox.style.display = 'flex';
      }
      return;
    }

    // Jika akun mengaktifkan 2FA TOTP -> tampilkan layar langkah ke-2
    if (data.requires2fa && data.challengeToken) {
      pending2faChallengeToken = data.challengeToken;
      is2faRecoveryMode = false;
      const formLogin = document.getElementById('formLogin');
      const form2fa = document.getElementById('formLogin2fa');
      const hintEl = document.getElementById('login2faUserHint');
      const codeInput = document.getElementById('login2faCode');
      const labelEl = document.getElementById('login2faInputLabel');
      const toggleBtn = document.getElementById('btnToggleRecoveryMode');

      if (formLogin) formLogin.style.display = 'none';
      if (form2fa) form2fa.style.display = 'block';
      if (hintEl && data.userHint) {
        hintEl.textContent = `Akun: ${data.userHint.nama_lengkap} (${String(data.userHint.role || '').replace('_', ' ')}). Masukkan kode OTP 6 digit.`;
      }
      if (labelEl) labelEl.textContent = 'Kode OTP 6 Digit Authenticator';
      if (toggleBtn) toggleBtn.textContent = 'Gunakan Kode Pemulihan Darurat';
      if (codeInput) {
        codeInput.value = '';
        codeInput.placeholder = '000000';
        codeInput.inputMode = 'numeric';
        codeInput.focus();
      }
      return;
    }

    // Login Berhasil
    document.getElementById('loginIdentifier').value = '';
    document.getElementById('loginPassword').value = '';
    showAuthenticatedApp(data.user);
    showNotification(`Selamat datang kembali, ${data.user.nama_lengkap}!`);
  } catch (err) {
    if (alertBox && alertMsg) {
      alertMsg.textContent = 'Terjadi gangguan jaringan atau server tidak merespons.';
      alertBox.style.display = 'flex';
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = `
        <i class="ti ti-login" style="font-size: 1.15rem; margin-right: 6px;"></i>
        <span>Masuk ke Akun Saya</span>
      `;
    }
  }
}

async function handle2faVerifySubmit(e) {
  if (e) e.preventDefault();
  const alertBox = document.getElementById('loginAlertBox');
  const alertMsg = document.getElementById('loginAlertMessage');
  const codeEl = document.getElementById('login2faCode');
  const btn = document.getElementById('btnVerify2faSubmit');
  const code = codeEl ? codeEl.value.trim() : '';

  if (alertBox) alertBox.style.display = 'none';
  if (!pending2faChallengeToken || !code) return;

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader spin-icon"></i> <span>Memverifikasi OTP...</span>';
  }

  try {
    const res = await fetch('/api/auth/verify-2fa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeToken: pending2faChallengeToken, code })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      if (alertBox && alertMsg) {
        alertMsg.textContent = data.message || 'Kode OTP tidak valid.';
        alertBox.style.display = 'flex';
      }
      if (codeEl) codeEl.select();
      return;
    }

    pending2faChallengeToken = null;
    document.getElementById('loginIdentifier').value = '';
    document.getElementById('loginPassword').value = '';
    if (codeEl) codeEl.value = '';
    showAuthenticatedApp(data.user);
    showNotification(
      data.usedRecoveryCode
        ? `Masuk menggunakan kode pemulihan 2FA. Selamat datang, ${data.user.nama_lengkap}!`
        : `Verifikasi 2 langkah berhasil. Selamat datang, ${data.user.nama_lengkap}!`
    );
  } catch {
    if (alertBox && alertMsg) {
      alertMsg.textContent = 'Gangguan jaringan saat memverifikasi 2FA.';
      alertBox.style.display = 'flex';
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="ti ti-shield-check" style="font-size: 1.15rem; margin-right: 6px;"></i> <span>Verifikasi &amp; Masuk</span>';
    }
  }
}

function toggleLogin2faRecoveryMode() {
  is2faRecoveryMode = !is2faRecoveryMode;
  const labelEl = document.getElementById('login2faInputLabel');
  const codeEl = document.getElementById('login2faCode');
  const toggleBtn = document.getElementById('btnToggleRecoveryMode');
  if (is2faRecoveryMode) {
    if (labelEl) labelEl.textContent = 'Kode Pemulihan Darurat (Format XXXX-XXXX)';
    if (toggleBtn) toggleBtn.textContent = 'Kembali ke Kode OTP 6 Digit';
    if (codeEl) {
      codeEl.value = '';
      codeEl.placeholder = 'ABCD-EFGH';
      codeEl.inputMode = 'text';
      codeEl.focus();
    }
  } else {
    if (labelEl) labelEl.textContent = 'Kode OTP 6 Digit Authenticator';
    if (toggleBtn) toggleBtn.textContent = 'Gunakan Kode Pemulihan Darurat';
    if (codeEl) {
      codeEl.value = '';
      codeEl.placeholder = '000000';
      codeEl.inputMode = 'numeric';
      codeEl.focus();
    }
  }
}
window.toggleLogin2faRecoveryMode = toggleLogin2faRecoveryMode;

function cancel2faLogin() {
  pending2faChallengeToken = null;
  is2faRecoveryMode = false;
  const formLogin = document.getElementById('formLogin');
  const form2fa = document.getElementById('formLogin2fa');
  const alertBox = document.getElementById('loginAlertBox');
  if (form2fa) form2fa.style.display = 'none';
  if (formLogin) formLogin.style.display = 'block';
  if (alertBox) alertBox.style.display = 'none';
}
window.cancel2faLogin = cancel2faLogin;

// Toggle Password Visibility
function togglePasswordVisibility() {
  const input = document.getElementById('loginPassword');
  const icon = document.getElementById('eyeIcon');
  if (!input) return;

  if (input.type === 'password') {
    input.type = 'text';
    if (icon) {
      icon.innerHTML = `
        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
        <line x1="1" y1="1" x2="23" y2="23"></line>
      `;
    }
  } else {
    input.type = 'password';
    if (icon) {
      icon.innerHTML = `
        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
        <circle cx="12" cy="12" r="3"></circle>
      `;
    }
  }
}
window.togglePasswordVisibility = togglePasswordVisibility;

// Logout Handler Resmi
async function handleLogout() {
  if (typeof Swal !== 'undefined') {
    const result = await Swal.fire({
      title: 'Keluar dari Sistem?',
      text: 'Apakah Anda yakin ingin mengakhiri sesi si-DD (Aplikasi Dana Dosman)?',
      icon: 'question',
      showCancelButton: true,
      confirmButtonColor: '#059669',
      cancelButtonColor: '#64748b',
      confirmButtonText: '<i class="ti ti-logout"></i> Ya, Keluar',
      cancelButtonText: 'Batal'
    });
    if (!result.isConfirmed) return;
  } else {
    if (!confirm('Apakah Anda yakin ingin keluar dari sistem si-DD (Aplikasi Dana Dosman)?')) {
      return;
    }
  }

  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } catch (err) {
    console.warn('Logout network error:', err);
  }

  try {
    sessionStorage.removeItem('sidd_last_route');
    sessionStorage.removeItem('sidd_selected_year');
  } catch (_) {}
  history.replaceState(null, '', window.location.pathname + window.location.search);
  showLoginScreen();
  showNotification('Anda telah berhasil keluar dari akun.');
}
window.handleLogout = handleLogout;

// ==========================================================================
// PUSAT KEAMANAN AKUN (2FA TOTP, RECOVERY CODES, SESI PERANGKAT, AUTO-LOCK)
// ==========================================================================
let active2faSetupToken = null;
let latestRecoveryCodes = [];

function openSecurityModal() {
  if (!currentUser) return;
  const modal = document.getElementById('modalKeamananAkun');
  if (!modal) return;
  active2faSetupToken = null;
  renderSecurityModalProfile();
  render2faControlArea();
  loadActiveSessions();
  modal.classList.add('active');
}
window.openSecurityModal = openSecurityModal;

function closeSecurityModal() {
  const modal = document.getElementById('modalKeamananAkun');
  if (modal) modal.classList.remove('active');
}
window.closeSecurityModal = closeSecurityModal;

function renderSecurityModalProfile() {
  const box = document.getElementById('secProfileSummary');
  if (!box || !currentUser) return;
  box.innerHTML = `
    <div style="display:flex; align-items:center; gap:12px;">
      <div class="user-avatar" style="width:44px; height:44px; font-size:1.1rem; flex-shrink:0;">
        ${escapeHtml(currentUser.nama_lengkap.charAt(0))}
      </div>
      <div style="flex:1; min-width:0;">
        <div style="font-weight:800; font-size:0.96rem; color:var(--text-main);">${escapeHtml(currentUser.nama_lengkap)}</div>
        <div style="font-size:0.78rem; color:var(--text-muted); margin-top:2px;">
          <span class="role-badge-tag ${escapeHtml(currentUser.role)}">${escapeHtml(currentUser.role.replace('_', ' '))}</span>
          ${currentUser.nip ? ` • NIP: ${escapeHtml(currentUser.nip)}` : ''}
          ${currentUser.email ? ` • ${escapeHtml(currentUser.email)}` : ''}
        </div>
        <div style="font-size:0.75rem; color:#475569; margin-top:3px;">${escapeHtml(currentUser.unit_bagian || '')}</div>
      </div>
    </div>
  `;
}

function render2faControlArea() {
  const badge = document.getElementById('sec2faStatusBadge');
  const area = document.getElementById('sec2faControlArea');
  if (!area || !currentUser) return;

  if (currentUser.totp_enabled) {
    if (badge) {
      badge.className = 'badge bg-green-lt';
      badge.textContent = '2FA Aktif & Terlindungi';
    }
    area.innerHTML = `
      <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:10px 12px; font-size:0.78rem; color:#166534; margin-bottom:10px;">
        <i class="ti ti-shield-check"></i> Setiap login di akun Anda mewajibkan verifikasi OTP 6 digit dari aplikasi Authenticator.
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:flex-end;">
        <div style="flex:1; min-width:160px;">
          <label class="form-label" style="font-size:0.74rem;">Kata Sandi Saat Ini</label>
          <input type="password" id="disable2faPass" class="form-input" placeholder="Kata sandi akun">
        </div>
        <div style="width:150px;">
          <label class="form-label" style="font-size:0.74rem;">Kode OTP / Pemulihan</label>
          <input type="text" id="disable2faCode" class="form-input" placeholder="000000">
        </div>
        <button type="button" class="btn btn-outline-danger btn-sm" onclick="handleDisable2fa()" style="height:38px;">
          <i class="ti ti-shield-off"></i> Nonaktifkan 2FA
        </button>
      </div>
    `;
  } else {
    if (badge) {
      badge.className = 'badge bg-yellow-lt';
      badge.textContent = 'Belum Aktif';
    }
    area.innerHTML = `
      <div id="sec2faStep1" style="display:flex; gap:8px; flex-wrap:wrap; align-items:flex-end; margin-top:6px;">
        <div style="flex:1; min-width:200px;">
          <label class="form-label" style="font-size:0.74rem;">Konfirmasi Kata Sandi Akun untuk Setup 2FA</label>
          <input type="password" id="setup2faPassword" class="form-input" placeholder="Masukkan kata sandi saat ini">
        </div>
        <button type="button" class="btn btn-primary btn-sm" onclick="startSetup2fa()" style="height:38px;">
          <i class="ti ti-qrcode"></i> Aktifkan 2FA Sekarang
        </button>
      </div>
      <div id="sec2faStep2" style="display:none; margin-top:12px;"></div>
      <div id="sec2faStep3Recovery" style="display:none; margin-top:12px;"></div>
    `;
  }
}

async function startSetup2fa() {
  const passEl = document.getElementById('setup2faPassword');
  const currentPassword = passEl ? passEl.value : '';
  if (!currentPassword) {
    alert('Masukkan kata sandi akun Anda terlebih dahulu.');
    return;
  }

  try {
    const res = await fetch('/api/auth/2fa/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword })
    });
    const data = await res.json();
    if (!data.success) {
      alert(data.message || 'Gagal menyiapkan 2FA.');
      return;
    }

    active2faSetupToken = data.setupToken;
    const step1 = document.getElementById('sec2faStep1');
    const step2 = document.getElementById('sec2faStep2');
    if (step1) step1.style.display = 'none';
    if (step2) {
      step2.style.display = 'block';
      step2.innerHTML = `
        <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:12px;">
          <div style="font-weight:700; font-size:0.82rem; color:#0f172a; margin-bottom:8px;">
            1. Pindai QR Code ini dengan Google Authenticator / Microsoft Authenticator:
          </div>
          <div style="display:flex; gap:14px; align-items:center; flex-wrap:wrap;">
            <img src="${data.qrDataUrl}" alt="QR Code 2FA" style="width:148px; height:148px; border-radius:8px; border:1px solid #e2e8f0; background:#fff; padding:4px;">
            <div style="flex:1; min-width:200px;">
              <div style="font-size:0.75rem; color:#475569; margin-bottom:4px;">Atau masukkan kunci manual berikut:</div>
              <div style="background:#fff; border:1px dashed #94a3b8; border-radius:6px; padding:6px 10px; font-family:monospace; font-size:0.78rem; word-break:break-all; color:#0f172a; margin-bottom:10px;">
                ${escapeHtml(data.manualKey)}
              </div>
              <label class="form-label" style="font-size:0.75rem;">2. Masukkan Kode OTP 6 Digit yang Muncul:</label>
              <div style="display:flex; gap:8px;">
                <input type="text" id="enable2faOtpInput" class="form-input otp-input-box" placeholder="000000" maxlength="6" inputmode="numeric" style="max-width:140px;">
                <button type="button" class="btn btn-primary btn-sm" onclick="confirmEnable2fa()">
                  <i class="ti ti-check"></i> Aktifkan
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }
  } catch {
    alert('Gangguan jaringan saat membuat QR Code 2FA.');
  }
}
window.startSetup2fa = startSetup2fa;

async function confirmEnable2fa() {
  const otpEl = document.getElementById('enable2faOtpInput');
  const code = otpEl ? otpEl.value.trim() : '';
  if (!active2faSetupToken || !code) {
    alert('Masukkan 6 digit kode OTP dari aplikasi Authenticator.');
    return;
  }

  try {
    const res = await fetch('/api/auth/2fa/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupToken: active2faSetupToken, code })
    });
    const data = await res.json();
    if (!data.success) {
      alert(data.message || 'Kode OTP tidak cocok.');
      return;
    }

    active2faSetupToken = null;
    latestRecoveryCodes = data.recoveryCodes || [];
    currentUser.totp_enabled = true;
    renderUserHeader(currentUser);

    const step2 = document.getElementById('sec2faStep2');
    const step3 = document.getElementById('sec2faStep3Recovery');
    const badge = document.getElementById('sec2faStatusBadge');
    if (badge) {
      badge.className = 'badge bg-green-lt';
      badge.textContent = '2FA Aktif & Terlindungi';
    }
    if (step2) step2.style.display = 'none';
    if (step3) {
      step3.style.display = 'block';
      step3.innerHTML = `
        <div style="background:#fefce8; border:1px solid #fde047; border-radius:10px; padding:12px;">
          <div style="font-weight:800; font-size:0.84rem; color:#854d0e; margin-bottom:4px;">
            <i class="ti ti-alert-triangle"></i> Simpan 8 Kode Pemulihan Darurat Ini!
          </div>
          <p style="font-size:0.75rem; color:#713f12; margin-bottom:8px;">
            Kode ini hanya ditampilkan <strong>satu kali</strong>. Simpan di tempat aman untuk login darurat jika HP Authenticator Anda hilang (tiap kode hanya bisa dipakai 1x).
          </p>
          <div class="recovery-codes-grid">
            ${latestRecoveryCodes.map(c => `<div class="recovery-code-pill">${escapeHtml(c)}</div>`).join('')}
          </div>
          <div style="display:flex; gap:8px; margin-top:10px; flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary btn-sm" onclick="copyRecoveryCodes()"><i class="ti ti-copy"></i> Salin Semua</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="downloadRecoveryCodes()"><i class="ti ti-download"></i> Unduh (.txt)</button>
            <button type="button" class="btn btn-primary btn-sm" onclick="render2faControlArea()">Saya Sudah Simpan</button>
          </div>
        </div>
      `;
    }
    loadActiveSessions();
    showNotification('Autentikasi 2 Langkah (2FA) berhasil diaktifkan!');
  } catch {
    alert('Gangguan jaringan saat mengaktifkan 2FA.');
  }
}
window.confirmEnable2fa = confirmEnable2fa;

function copyRecoveryCodes() {
  if (!latestRecoveryCodes.length) return;
  navigator.clipboard?.writeText(latestRecoveryCodes.join('\n')).then(() => {
    showNotification('8 kode pemulihan disalin ke clipboard.');
  }).catch(() => {
    alert(latestRecoveryCodes.join('\n'));
  });
}
window.copyRecoveryCodes = copyRecoveryCodes;

function downloadRecoveryCodes() {
  if (!latestRecoveryCodes.length) return;
  const content = [
    'KODE PEMULIHAN DARURAT 2FA - si-DD SMAN 1 GIANYAR',
    `Akun: ${currentUser ? currentUser.nama_lengkap : ''}`,
    `Tanggal Dibuat: ${new Date().toLocaleString('id-ID')}`,
    '--------------------------------------------------',
    ...latestRecoveryCodes,
    '--------------------------------------------------',
    'Simpan dokumen ini di tempat aman. Setiap kode hanya berlaku 1x.'
  ].join('\n');
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `recovery-codes-sidd-${Date.now()}.txt`;
  a.click();
  URL.revokeObjectURL(a.href);
}
window.downloadRecoveryCodes = downloadRecoveryCodes;

async function handleDisable2fa() {
  const pass = document.getElementById('disable2faPass')?.value || '';
  const code = document.getElementById('disable2faCode')?.value.trim() || '';
  if (!pass || !code) {
    alert('Masukkan kata sandi dan kode OTP/pemulihan 2FA saat ini.');
    return;
  }

  try {
    const res = await fetch('/api/auth/2fa/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pass, code })
    });
    const data = await res.json();
    if (!data.success) {
      alert(data.message || 'Gagal menonaktifkan 2FA.');
      return;
    }
    currentUser.totp_enabled = false;
    renderUserHeader(currentUser);
    render2faControlArea();
    loadActiveSessions();
    showNotification('2FA berhasil dinonaktifkan.');
  } catch {
    alert('Gangguan jaringan saat menonaktifkan 2FA.');
  }
}
window.handleDisable2fa = handleDisable2fa;

async function loadActiveSessions() {
  const container = document.getElementById('secSessionsList');
  if (!container) return;
  container.innerHTML = '<div style="font-size:0.8rem; color:var(--text-muted);">Memuat sesi aktif...</div>';

  try {
    const res = await fetch('/api/auth/sessions');
    const data = await res.json();
    if (!data.success || !Array.isArray(data.sessions)) {
      container.innerHTML = '<div style="font-size:0.8rem; color:var(--rose);">Gagal memuat sesi.</div>';
      return;
    }
    if (data.sessions.length === 0) {
      container.innerHTML = '<div style="font-size:0.8rem; color:var(--text-muted);">Tidak ada sesi aktif.</div>';
      return;
    }
    container.innerHTML = data.sessions.map(s => {
      const lastAct = s.last_activity_at ? new Date(s.last_activity_at).toLocaleString('id-ID') : '-';
      return `
        <div class="session-item-card ${s.is_current ? 'is-current' : ''}">
          <div>
            <div style="font-weight:700; font-size:0.82rem; color:var(--text-main);">
              <i class="ti ti-device-laptop"></i> ${escapeHtml(s.device_label || 'Browser')}
              ${s.is_current ? '<span class="badge bg-green-lt" style="font-size:0.65rem; margin-left:6px;">Perangkat Ini</span>' : ''}
            </div>
            <div style="font-size:0.73rem; color:var(--text-muted); margin-top:2px;">
              IP: <code>${escapeHtml(s.ip_address || '-')}</code> • Aktivitas terakhir: ${escapeHtml(lastAct)}
            </div>
          </div>
          ${!s.is_current ? `
            <button type="button" class="btn btn-outline-danger btn-sm" onclick="revokeSession('${escapeHtml(s.sessionId)}')">
              Cabut
            </button>
          ` : ''}
        </div>
      `;
    }).join('');
  } catch {
    container.innerHTML = '<div style="font-size:0.8rem; color:var(--rose);">Gagal terhubung ke server.</div>';
  }
}
window.loadActiveSessions = loadActiveSessions;

async function revokeSession(prefix) {
  try {
    const res = await fetch(`/api/auth/sessions/${encodeURIComponent(prefix)}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      showNotification('Sesi perangkat berhasil dicabut.');
      loadActiveSessions();
    } else {
      alert(data.message || 'Gagal mencabut sesi.');
    }
  } catch {
    alert('Gangguan jaringan.');
  }
}
window.revokeSession = revokeSession;

async function revokeAllOtherSessions() {
  try {
    const res = await fetch('/api/auth/sessions/revoke-others', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showNotification(data.message || 'Seluruh sesi perangkat lain diputus.');
      loadActiveSessions();
    } else {
      alert(data.message || 'Gagal memutus sesi lain.');
    }
  } catch {
    alert('Gangguan jaringan.');
  }
}
window.revokeAllOtherSessions = revokeAllOtherSessions;

// Auto-Lock / Idle Timeout Monitor (Peringatan menit 28, Auto-Logout menit 30)
function startIdleSecurityMonitor() {
  if (idleMonitorStarted) return;
  idleMonitorStarted = true;

  const touchActivity = () => {
    lastUserActivityAt = Date.now();
  };
  ['pointerdown', 'keydown', 'scroll'].forEach(evt => {
    window.addEventListener(evt, touchActivity, { passive: true });
  });

  setInterval(async () => {
    if (!currentUser) return;
    const idleMs = Date.now() - lastUserActivityAt;

    if (idleMs >= 30 * 60 * 1000) {
      try {
        await fetch('/api/auth/logout', { method: 'POST' });
      } catch {
        // Abaikan error jaringan saat auto logout
      }
      showLoginScreen();
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'info',
          title: 'Sesi Berakhir Otomatis',
          text: 'Anda otomatis dikeluarkan setelah 30 menit tidak aktif demi keamanan data keuangan.'
        });
      }
      return;
    }

    if (idleMs >= 28 * 60 * 1000 && !idleWarningShown && typeof Swal !== 'undefined') {
      idleWarningShown = true;
      const res = await Swal.fire({
        icon: 'warning',
        title: 'Sesi Akan Berakhir',
        text: 'Anda tidak aktif selama hampir 30 menit. Lanjutkan sesi kerja Anda?',
        showCancelButton: true,
        confirmButtonColor: '#059669',
        confirmButtonText: 'Lanjutkan Sesi',
        cancelButtonText: 'Keluar Sekarang',
        timer: 110000
      });
      if (res.isConfirmed) {
        lastUserActivityAt = Date.now();
        idleWarningShown = false;
        fetch('/api/auth/active-user').catch(() => {});
      } else if (res.dismiss === Swal.DismissReason.cancel) {
        await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
        showLoginScreen();
      }
    }
  }, 30 * 1000);
}

// --- 3. Financial Summary Stats & Pos Anggaran ---
let activeGlobalTahunAjaran = '';
let serverActiveTahunAjaran = '2026';

function isViewingArchiveYear() {
  if (!activeGlobalTahunAjaran || activeGlobalTahunAjaran === 'ALL' || !serverActiveTahunAjaran) return false;
  return Number(activeGlobalTahunAjaran) < Number(serverActiveTahunAjaran);
}

function isViewingPlanningYear() {
  if (!activeGlobalTahunAjaran || activeGlobalTahunAjaran === 'ALL' || !serverActiveTahunAjaran) return false;
  return Number(activeGlobalTahunAjaran) > Number(serverActiveTahunAjaran);
}

function applyTahunAjaranUIState() {
  const archive = isViewingArchiveYear();
  const planning = isViewingPlanningYear();
  const isAdmin = currentUser && currentUser.role === 'ADMIN';
  const labelText = activeGlobalTahunAjaran === 'ALL'
    ? 'Semua Tahun'
    : (activeGlobalTahunAjaran || serverActiveTahunAjaran);

  const wrap = document.getElementById('headerTahunAjaranWrap');
  if (wrap) {
    wrap.classList.toggle('is-archive', archive);
    wrap.classList.toggle('is-planning', planning);
  }
  const homeDisp = document.getElementById('homeTahunAjaranDisplay');
  if (homeDisp) {
    const suffix = archive ? ' (Arsip)' : (planning ? ' (Perencanaan)' : (activeGlobalTahunAjaran === 'ALL' ? '' : ' (Berjalan)'));
    homeDisp.textContent = `${labelText}${suffix}`;
  }

  const banner = document.getElementById('archiveYearBanner');
  const bannerLabel = document.getElementById('archiveYearLabel');
  if (banner) banner.style.display = archive ? 'flex' : 'none';
  if (bannerLabel) bannerLabel.textContent = activeGlobalTahunAjaran || '';

  const planBanner = document.getElementById('planningYearBanner');
  const planLabel = document.getElementById('planningYearLabel');
  if (planBanner) planBanner.style.display = planning ? 'flex' : 'none';
  if (planLabel) planLabel.textContent = activeGlobalTahunAjaran || '';

  const disableRabForm = archive || planning;
  const ajukanNotice = document.getElementById('ajukanArchiveNotice');
  if (ajukanNotice) {
    ajukanNotice.style.display = disableRabForm ? 'block' : 'none';
    if (planning) {
      ajukanNotice.innerHTML = `<i class="ti ti-calendar-up"></i> Anda sedang membuka <strong>Mode Perencanaan Tahun ${escapeHtml(activeGlobalTahunAjaran)}</strong>. Pengajuan RAB guru hanya dapat dilakukan pada Tahun Berjalan (<strong>${escapeHtml(serverActiveTahunAjaran)}</strong>).`;
    } else if (archive) {
      ajukanNotice.innerHTML = `<i class="ti ti-lock"></i> Anda sedang membuka <strong>Mode Arsip Tahun ${escapeHtml(activeGlobalTahunAjaran)}</strong>. Pengajuan RAB baru dinonaktifkan — silakan kembali ke <strong>Tahun Berjalan</strong> di pojok kanan atas.`;
    }
  }
  const submitRabBtn = document.querySelector('#formPengajuanRab button[type="submit"]');
  if (submitRabBtn) {
    submitRabBtn.disabled = disableRabForm;
    submitRabBtn.title = disableRabForm ? 'Pengajuan RAB baru hanya dapat dibuat pada Tahun Berjalan' : '';
  }

  // Pada Tahun Berjalan & Tahun Perencanaan (2027+), Bendahara, Analis SDM, Kepsek & Admin dapat mengelola pagu
  const canManagePagu = currentUser && ['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role);
  const canSyncRkas = currentUser && ['ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role);
  const lockPaguMutations = archive && !isAdmin;

  const btnAddPos = document.getElementById('btnAddPos');
  if (btnAddPos) btnAddPos.style.display = (canManagePagu && !lockPaguMutations) ? 'inline-flex' : 'none';
  const btnSyncRkas = document.getElementById('btnSyncRkas');
  if (btnSyncRkas) btnSyncRkas.style.display = (canSyncRkas && !lockPaguMutations) ? 'inline-flex' : 'none';
  const paguWrap = document.getElementById('paguManageDropdownWrap');
  if (paguWrap) paguWrap.style.display = (canManagePagu && !lockPaguMutations) ? 'inline-block' : 'none';

  // Sinkronkan link cetak, template Excel, & ekspor ke tahun terpilih
  const targetYear = (activeGlobalTahunAjaran && activeGlobalTahunAjaran !== 'ALL')
    ? activeGlobalTahunAjaran
    : serverActiveTahunAjaran;
  const qs = (activeGlobalTahunAjaran && activeGlobalTahunAjaran !== 'ALL')
    ? `?tahun_ajaran=${encodeURIComponent(activeGlobalTahunAjaran)}` : '';
  const qsTemplate = `?tahun_ajaran=${encodeURIComponent(targetYear)}`;

  const btnCetakRkas = document.getElementById('btnCetakRkasPdf');
  if (btnCetakRkas) btnCetakRkas.href = `/cetak/rkas${qs}`;
  const btnExpRkas = document.getElementById('btnExportRkasExcel');
  if (btnExpRkas) btnExpRkas.href = `/api/export/rkas/excel${qs}`;
  const btnExpLpj = document.getElementById('btnExportLpjExcel');
  if (btnExpLpj) btnExpLpj.href = `/api/export/lpj/excel${qs}`;
  const btnTmplPagu = document.getElementById('btnDownloadTemplatePagu');
  if (btnTmplPagu) btnTmplPagu.href = `/api/pos-anggaran/template-excel${qsTemplate}`;
  const btnTmplModal = document.getElementById('btnDownloadTemplateModal');
  if (btnTmplModal) btnTmplModal.href = `/api/pos-anggaran/template-excel${qsTemplate}`;
}
window.applyTahunAjaranUIState = applyTahunAjaranUIState;

async function loadTahunAjaranOptions() {
  try {
    const res = await fetch('/api/tahun-ajaran');
    const data = await res.json();
    if (!data.success) return;

    serverActiveTahunAjaran = data.active || '2026';
    const isNonGuru = currentUser && ['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role);

    const visibleList = (data.list || []).filter(t => {
      if (isNonGuru) return true;
      return Number(t) <= Number(serverActiveTahunAjaran);
    });

    // Pulihkan pilihan tahun dari sessionStorage jika masih valid untuk peran ini
    let storedYear = '';
    try {
      storedYear = sessionStorage.getItem('sidd_selected_year') || '';
    } catch (_) {}

    if (storedYear && (visibleList.includes(storedYear) || (isNonGuru && storedYear === 'ALL'))) {
      activeGlobalTahunAjaran = storedYear;
    } else if (!activeGlobalTahunAjaran || (!visibleList.includes(activeGlobalTahunAjaran) && !(isNonGuru && activeGlobalTahunAjaran === 'ALL'))) {
      activeGlobalTahunAjaran = serverActiveTahunAjaran;
    }

    const sel = document.getElementById('globalTahunAjaranSelect');
    if (sel) {
      const yearsHtml = visibleList.map(t => {
        const diff = Number(t) - Number(serverActiveTahunAjaran);
        let label = `${t} (Berjalan)`;
        if (diff > 0) label = `${t} (Perencanaan)`;
        else if (diff < 0) label = `${t} (Arsip)`;
        return `<option value="${escapeHtml(t)}">${escapeHtml(label)}</option>`;
      }).join('');
      const allHtml = isNonGuru ? `<option value="ALL">Semua Tahun</option>` : '';
      sel.innerHTML = yearsHtml + allHtml;
      sel.value = activeGlobalTahunAjaran;
    }

    const selBku = document.getElementById('bkuFilterTahun');
    if (selBku) {
      selBku.innerHTML = (data.list || []).map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('') + `<option value="ALL">Semua Tahun</option>`;
      selBku.value = activeGlobalTahunAjaran;
    }

    const selAsal = document.getElementById('selectTahunAsal');
    if (selAsal) {
      selAsal.innerHTML = (data.list || []).map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
      selAsal.value = serverActiveTahunAjaran;
    }

    const selAktifkan = document.getElementById('selectTahunAktifkan');
    if (selAktifkan) {
      selAktifkan.innerHTML = (data.list || []).map(t => {
        const lbl = t === serverActiveTahunAjaran ? `${t} (Berjalan Saat Ini)` : t;
        return `<option value="${escapeHtml(t)}">${escapeHtml(lbl)}</option>`;
      }).join('');
      selAktifkan.value = serverActiveTahunAjaran;
    }

    applyTahunAjaranUIState();
  } catch (_) {}
}

async function changeGlobalTahunAjaran(val) {
  activeGlobalTahunAjaran = val || serverActiveTahunAjaran;
  try {
    sessionStorage.setItem('sidd_selected_year', activeGlobalTahunAjaran);
  } catch (_) {}
  const selBku = document.getElementById('bkuFilterTahun');
  if (selBku) selBku.value = activeGlobalTahunAjaran;
  applyTahunAjaranUIState();
  await Promise.all([loadSummaryStats(), loadPosAnggaran(), loadProposalsList()]);
}
window.changeGlobalTahunAjaran = changeGlobalTahunAjaran;

async function resetToActiveTahunAjaran() {
  const sel = document.getElementById('globalTahunAjaranSelect');
  if (sel) sel.value = serverActiveTahunAjaran;
  await changeGlobalTahunAjaran(serverActiveTahunAjaran);
  if (typeof showNotification === 'function') {
    showNotification(`Kembali ke Tahun Anggaran berjalan (${serverActiveTahunAjaran}).`);
  }
}
window.resetToActiveTahunAjaran = resetToActiveTahunAjaran;

async function loadSummaryStats() {
  try {
    const qs = activeGlobalTahunAjaran && activeGlobalTahunAjaran !== 'ALL'
      ? `?tahun_ajaran=${encodeURIComponent(activeGlobalTahunAjaran)}` : '';
    const res = await fetch('/api/summary' + qs);
    const data = await res.json();
    if (data.success && data.summary) {
      const s = data.summary;
      // Metrik Dashboard Pagu
      const elPagu = document.getElementById('statTotalPagu');
      if (elPagu) elPagu.textContent = formatRupiah(s.total_pagu);
      const elTerserap = document.getElementById('statTerserap');
      if (elTerserap) elTerserap.textContent = formatRupiah(s.total_terserap);
      const elTercadangkan = document.getElementById('statTercadangkan');
      if (elTercadangkan) elTercadangkan.textContent = formatRupiah(s.total_tercadangkan);
      const elSisa = document.getElementById('statSisaAktif');
      if (elSisa) elSisa.textContent = formatRupiah(s.sisa_pagu_aktif);

      // Metrik Dashboard Utama Sambutan (View Home)
      const elHomePagu = document.getElementById('homeTotalPagu');
      if (elHomePagu) elHomePagu.textContent = formatRupiah(s.total_pagu);
      const elHomeTerserap = document.getElementById('homeTotalTerserap');
      if (elHomeTerserap) elHomeTerserap.textContent = formatRupiah(s.total_terserap);
      const elHomeTercadangkan = document.getElementById('homeTercadangkan');
      if (elHomeTercadangkan) elHomeTercadangkan.textContent = formatRupiah(s.total_tercadangkan);
      const elHomeSisa = document.getElementById('homeSisaAktif');
      if (elHomeSisa) elHomeSisa.textContent = formatRupiah(s.sisa_pagu_aktif);

      const elHomePersen = document.getElementById('homePersenTerserap');
      if (elHomePersen) elHomePersen.textContent = `${s.persentase_terserap || 0}%`;

      const elHomePendingCount = document.getElementById('homeCountPending');
      if (elHomePendingCount) {
        elHomePendingCount.textContent = s.count_pending > 0 
          ? `${s.count_pending} usulan menunggu persetujuan` 
          : 'Tidak ada usulan pending';
      }

      latestSummaryData = s;
      initOrUpdateHomeCharts();
    }
  } catch (err) {
    console.error('Error loading stats:', err);
  }
}

/**
 * Inisialisasi & pembaruan diagram visual analitik di Dashboard Beranda Utama
 */
function initOrUpdateHomeCharts() {
  if (typeof Chart === 'undefined') {
    return;
  }

  // 1. Chart Distribusi SNP (Bar Chart Horizontal)
  const canvasSnp = document.getElementById('chartSnpDistribution');
  if (canvasSnp && currentPosList && currentPosList.length > 0) {
    const snpData = {
      'Standar Proses': { pagu: 0, realisasi: 0 },
      'Standar Sarana & Prasarana': { pagu: 0, realisasi: 0 },
      'Standar Pengelolaan': { pagu: 0, realisasi: 0 },
      'Standar Pembiayaan': { pagu: 0, realisasi: 0 }
    };

    currentPosList.forEach(pos => {
      const snpKey = pos.snp || 'Lainnya';
      if (!snpData[snpKey]) {
        snpData[snpKey] = { pagu: 0, realisasi: 0 };
      }
      snpData[snpKey].pagu += (pos.pagu_awal || 0);
      snpData[snpKey].realisasi += (pos.total_terserap || 0);
    });

    const labels = Object.keys(snpData);
    const paguValues = labels.map(l => snpData[l].pagu);
    const realisasiValues = labels.map(l => snpData[l].realisasi);

    if (homeSnpChart) {
      homeSnpChart.destroy();
    }

    const ctxSnp = canvasSnp.getContext('2d');
    homeSnpChart = new Chart(ctxSnp, {
      type: 'bar',
      data: {
        labels: labels.map(l => l.replace('Standar ', '').replace('Sarana & Prasarana', 'Sarpras')),
        datasets: [
          {
            label: 'Pagu Alokasi',
            data: paguValues,
            backgroundColor: 'rgba(5, 150, 105, 0.88)',
            borderColor: '#059669',
            borderWidth: 1,
            borderRadius: 6,
            barPercentage: 0.65,
            categoryPercentage: 0.75
          },
          {
            label: 'Realisasi Belanja Riil',
            data: realisasiValues,
            backgroundColor: 'rgba(217, 119, 6, 0.92)',
            borderColor: '#b45309',
            borderWidth: 1,
            borderRadius: 6,
            barPercentage: 0.65,
            categoryPercentage: 0.75
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        resizeDelay: 50,
        indexAxis: 'y',
        interaction: {
          mode: 'index',
          intersect: false
        },
        plugins: {
          legend: {
            position: 'top',
            labels: {
              boxWidth: 12,
              boxHeight: 12,
              usePointStyle: true,
              pointStyle: 'circle',
              font: {
                weight: '600',
                size: 11
              }
            }
          },
          tooltip: {
            backgroundColor: 'rgba(15, 23, 42, 0.94)',
            titleFont: { size: 12, weight: '700' },
            bodyFont: { size: 12 },
            padding: 10,
            cornerRadius: 8,
            callbacks: {
              label: function(context) {
                const label = context.dataset.label || '';
                const val = context.parsed.x || 0;
                return ` ${label}: ${formatRupiah(val)}`;
              }
            }
          }
        },
        scales: {
          x: {
            grid: {
              color: 'rgba(226, 232, 240, 0.7)'
            },
            ticks: {
              maxTicksLimit: 5,
              font: { size: 10 },
              callback: function(value) {
                if (value >= 1000000000) return (value / 1000000000).toFixed(1) + ' M';
                if (value >= 1000000) return (value / 1000000).toFixed(0) + ' Jt';
                return value;
              }
            }
          },
          y: {
            grid: { display: false },
            ticks: {
              font: { size: 10, weight: '600' }
            }
          }
        }
      }
    });
  }

  // 2. Chart Komposisi Serapan & Sisa Pagu (Doughnut Chart)
  const canvasSerapan = document.getElementById('chartStatusSerapan');
  if (canvasSerapan && latestSummaryData) {
    const sisa = latestSummaryData.sisa_pagu_aktif || 0;
    const terserap = latestSummaryData.total_terserap || 0;
    const tercadangkan = latestSummaryData.total_tercadangkan || 0;

    if (homeSerapanChart) {
      homeSerapanChart.destroy();
    }

    const ctxSerapan = canvasSerapan.getContext('2d');
    homeSerapanChart = new Chart(ctxSerapan, {
      type: 'doughnut',
      data: {
        labels: ['Sisa Kuota Kas', 'Realisasi Terserap', 'Pagu Tercadangkan'],
        datasets: [{
          data: [sisa, terserap, tercadangkan],
          backgroundColor: ['#10b981', '#f59e0b', '#06b6d4'],
          hoverBackgroundColor: ['#059669', '#d97706', '#0891b2'],
          borderWidth: 2,
          borderColor: '#ffffff',
          hoverOffset: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        resizeDelay: 50,
        cutout: '66%',
        plugins: {
          legend: {
            position: 'bottom',
            labels: {
              boxWidth: 10,
              boxHeight: 10,
              padding: 10,
              usePointStyle: true,
              pointStyle: 'circle',
              font: {
                weight: '600',
                size: 11
              }
            }
          },
          tooltip: {
            backgroundColor: 'rgba(15, 23, 42, 0.94)',
            titleFont: { size: 12, weight: '700' },
            bodyFont: { size: 12 },
            padding: 10,
            cornerRadius: 8,
            callbacks: {
              label: function(context) {
                const label = context.label || '';
                const val = context.parsed || 0;
                const total = sisa + terserap + tercadangkan;
                const pct = total > 0 ? ((val / total) * 100).toFixed(2) : '0';
                return ` ${label}: ${formatRupiah(val)} (${pct}%)`;
              }
            }
          }
        }
      }
    });
  }
}
window.initOrUpdateHomeCharts = initOrUpdateHomeCharts;

function updateHomeGreeting() {
  const now = new Date();
  const hour = now.getHours();
  let greeting = 'Selamat Datang';
  if (hour >= 4 && hour < 11) greeting = 'Selamat Pagi';
  else if (hour >= 11 && hour < 15) greeting = 'Selamat Siang';
  else if (hour >= 15 && hour < 18) greeting = 'Selamat Sore';
  else greeting = 'Selamat Malam';

  const elGreeting = document.getElementById('homeGreetingTime');
  if (elGreeting) elGreeting.textContent = greeting;

  if (currentUser) {
    const elName = document.getElementById('homeGreetingName');
    if (elName) elName.textContent = currentUser.nama_lengkap || currentUser.username;

    const elRole = document.getElementById('homeUserRole');
    if (elRole) {
      if (currentUser.role === 'GURU') elRole.textContent = 'GURU PEMBINA / UNIT';
      else if (currentUser.role === 'BENDAHARA') elRole.textContent = 'BENDAHARA SEKOLAH';
      else if (currentUser.role === 'KEPALA_SEKOLAH') elRole.textContent = 'KEPALA SEKOLAH';
      else if (currentUser.role === 'ANALISIS_SDM') elRole.textContent = 'ANALISIS SDM APARATUR';
      else elRole.textContent = currentUser.role;
    }
  }
}
window.updateHomeGreeting = updateHomeGreeting;

async function loadPosAnggaran() {
  const tbody = document.getElementById('posTableBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 40px; color: var(--text-muted);"><i class="ti ti-loader spin-icon" style="font-size: 1.5rem; display: block; margin-bottom: 8px;"></i>Memuat data pagu RKAS...</td></tr>';
  }

  try {
    const qs = activeGlobalTahunAjaran && activeGlobalTahunAjaran !== 'ALL'
      ? `?tahun_ajaran=${encodeURIComponent(activeGlobalTahunAjaran)}` : '';
    const res = await fetch('/api/pos-anggaran' + qs);
    const data = await res.json();
    if (data.success && data.data) {
      currentPosList = data.data;

      // Update counters
      const countAll = currentPosList.length;
      const countProses = currentPosList.filter(p => (p.snp || '').includes('Proses')).length;
      const countSarpras = currentPosList.filter(p => (p.snp || '').includes('Sarana')).length;
      const countPengelolaan = currentPosList.filter(p => (p.snp || '').includes('Pengelolaan')).length;
      const countPembiayaan = currentPosList.filter(p => (p.snp || '').includes('Pembiayaan')).length;

      if (document.getElementById('posCountBadge')) document.getElementById('posCountBadge').textContent = `${countAll} Pos`;
      if (document.getElementById('countSnpAll')) document.getElementById('countSnpAll').textContent = countAll;
      if (document.getElementById('countSnpProses')) document.getElementById('countSnpProses').textContent = countProses;
      if (document.getElementById('countSnpSarpras')) document.getElementById('countSnpSarpras').textContent = countSarpras;
      if (document.getElementById('countSnpPengelolaan')) document.getElementById('countSnpPengelolaan').textContent = countPengelolaan;
      if (document.getElementById('countSnpPembiayaan')) document.getElementById('countSnpPembiayaan').textContent = countPembiayaan;

      const optAll = document.getElementById('optSnpAll');
      if (optAll) optAll.textContent = `Semua Standar (${countAll})`;
      const optProses = document.getElementById('optSnpProses');
      if (optProses) optProses.textContent = `Standar Proses (${countProses})`;
      const optSarpras = document.getElementById('optSnpSarpras');
      if (optSarpras) optSarpras.textContent = `Standar Sarpras (${countSarpras})`;
      const optPengelolaan = document.getElementById('optSnpPengelolaan');
      if (optPengelolaan) optPengelolaan.textContent = `Standar Pengelolaan (${countPengelolaan})`;
      const optPembiayaan = document.getElementById('optSnpPembiayaan');
      if (optPembiayaan) optPembiayaan.textContent = `Standar Pembiayaan (${countPembiayaan})`;

      renderPosAnggaranTable();
      populatePosDropdown();
      initOrUpdateHomeCharts();
    }
  } catch (err) {
    console.error('Error loading pos anggaran:', err);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="8" style="color:var(--rose); padding: 30px; text-align: center;">Gagal memuat pos anggaran dari server.</td></tr>';
    }
  }
}

function toggleGroup(noKelompok) {
  if (collapsedGroups.has(noKelompok)) {
    collapsedGroups.delete(noKelompok);
  } else {
    collapsedGroups.add(noKelompok);
  }
  renderPosAnggaranTable();
}

function toggleAllGroups(expand) {
  if (expand) {
    collapsedGroups.clear();
  } else {
    currentPosList.forEach(p => {
      if (p.no_kelompok) collapsedGroups.add(p.no_kelompok);
    });
  }
  renderPosAnggaranTable();
}

function renderPosAnggaranTable() {
  const tbody = document.getElementById('posTableBody');
  const tfoot = document.getElementById('posTableFoot');
  if (!tbody) return;

  tbody.innerHTML = '';

  const isGuru = currentUser && currentUser.role === 'GURU';

  // Apply filters
  let filtered = currentPosList.filter(item => {
    // 1. SNP Filter
    if (selectedSnpFilter !== 'ALL' && item.snp !== selectedSnpFilter) {
      return false;
    }

    // 2. Traffic Filter
    if (selectedTrafficFilter !== 'ALL' && item.trafficLight !== selectedTrafficFilter) {
      return false;
    }

    // 3. Search Keyword
    if (searchKeyword) {
      const matchNama = (item.nama_pos || '').toLowerCase().includes(searchKeyword);
      const matchKode = (item.kode_rekening || '').toLowerCase().includes(searchKeyword);
      const matchProg = (item.program_induk || '').toLowerCase().includes(searchKeyword);
      const matchKelompok = (item.nama_kelompok || '').toLowerCase().includes(searchKeyword);
      const matchKodeKel = (item.kode_kelompok || '').toLowerCase().includes(searchKeyword);
      const matchSnp = (item.snp || '').toLowerCase().includes(searchKeyword);
      if (!matchNama && !matchKode && !matchProg && !matchKelompok && !matchKodeKel && !matchSnp) {
        return false;
      }
    }

    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align: center; padding: 45px 20px; color: var(--text-muted);">
          <div style="font-size: 1.8rem; margin-bottom: 8px;">🔍</div>
          <div style="font-weight: 600; font-size: 0.95rem; color: var(--text-main);">Tidak ada pos anggaran yang sesuai kriteria</div>
          <div style="font-size: 0.8rem; margin-top: 4px;">Coba ubah kata kunci pencarian atau ganti filter Standar SNP.</div>
        </td>
      </tr>
    `;
    if (tfoot) tfoot.innerHTML = '';
    return;
  }

  // Group items by no_kelompok (1 to 35)
  const groupMap = new Map();
  filtered.forEach(item => {
    const gNo = item.no_kelompok || 999;
    if (!groupMap.has(gNo)) {
      groupMap.set(gNo, {
        no: gNo,
        kode: item.kode_kelompok || item.kode_rekening,
        nama: item.nama_kelompok || item.nama_pos,
        program_induk: item.program_induk,
        snp: item.snp,
        items: []
      });
    }
    groupMap.get(gNo).items.push(item);
  });

  // Render Groups & Sub-Items
  groupMap.forEach(g => {
    let snpBadgeClass = 'proses';
    let snpShort = 'Proses';
    const snpStr = g.snp || '';
    if (snpStr.includes('Sarana')) {
      snpBadgeClass = 'sarpras';
      snpShort = 'Sarpras';
    } else if (snpStr.includes('Pengelolaan')) {
      snpBadgeClass = 'pengelolaan';
      snpShort = 'Pengelolaan';
    } else if (snpStr.includes('Pembiayaan')) {
      snpBadgeClass = 'pembiayaan';
      snpShort = 'Pembiayaan';
    }

    const gTotalPagu = g.items.reduce((s, it) => s + (it.pagu_awal || 0), 0);
    const gTotalTerserap = g.items.reduce((s, it) => s + (it.total_terserap || 0), 0);
    const gTotalPending = g.items.reduce((s, it) => s + (it.pagu_tercadangkan || 0), 0);
    const gTotalSisa = g.items.reduce((s, it) => s + (it.sisa_pagu || 0), 0);
    const gPersen = gTotalPagu > 0 ? ((gTotalTerserap + gTotalPending) / gTotalPagu) * 100 : 0;
    const gTraffic = gPersen >= 90 ? 'red' : (gPersen >= 70 ? 'yellow' : 'green');
    let gTrafficLabel = 'AMAN';
    if (gTraffic === 'yellow') gTrafficLabel = 'WASPADA';
    if (gTraffic === 'red') gTrafficLabel = 'KRITIS';

    // Single item check: Home Visit (1), Honor Guru (33), Honor Pegawai (34), Jasa Kebersihan (35)
    // or when the group has only 1 item and item name is identical to group name
    const isSingle = g.items.length === 1 && (
      [1, 33, 34, 35].includes(g.no) ||
      g.items[0].nama_pos.trim().toLowerCase() === g.nama.trim().toLowerCase() ||
      g.items[0].kode_rekening === g.kode
    );

    if (isSingle) {
      // Direct Single Row (8 Kolom)
      const item = g.items[0];
      let itemTrafficLabel = 'AMAN';
      if (item.trafficLight === 'yellow') itemTrafficLabel = 'WASPADA';
      if (item.trafficLight === 'red') itemTrafficLabel = 'KRITIS';

      const tr = document.createElement('tr');
      tr.className = 'rkas-single-row';
      tr.innerHTML = `
        <td style="text-align: center; color: var(--text-main); font-size: 0.88rem; font-weight: 800;">
          ${g.no}
        </td>
        <td>
          <span class="kode-badge group" title="Kode Rekening RKAS">${escapeHtml(item.kode_rekening || '-')}</span>
        </td>
        <td>
          <div style="display: flex; flex-direction: column; gap: 3px;">
            <span class="snp-tag-badge ${snpBadgeClass}">${snpShort}</span>
            <span class="program-induk-cell" title="${escapeHtml(item.program_induk || '')}">${escapeHtml(item.program_induk || '-')}</span>
          </div>
        </td>
        <td>
          <div class="pos-title-wrap">
            <span class="pos-nama-main">${escapeHtml(item.nama_pos)}</span>
            <span class="vol-satuan-badge">${item.volume || 1} ${escapeHtml(item.satuan || 'kegiatan')}</span>
          </div>
          ${item.keterangan ? `<div class="pos-keterangan-sub">${escapeHtml(item.keterangan)}</div>` : ''}
        </td>
        <td style="text-align: right; font-weight: 700; color: var(--text-main); font-size: 0.88rem; white-space: nowrap;">
          ${formatRupiah(item.pagu_awal)}
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <div style="font-weight: 600; color: var(--amber); font-size: 0.85rem; white-space: nowrap;">${formatRupiah(item.total_terserap)}</div>
          ${item.pagu_tercadangkan > 0 ? `<div class="pending-cell-sub" title="Pending Review" style="white-space: nowrap;">⏳ ${formatRupiah(item.pagu_tercadangkan)}</div>` : ''}
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <div style="font-weight: 800; font-size: 0.88rem; white-space: nowrap; color: ${item.sisa_pagu <= 0 ? 'var(--rose)' : 'var(--emerald)'};">
            ${formatRupiah(item.sisa_pagu)}
          </div>
          <div class="status-cell-sub" style="white-space: nowrap;">
            <span class="traffic-mini-pill ${item.trafficLight}">
              <span class="traffic-dot"></span> ${itemTrafficLabel} (${item.persentaseTerserap}%)
            </span>
          </div>
        </td>
        <td style="text-align: center; vertical-align: middle;">
          ${canUserManagePagu() ? `
            <div class="table-action-stack">
              <button class="btn btn-secondary btn-xs" onclick="openEditPosModal(${item.id})" title="Ubah Plafon Pos">
                <i class="ti ti-edit"></i> Edit
              </button>
              ${canUserDelete() ? `
                <button class="btn btn-outline-danger btn-xs" onclick="handleDeletePosAnggaran(${item.id}, '${escapeHtml(item.nama_pos)}')" title="Hapus Pos Anggaran">
                  <i class="ti ti-trash"></i> Hapus
                </button>
              ` : ''}
            </div>
          ` : `
            <button class="btn-ajukan-pos" onclick="ajukanPosSpesifik(${item.id})" title="Ajukan Usulan RAB untuk Kegiatan Ini">
              <i class="ti ti-plus"></i> Ajukan
            </button>
          `}
        </td>
      `;
      tbody.appendChild(tr);
    } else {
      // Multi-Item Group Row (Tingkat Induk / Header Kelompok - 8 Kolom)
      const isCollapsed = searchKeyword ? false : collapsedGroups.has(g.no);

      const trGroup = document.createElement('tr');
      trGroup.className = `rkas-group-header ${isCollapsed ? 'collapsed' : ''}`;
      trGroup.onclick = () => toggleGroup(g.no);
      trGroup.title = 'Klik untuk melipat / membuka rincian sub-kegiatan';
      trGroup.innerHTML = `
        <td style="text-align: center; color: var(--text-main); font-size: 0.88rem; font-weight: 800;">
          ${g.no}
        </td>
        <td>
          <span class="kode-badge group" title="Kode Kelompok">${escapeHtml(g.kode || '-')}</span>
        </td>
        <td>
          <div style="display: flex; flex-direction: column; gap: 3px;">
            <span class="snp-tag-badge ${snpBadgeClass}">${snpShort}</span>
            <span class="program-induk-cell" title="${escapeHtml(g.program_induk || '')}">${escapeHtml(g.program_induk || '-')}</span>
          </div>
        </td>
        <td>
          <div style="font-size: 0.88rem; font-weight: 800; color: #0f172a; display: flex; align-items: center; gap: 8px;">
            <button type="button" class="group-toggle-btn" onclick="event.stopPropagation(); toggleGroup(${g.no})">
              <i class="ti ti-chevron-${isCollapsed ? 'right' : 'down'}"></i>
            </button>
            <span>📁 ${escapeHtml(g.nama)}</span>
            <span class="badge-child-count">
              <span class="badge-count-num">${g.items.length}</span>
              <span class="badge-count-text">Rincian</span>
            </span>
          </div>
        </td>
        <td style="text-align: right; font-weight: 800; color: var(--text-main); font-size: 0.9rem; white-space: nowrap;">
          ${formatRupiah(gTotalPagu)}
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <div style="font-weight: 700; color: var(--amber); font-size: 0.86rem; white-space: nowrap;">${formatRupiah(gTotalTerserap)}</div>
          ${gTotalPending > 0 ? `<div class="pending-cell-sub" title="Total Pending Review" style="white-space: nowrap;">⏳ ${formatRupiah(gTotalPending)}</div>` : ''}
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <div style="font-weight: 800; font-size: 0.9rem; white-space: nowrap; color: ${gTotalSisa <= 0 ? 'var(--rose)' : 'var(--emerald)'};">
            ${formatRupiah(gTotalSisa)}
          </div>
          <div class="status-cell-sub" style="white-space: nowrap;">
            <span class="traffic-mini-pill ${gTraffic}">
              <span class="traffic-dot"></span> ${gTrafficLabel} (${Math.round(gPersen)}%)
            </span>
          </div>
        </td>
        <td style="text-align: center;">
          <button type="button" class="btn-toggle-text" onclick="event.stopPropagation(); toggleGroup(${g.no})">
            ${isCollapsed ? '▶ Buka' : '▼ Tutup'}
          </button>
        </td>
      `;
      tbody.appendChild(trGroup);

      // Render Sub-Rows (Rincian Kegiatan Tingkat 2 - 8 Kolom)
      if (!isCollapsed) {
        g.items.forEach((item, cIdx) => {
          let itemTrafficLabel = 'AMAN';
          if (item.trafficLight === 'yellow') itemTrafficLabel = 'WASPADA';
          if (item.trafficLight === 'red') itemTrafficLabel = 'KRITIS';

          const trChild = document.createElement('tr');
          trChild.className = 'rkas-child-row';
          trChild.innerHTML = `
            <td style="text-align: center;"></td>
            <td>
              <span class="kode-badge sub" title="Kode Sub-Kegiatan">${escapeHtml(item.kode_rekening || '-')}</span>
            </td>
            <td>
              <span class="snp-tag-badge dim ${snpBadgeClass}" title="${escapeHtml(item.program_induk || '')}">${snpShort}</span>
            </td>
            <td>
              <div class="child-indent-wrap">
                <span class="child-bullet">•</span>
                <div style="flex: 1;">
                  <div class="pos-title-wrap">
                    <span class="child-item-title">${escapeHtml(item.nama_pos)}</span>
                    <span class="vol-satuan-badge">${item.volume || 1} ${escapeHtml(item.satuan || 'kegiatan')}</span>
                  </div>
                  ${item.keterangan ? `<div class="child-item-sub">${escapeHtml(item.keterangan)}</div>` : ''}
                </div>
              </div>
            </td>
            <td style="text-align: right; font-weight: 600; color: var(--text-main); font-size: 0.86rem; white-space: nowrap;">
              ${formatRupiah(item.pagu_awal)}
            </td>
            <td style="text-align: right; white-space: nowrap;">
              <div style="font-weight: 600; color: var(--amber); font-size: 0.84rem; white-space: nowrap;">${formatRupiah(item.total_terserap)}</div>
              ${item.pagu_tercadangkan > 0 ? `<div class="pending-cell-sub" title="Pending Review" style="white-space: nowrap;">⏳ ${formatRupiah(item.pagu_tercadangkan)}</div>` : ''}
            </td>
            <td style="text-align: right; white-space: nowrap;">
              <div style="font-weight: 700; font-size: 0.86rem; white-space: nowrap; color: ${item.sisa_pagu <= 0 ? 'var(--rose)' : 'var(--emerald)'};">
                ${formatRupiah(item.sisa_pagu)}
              </div>
              <div class="status-cell-sub" style="white-space: nowrap;">
                <span class="traffic-mini-pill ${item.trafficLight}">
                  <span class="traffic-dot"></span> ${itemTrafficLabel} (${item.persentaseTerserap}%)
                </span>
              </div>
            </td>
            <td style="text-align: center; vertical-align: middle;">
              ${canUserManagePagu() ? `
                <div class="table-action-stack">
                  <button class="btn btn-secondary btn-xs" onclick="openEditPosModal(${item.id})" title="Ubah Plafon Pos">
                    <i class="ti ti-edit"></i> Edit
                  </button>
                  ${canUserDelete() ? `
                    <button class="btn btn-outline-danger btn-xs" onclick="handleDeletePosAnggaran(${item.id}, '${escapeHtml(item.nama_pos)}')" title="Hapus Pos Anggaran">
                      <i class="ti ti-trash"></i> Hapus
                    </button>
                  ` : ''}
                </div>
              ` : `
                <button class="btn-ajukan-pos" onclick="ajukanPosSpesifik(${item.id})" title="Ajukan Usulan RAB untuk Kegiatan Ini">
                  <i class="ti ti-plus"></i> Ajukan
                </button>
              `}
            </td>
          `;
          tbody.appendChild(trChild);
        });
      }
    }
  });

  // Calculate & Render Footer Totals (8 Kolom)
  if (tfoot) {
    const totalPagu = filtered.reduce((s, it) => s + (it.pagu_awal || 0), 0);
    const totalTerserap = filtered.reduce((s, it) => s + (it.total_terserap || 0), 0);
    const totalPending = filtered.reduce((s, it) => s + (it.pagu_tercadangkan || 0), 0);
    const totalSisa = filtered.reduce((s, it) => s + (it.sisa_pagu || 0), 0);
    const totalPersen = totalPagu > 0 ? Math.round(((totalTerserap + totalPending) / totalPagu) * 100) : 0;

    tfoot.innerHTML = `
      <tr>
        <td colspan="4" style="text-align: right; font-weight: 700; font-size: 0.85rem; letter-spacing: 0.5px; text-transform: uppercase;">
          Sub-Total (${groupMap.size} Kelompok / ${filtered.length} Rincian) :
        </td>
        <td style="text-align: right; font-weight: 800; color: var(--primary); font-size: 0.9rem; white-space: nowrap;">
          ${formatRupiah(totalPagu)}
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <div style="font-weight: 700; color: var(--amber); font-size: 0.88rem; white-space: nowrap;">${formatRupiah(totalTerserap)}</div>
          ${totalPending > 0 ? `<div class="pending-cell-sub" title="Total Pending Review" style="white-space: nowrap;">⏳ ${formatRupiah(totalPending)}</div>` : ''}
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <div style="font-weight: 800; color: var(--emerald); font-size: 0.9rem; white-space: nowrap;">${formatRupiah(totalSisa)}</div>
          <div class="status-cell-sub" style="font-size: 0.72rem; font-weight: 700; color: var(--text-muted); white-space: nowrap;">
            Serapan: ${totalPersen}%
          </div>
        </td>
        <td></td>
      </tr>
    `;
  }

  // Aktifkan drag-to-scroll di mana saja pada tabel
  if (typeof enableDragToScroll === 'function') {
    enableDragToScroll();
  }
}

function filterBySnp(snp) {
  selectedSnpFilter = snp;
  const select = document.getElementById('filterSnpSelect');
  if (select && select.value !== snp) {
    select.value = snp;
  }
  document.querySelectorAll('.snp-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.snp === snp);
  });
  renderPosAnggaranTable();
}

function handlePosSearch(val) {
  searchKeyword = (val || '').trim().toLowerCase();
  const btnClear = document.getElementById('btnClearSearch');
  if (btnClear) {
    btnClear.style.display = searchKeyword ? 'inline-block' : 'none';
  }
  renderPosAnggaranTable();
}

function clearPosSearch() {
  const input = document.getElementById('searchPosInput');
  if (input) input.value = '';
  handlePosSearch('');
}

function handleTrafficFilter(val) {
  selectedTrafficFilter = val || 'ALL';
  renderPosAnggaranTable();
}

function ajukanPosSpesifik(id) {
  switchView('ajukan');
  const filterInput = document.getElementById('filterPosDropdownInput');
  if (filterInput) filterInput.value = '';
  populatePosDropdown('');
  const select = document.getElementById('selectPosAnggaran');
  if (select) {
    select.value = String(id);
    handlePosSelected();
  }
}

async function handleSyncRkasExcel() {
  if (!canUserManagePagu()) {
    alert('Akses Ditolak: Hanya Analisis SDM Aparatur dan Kepala Sekolah yang berhak menyinkronkan data RKAS.');
    return;
  }
  if (!confirm('Apakah Anda yakin ingin menyinkronkan ulang data pagu dari file Excel data_luar/rkas.xlsx?')) {
    return;
  }
  const btn = document.getElementById('btnSyncRkas');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader spin-icon"></i> Menyinkronkan...';
  }
  try {
    const res = await fetch('/api/pos-anggaran/sync-rkas', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showNotification(`✓ ${data.message} (${data.count} pos diimpor)`);
      await loadSummaryStats();
      await loadPosAnggaran();
    } else {
      alert(`Gagal sinkronisasi: ${data.message}`);
    }
  } catch (err) {
    console.error('Error syncing RKAS:', err);
    alert('Terjadi kesalahan koneksi saat sinkronisasi.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="ti ti-refresh" style="font-size: 1rem;"></i> Sync Excel RKAS';
    }
  }
}

// Populate Pos Anggaran Dropdown in Proposal Form (Grouped by Tingkat Kelompok)
function populatePosDropdown(filterText = '') {
  const select = document.getElementById('selectPosAnggaran');
  if (!select) return;
  const selectedVal = select.value;
  select.innerHTML = '<option value="">-- Pilih Pos Anggaran RKAS --</option>';

  const kw = (filterText || '').trim().toLowerCase();
  const list = kw
    ? currentPosList.filter(p =>
        (p.nama_pos || '').toLowerCase().includes(kw) ||
        (p.kode_rekening || '').toLowerCase().includes(kw) ||
        (p.nama_kelompok || '').toLowerCase().includes(kw) ||
        (p.kode_kelompok || '').toLowerCase().includes(kw) ||
        (p.program_induk || '').toLowerCase().includes(kw) ||
        (p.snp || '').toLowerCase().includes(kw)
      )
    : currentPosList;

  // Group by no_kelompok
  const groups = new Map();
  list.forEach(pos => {
    const gKey = pos.no_kelompok || 999;
    if (!groups.has(gKey)) {
      const gKode = pos.kode_kelompok ? `[${pos.kode_kelompok}] ` : '';
      const gNama = pos.nama_kelompok || pos.program_induk || 'Kelompok Umum';
      groups.set(gKey, {
        label: `${gKode}${gNama}`,
        items: []
      });
    }
    groups.get(gKey).items.push(pos);
  });

  groups.forEach(grp => {
    const optgroup = document.createElement('optgroup');
    optgroup.label = grp.label;
    grp.items.forEach(pos => {
      const opt = document.createElement('option');
      opt.value = pos.id;
      const kodePrefix = pos.kode_rekening ? `[${pos.kode_rekening}] ` : '';
      opt.textContent = `${kodePrefix}${pos.nama_pos} (Sisa: ${formatRupiah(pos.sisa_pagu)})`;
      if (selectedVal && Number(selectedVal) === pos.id) {
        opt.selected = true;
      }
      optgroup.appendChild(opt);
    });
    select.appendChild(optgroup);
  });

  syncRkasComboboxFromSelect();
}

let rkasActiveIndex = -1;

function getFilteredRkasList(filterText) {
  const kw = (filterText || '').trim().toLowerCase();
  if (!kw) return currentPosList;
  const terms = kw.split(/\s+/).filter(Boolean);
  return currentPosList.filter(p => {
    const hay = [
      p.nama_pos,
      p.kode_rekening,
      p.nama_kelompok,
      p.kode_kelompok,
      p.program_induk,
      p.snp
    ].filter(Boolean).join(' ').toLowerCase();
    return terms.every(t => hay.includes(t));
  });
}

function renderRkasDropdown(filterText = '') {
  const listEl = document.getElementById('rkasDropdownList');
  const select = document.getElementById('selectPosAnggaran');
  if (!listEl) return;

  const list = getFilteredRkasList(filterText);
  const selectedVal = select ? Number(select.value) : 0;
  rkasActiveIndex = -1;

  if (list.length === 0) {
    listEl.innerHTML = `<div class="rkas-empty-state">Tidak ada Pos Anggaran RKAS yang cocok dengan kata "<strong>${escapeHtml(filterText)}</strong>".</div>`;
    return;
  }

  const groups = new Map();
  list.forEach(pos => {
    const gKey = pos.no_kelompok || 999;
    if (!groups.has(gKey)) {
      const gKode = pos.kode_kelompok ? `[${pos.kode_kelompok}] ` : '';
      const gNama = pos.nama_kelompok || pos.program_induk || 'Kelompok Umum';
      groups.set(gKey, { label: `${gKode}${gNama}`, items: [] });
    }
    groups.get(gKey).items.push(pos);
  });

  let html = '';
  groups.forEach(grp => {
    html += `<div class="rkas-group-label">${escapeHtml(grp.label)}</div>`;
    grp.items.forEach(pos => {
      const kodePrefix = pos.kode_rekening ? `<span class="rkas-kode-tag">${escapeHtml(pos.kode_rekening)}</span> ` : '';
      const isSelected = selectedVal && selectedVal === pos.id;
      html += `
        <button type="button" class="rkas-option-item ${isSelected ? 'is-selected' : ''}" data-pos-id="${pos.id}" onclick="selectRkasOption(${pos.id})">
          <div class="rkas-option-main">${kodePrefix}${escapeHtml(pos.nama_pos)}</div>
          <div class="rkas-option-meta">Sisa Pagu: <strong>${formatRupiah(pos.sisa_pagu)}</strong></div>
        </button>
      `;
    });
  });

  listEl.innerHTML = html;
}

function openRkasDropdown() {
  const listEl = document.getElementById('rkasDropdownList');
  const input = document.getElementById('inputSearchPosAnggaran');
  if (!listEl || !input) return;
  const select = document.getElementById('selectPosAnggaran');
  // Jika sudah ada item terpilih dan input masih menampilkan teks pilihan lengkap, tampilkan semua opsi saat fokus
  const selPos = select && select.value ? currentPosList.find(p => p.id === Number(select.value)) : null;
  const query = selPos && input.value.includes(selPos.nama_pos) ? '' : input.value;
  renderRkasDropdown(query);
  listEl.style.display = 'block';
}
window.openRkasDropdown = openRkasDropdown;

function closeRkasDropdown() {
  const listEl = document.getElementById('rkasDropdownList');
  if (listEl) listEl.style.display = 'none';
}
window.closeRkasDropdown = closeRkasDropdown;

function filterRkasCombobox(val) {
  const listEl = document.getElementById('rkasDropdownList');
  const clearBtn = document.getElementById('btnClearRkasSearch');
  if (clearBtn) clearBtn.style.display = val ? 'flex' : 'none';
  renderRkasDropdown(val);
  if (listEl) listEl.style.display = 'block';
}
window.filterRkasCombobox = filterRkasCombobox;

function selectRkasOption(posId) {
  const select = document.getElementById('selectPosAnggaran');
  const input = document.getElementById('inputSearchPosAnggaran');
  const clearBtn = document.getElementById('btnClearRkasSearch');
  const pos = currentPosList.find(p => p.id === Number(posId));
  if (!select || !pos) return;

  select.value = String(pos.id);
  const kodePrefix = pos.kode_rekening ? `[${pos.kode_rekening}] ` : '';
  if (input) input.value = `${kodePrefix}${pos.nama_pos} (Sisa: ${formatRupiah(pos.sisa_pagu)})`;
  if (clearBtn) clearBtn.style.display = 'flex';
  closeRkasDropdown();
  handlePosSelected();
}
window.selectRkasOption = selectRkasOption;

function clearRkasSelection() {
  const select = document.getElementById('selectPosAnggaran');
  const input = document.getElementById('inputSearchPosAnggaran');
  const clearBtn = document.getElementById('btnClearRkasSearch');
  if (select) select.value = '';
  if (input) {
    input.value = '';
    input.focus();
  }
  if (clearBtn) clearBtn.style.display = 'none';
  handlePosSelected();
  renderRkasDropdown('');
  const listEl = document.getElementById('rkasDropdownList');
  if (listEl) listEl.style.display = 'block';
}
window.clearRkasSelection = clearRkasSelection;

function syncRkasComboboxFromSelect() {
  const select = document.getElementById('selectPosAnggaran');
  const input = document.getElementById('inputSearchPosAnggaran');
  const clearBtn = document.getElementById('btnClearRkasSearch');
  if (!select || !input) return;
  const posId = Number(select.value);
  const pos = posId ? currentPosList.find(p => p.id === posId) : null;
  if (pos) {
    const kodePrefix = pos.kode_rekening ? `[${pos.kode_rekening}] ` : '';
    input.value = `${kodePrefix}${pos.nama_pos} (Sisa: ${formatRupiah(pos.sisa_pagu)})`;
    if (clearBtn) clearBtn.style.display = 'flex';
  } else {
    input.value = '';
    if (clearBtn) clearBtn.style.display = 'none';
  }
}
window.syncRkasComboboxFromSelect = syncRkasComboboxFromSelect;

function handleRkasSearchKeydown(e) {
  const listEl = document.getElementById('rkasDropdownList');
  if (!listEl) return;
  const items = Array.from(listEl.querySelectorAll('.rkas-option-item'));
  if (e.key === 'Escape') {
    closeRkasDropdown();
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (listEl.style.display === 'none') openRkasDropdown();
    if (items.length === 0) return;
    rkasActiveIndex = (rkasActiveIndex + 1) % items.length;
    items.forEach((el, idx) => el.classList.toggle('is-active', idx === rkasActiveIndex));
    items[rkasActiveIndex].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (items.length === 0) return;
    rkasActiveIndex = rkasActiveIndex <= 0 ? items.length - 1 : rkasActiveIndex - 1;
    items.forEach((el, idx) => el.classList.toggle('is-active', idx === rkasActiveIndex));
    items[rkasActiveIndex].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && listEl.style.display !== 'none') {
    if (items.length > 0) {
      e.preventDefault();
      const target = rkasActiveIndex >= 0 ? items[rkasActiveIndex] : items[0];
      const pid = Number(target.getAttribute('data-pos-id'));
      if (pid) selectRkasOption(pid);
    }
  }
}
window.handleRkasSearchKeydown = handleRkasSearchKeydown;

document.addEventListener('click', (e) => {
  const wrap = document.getElementById('rkasComboboxWrap');
  if (wrap && !wrap.contains(e.target)) {
    closeRkasDropdown();
  }
});

function handleFilterPosDropdown(keyword) {
  populatePosDropdown(keyword);
}

// --- 4. FASE 2: DYNAMIC RAB LINE ITEMS & BUDGET VALIDATION ---

const RAB_STANDARD_KATEGORI = [
  'Perlengkapan',
  'Konsumsi Snack',
  'Konsumsi Makan',
  'Honorarium',
  'Transportasi',
  'Administrasi',
  'Pendaftaran',
  'Akomodasi',
  'Sewa',
  'Dokumentasi'
];

function handleKategoriChange(selectEl) {
  const cell = selectEl.closest('td');
  const wrap = cell.querySelector('.excel-custom-kat-wrap');
  const customInput = cell.querySelector('.item-kategori-custom');
  if (selectEl.value === '__CUSTOM__') {
    selectEl.style.display = 'none';
    wrap.style.display = 'flex';
    customInput.required = true;
    customInput.focus();
  }
}

function resetKategoriSelect(btn) {
  const cell = btn.closest('td');
  const selectEl = cell.querySelector('.item-kategori');
  const wrap = cell.querySelector('.excel-custom-kat-wrap');
  const customInput = cell.querySelector('.item-kategori-custom');
  customInput.value = '';
  customInput.required = false;
  wrap.style.display = 'none';
  selectEl.value = 'Perlengkapan';
  selectEl.style.display = '';
  selectEl.focus();
}

function getRowKategori(row) {
  const selectEl = row.querySelector('.item-kategori');
  if (selectEl && selectEl.value === '__CUSTOM__') {
    const customInput = row.querySelector('.item-kategori-custom');
    return customInput ? customInput.value.trim() : '';
  }
  return selectEl ? selectEl.value : 'Perlengkapan';
}

function addItemRow(defaults = {}) {
  const container = document.getElementById('rabItemsContainer');
  const rowCount = container.children.length + 1;
  const katVal = defaults.kategori || 'Perlengkapan';
  const isCustomKat = Boolean(defaults.kategori && !RAB_STANDARD_KATEGORI.includes(defaults.kategori));

  const row = document.createElement('tr');
  row.className = 'item-row-card';
  row.innerHTML = `
    <td class="excel-cell-no">
      <span class="item-index-badge">${rowCount}</span>
    </td>
    <td>
      <select class="excel-input item-kategori" onchange="handleKategoriChange(this)" style="${isCustomKat ? 'display:none;' : ''}">
        <option value="Perlengkapan" ${katVal === 'Perlengkapan' ? 'selected' : ''}>Perlengkapan</option>
        <option value="Konsumsi Snack" ${katVal === 'Konsumsi Snack' ? 'selected' : ''}>Konsumsi Snack</option>
        <option value="Konsumsi Makan" ${katVal === 'Konsumsi Makan' ? 'selected' : ''}>Konsumsi Makan</option>
        <option value="Honorarium" ${katVal === 'Honorarium' ? 'selected' : ''}>Honorarium / Juri / Pemateri</option>
        <option value="Transportasi" ${katVal === 'Transportasi' ? 'selected' : ''}>Transportasi / Sewa Kendaraan</option>
        <option value="Administrasi" ${katVal === 'Administrasi' ? 'selected' : ''}>Administrasi &amp; Cetak</option>
        <option value="Pendaftaran" ${katVal === 'Pendaftaran' ? 'selected' : ''}>Biaya Pendaftaran / Lomba</option>
        <option value="Akomodasi" ${katVal === 'Akomodasi' ? 'selected' : ''}>Akomodasi / Penginapan</option>
        <option value="Sewa" ${katVal === 'Sewa' ? 'selected' : ''}>Sewa Tempat / Alat / Sound</option>
        <option value="Dokumentasi" ${katVal === 'Dokumentasi' ? 'selected' : ''}>Publikasi &amp; Dokumentasi</option>
        <option value="__CUSTOM__" ${isCustomKat ? 'selected' : ''}>+ Lainnya (Ketik Sendiri)...</option>
      </select>
      <div class="excel-custom-kat-wrap" style="display: ${isCustomKat ? 'flex' : 'none'}; align-items: center; gap: 3px;">
        <input type="text" class="excel-input item-kategori-custom" placeholder="Tulis kategori..." value="${isCustomKat ? katVal : ''}" ${isCustomKat ? 'required' : ''}>
        <button type="button" class="btn-excel-kat-reset" onclick="resetKategoriSelect(this)" title="Kembali ke daftar kategori">
          <i class="ti ti-x"></i>
        </button>
      </div>
    </td>
    <td>
      <input type="text" class="excel-input item-deskripsi" placeholder="Cth: Snack Rapat Panitia (20 Orang)" value="${defaults.deskripsi || ''}" required>
    </td>
    <td>
      <input type="number" class="excel-input excel-input-center item-volume" min="1" step="1" value="${defaults.volume || 1}" required oninput="handleRowInput(this)">
    </td>
    <td>
      <input type="text" class="excel-input item-satuan" placeholder="Porsi/Kotak" value="${defaults.satuan || 'Porsi'}" required>
    </td>
    <td>
      <input type="text" inputmode="numeric" class="excel-input excel-input-right item-harga rupiah-input" placeholder="15.000" value="${defaults.harga_satuan ? Number(defaults.harga_satuan).toLocaleString('id-ID') : '0'}" required oninput="formatCurrencyInput(this); handleRowInput(this)">
    </td>
    <td class="excel-cell-subtotal">
      <span class="item-subtotal-display">Rp 0</span>
    </td>
    <td class="excel-cell-action">
      <button type="button" class="btn-excel-remove" onclick="removeItemRow(this)" title="Hapus baris ini">
        <i class="ti ti-trash"></i>
      </button>
    </td>
  `;

  container.appendChild(row);
  updateItemRowIndices();
  calculateRowSubtotal(row);
  calculateGrandTotal();
}

function removeItemRow(btn) {
  const container = document.getElementById('rabItemsContainer');
  if (container.children.length <= 1) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'warning',
        title: 'Minimal 1 Item',
        text: 'Minimal harus ada 1 baris rincian belanja dalam proposal usulan kegiatan.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Minimal harus ada 1 baris rincian belanja dalam proposal.');
    }
    return;
  }
  const card = btn.closest('.item-row-card');
  card.remove();
  updateItemRowIndices();
  calculateGrandTotal();
}

function updateItemRowIndices() {
  const container = document.getElementById('rabItemsContainer');
  const cards = container.querySelectorAll('.item-row-card');
  document.getElementById('itemCountBadge').textContent = `${cards.length} Item`;
  cards.forEach((card, idx) => {
    const badge = card.querySelector('.item-index-badge');
    if (badge) badge.textContent = idx + 1;
  });
}

function handleRowInput(input) {
  const card = input.closest('.item-row-card');
  calculateRowSubtotal(card);
  calculateGrandTotal();
}

function calculateRowSubtotal(card) {
  const vol = Number(card.querySelector('.item-volume').value) || 0;
  const harga = parseRupiahInput(card.querySelector('.item-harga').value);
  const subtotal = vol * harga;
  card.querySelector('.item-subtotal-display').textContent = formatRupiah(subtotal);
  card.dataset.subtotal = subtotal;
}

function handlePosSelected() {
  calculateGrandTotal();
}

function calculateGrandTotal() {
  const container = document.getElementById('rabItemsContainer');
  const cards = container.querySelectorAll('.item-row-card');
  let grandTotal = 0;

  cards.forEach(card => {
    const vol = Number(card.querySelector('.item-volume').value) || 0;
    const harga = parseRupiahInput(card.querySelector('.item-harga').value);
    grandTotal += (vol * harga);
  });

  document.getElementById('displayGrandTotal').textContent = formatRupiah(grandTotal);

  // Validasi Traffic Light terhadap Pos Anggaran Terpilih
  const selectPos = document.getElementById('selectPosAnggaran');
  const posId = Number(selectPos.value);
  const alertBox = document.getElementById('liveBudgetAlertBox');
  const alertText = document.getElementById('liveBudgetAlertText');
  const btnSubmit = document.getElementById('btnSubmitProposal');

  if (!posId) {
    alertBox.style.display = 'flex';
    alertBox.className = 'live-budget-alert';
    alertBox.style.background = 'rgba(255,255,255,0.05)';
    alertBox.style.borderColor = 'var(--border-subtle)';
    alertText.innerHTML = 'Silakan pilih <strong>Pos Anggaran</strong> di atas untuk memantau sisa pagu belanja.';
    btnSubmit.disabled = false;
    return;
  }

  const pos = currentPosList.find(p => p.id === posId);
  if (!pos) return;

  alertBox.style.display = 'flex';

  if (grandTotal <= 0) {
    alertBox.className = 'live-budget-alert safe';
    alertText.innerHTML = `Sisa pagu aktif pada <strong>${pos.nama_pos}</strong> adalah <strong>${formatRupiah(pos.sisa_pagu)}</strong>. Masukkan rincian belanja.`;
    btnSubmit.disabled = false;
  } else if (grandTotal <= pos.sisa_pagu) {
    const sisaSetelah = pos.sisa_pagu - grandTotal;
    alertBox.className = 'live-budget-alert safe';
    alertText.innerHTML = `
      🟢 <strong>Usulan Anggaran Aman:</strong> Total ajuan <strong>${formatRupiah(grandTotal)}</strong> masih dalam batas sisa pagu.
      <br><span style="font-size:0.75rem; color: #065f46; font-weight:600;">Estimasi sisa pagu setelah usulan ini disetujui: ${formatRupiah(sisaSetelah)}</span>
    `;
    btnSubmit.disabled = false;
  } else {
    const overBudget = grandTotal - pos.sisa_pagu;
    alertBox.className = 'live-budget-alert overbudget';
    alertText.innerHTML = `
      🔴 <strong>PERINGATAN OVER-BUDGET:</strong> Total ajuan <strong>${formatRupiah(grandTotal)}</strong> melebihi sisa pagu aktif (<strong>${formatRupiah(pos.sisa_pagu)}</strong>).
      <br><span style="font-weight:700;">Kelebihan dana: ${formatRupiah(overBudget)}</span>. Mohon sesuaikan volume atau harga satuan sebelum mengirim usulan.
    `;
    btnSubmit.disabled = true; // Kunci tombol simpan (Zero-Leakage Budgeting)
  }
}

// Submit Proposal Form
async function handleSubmitProposal(e) {
  e.preventDefault();

  const selectPos = document.getElementById('selectPosAnggaran');
  const posId = selectPos.value;
  if (!posId) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'warning',
        title: 'Pilih Pos Anggaran',
        text: 'Harap pilih Pos Anggaran yang dibebani terlebih dahulu sebelum mengirim usulan.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Harap pilih Pos Anggaran yang dibebani.');
    }
    return;
  }

  const container = document.getElementById('rabItemsContainer');
  const cards = container.querySelectorAll('.item-row-card');
  const items = [];

  for (const card of cards) {
    const kategori = getRowKategori(card);
    const deskripsi = card.querySelector('.item-deskripsi').value.trim();
    const volume = Number(card.querySelector('.item-volume').value) || 0;
    const satuan = card.querySelector('.item-satuan').value.trim();
    const harga_satuan = parseRupiahInput(card.querySelector('.item-harga').value);

    if (!kategori) {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'warning',
          title: 'Kategori Kosong',
          text: 'Harap tulis nama kategori belanja atau pilih dari daftar yang tersedia.',
          confirmButtonColor: '#059669'
        });
      } else {
        alert('Kategori belanja tidak boleh kosong.');
      }
      return;
    }

    if (!deskripsi) {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'warning',
          title: 'Deskripsi Item Kosong',
          text: 'Deskripsi item belanja tidak boleh kosong. Harap lengkapi uraian seluruh rincian barang/jasa.',
          confirmButtonColor: '#059669'
        });
      } else {
        alert('Deskripsi item belanja tidak boleh kosong.');
      }
      return;
    }

    items.push({ kategori, deskripsi, volume, satuan, harga_satuan });
  }

  const payload = {
    pos_anggaran_id: Number(posId),
    nama_kegiatan: document.getElementById('inputNamaKegiatan').value.trim(),
    bidang_kegiatan: (document.getElementById('selectBidangKegiatan') || {}).value || 'KESISWAAN',
    latar_belakang: getRichTextValue('inputLatarBelakang'),
    tanggal_mulai: document.getElementById('inputTglMulai').value,
    tanggal_selesai: document.getElementById('inputTglSelesai').value,
    items
  };

  const totalDiajukan = items.reduce((sum, it) => sum + ((Number(it.volume) || 0) * (Number(it.harga_satuan) || 0)), 0);
  const posObj = currentPosList.find(p => p.id === Number(posId));
  const posLabel = posObj ? posObj.nama_pos : 'Pos RKAS Terpilih';

  if (typeof Swal !== 'undefined') {
    const confirmRes = await Swal.fire({
      icon: 'question',
      title: 'Kirim Usulan RAB ke Bendahara?',
      html: `
        <div style="text-align: left; font-size: 0.85rem; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; margin-top: 8px;">
          <div style="margin-bottom: 6px;"><strong>Kegiatan:</strong> ${escapeHtml(payload.nama_kegiatan)}</div>
          <div style="margin-bottom: 6px;"><strong>Pos RKAS:</strong> ${escapeHtml(posLabel)}</div>
          <div style="margin-bottom: 6px;"><strong>Jumlah Rincian:</strong> ${items.length} Item Belanja</div>
          <div><strong>Total Anggaran:</strong> <span style="color: #059669; font-weight: 800;">${formatRupiah(totalDiajukan)}</span></div>
        </div>
        <p style="font-size: 0.78rem; color: #64748b; margin-top: 10px; margin-bottom: 0;">Pastikan rincian kegiatan dan nominal belanja sudah sesuai sebelum diteruskan ke Bendahara.</p>
      `,
      showCancelButton: true,
      confirmButtonColor: '#059669',
      cancelButtonColor: '#64748b',
      confirmButtonText: 'Ya, Kirim ke Bendahara',
      cancelButtonText: 'Periksa Lagi'
    });
    if (!confirmRes.isConfirmed) return;
  } else {
    if (!confirm(`Kirim usulan "${payload.nama_kegiatan}" sebesar ${formatRupiah(totalDiajukan)} ke Bendahara?`)) {
      return;
    }
  }

  const btnSubmit = document.getElementById('btnSubmitProposal');
  btnSubmit.disabled = true;
  btnSubmit.textContent = 'Mengirim Usulan...';

  if (typeof Swal !== 'undefined') {
    Swal.fire({
      title: 'Mengirim Usulan RAB...',
      text: 'Mendaftarkan usulan ke sistem dan mencadangkan pagu anggaran...',
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading()
    });
  }

  try {
    const res = await fetch('/api/pengajuan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (data.success) {
      if (typeof Swal !== 'undefined') {
        await Swal.fire({
          icon: 'success',
          title: 'Usulan Berhasil Dikirim!',
          text: data.message,
          confirmButtonColor: '#059669',
          confirmButtonText: 'Buka Riwayat Proposal'
        });
      } else {
        showNotification(`🎉 ${data.message}`);
      }
      clearProposalDraft(false);
      document.getElementById('formPengajuanRab').reset();
      setRichTextValue('inputLatarBelakang', '');
      const selBidangAfterReset = document.getElementById('selectBidangKegiatan');
      if (selBidangAfterReset && currentUser && typeof detectDefaultBidang === 'function') {
        selBidangAfterReset.value = detectDefaultBidang(currentUser.unit_bagian);
      }
      // Reset items ke 1 baris
      container.innerHTML = '';
      addItemRow();
      // Refresh data pagu & buka tab riwayat
      await loadSummaryStats();
      await loadPosAnggaran();
      switchView('riwayat');
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: 'Gagal Mengajukan Proposal',
          text: data.message || 'Gagal mengajukan proposal.',
          confirmButtonColor: '#059669'
        });
      } else {
        alert(data.message || 'Gagal mengajukan proposal.');
      }
    }
  } catch (err) {
    console.error('Error submitting proposal:', err);
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Kesalahan Jaringan',
        text: 'Terjadi kesalahan jaringan atau server saat mengirimkan usulan.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Terjadi kesalahan koneksi.');
    }
  } finally {
    btnSubmit.disabled = false;
    btnSubmit.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"></path>
      </svg>
      Kirim Usulan RAB
    `;
  }
}

function getProposalDraftKey() {
  const uid = currentUser && currentUser.id ? currentUser.id : 'guest';
  return `rab_proposal_draft_${uid}`;
}

function collectProposalFormDraft() {
  const container = document.getElementById('rabItemsContainer');
  const rows = container ? container.querySelectorAll('.item-row-card') : [];
  const items = [];
  rows.forEach(row => {
    items.push({
      kategori: getRowKategori(row) || 'Perlengkapan',
      deskripsi: (row.querySelector('.item-deskripsi')?.value || '').trim(),
      volume: Number(row.querySelector('.item-volume')?.value) || 1,
      satuan: (row.querySelector('.item-satuan')?.value || 'Porsi').trim(),
      harga_satuan: parseRupiahInput(row.querySelector('.item-harga')?.value || '0')
    });
  });

  return {
    pos_anggaran_id: (document.getElementById('selectPosAnggaran')?.value || ''),
    nama_kegiatan: (document.getElementById('inputNamaKegiatan')?.value || ''),
    bidang_kegiatan: (document.getElementById('selectBidangKegiatan')?.value || 'KESISWAAN'),
    latar_belakang: getRichTextValue('inputLatarBelakang'),
    tanggal_mulai: (document.getElementById('inputTglMulai')?.value || ''),
    tanggal_selesai: (document.getElementById('inputTglSelesai')?.value || ''),
    items,
    saved_at: new Date().toISOString()
  };
}

function saveProposalDraft() {
  const draft = collectProposalFormDraft();
  try {
    localStorage.setItem(getProposalDraftKey(), JSON.stringify(draft));
  } catch (err) {
    console.warn('Gagal menyimpan draft RAB:', err);
  }
  updateProposalDraftBanner(draft.saved_at);

  if (typeof Swal !== 'undefined') {
    Swal.fire({
      icon: 'success',
      title: 'Draft Usulan Tersimpan!',
      text: 'Isian formulir dan tabel rincian belanja sudah disimpan sementara. Anda dapat melanjutkan kapan saja tanpa kehilangan data.',
      confirmButtonColor: '#059669',
      timer: 2600,
      showConfirmButton: true,
      confirmButtonText: 'OK'
    });
  } else {
    showNotification('✓ Draft usulan RAB berhasil disimpan.');
  }
}
window.saveProposalDraft = saveProposalDraft;

function updateProposalDraftBanner(savedAtIso) {
  const banner = document.getElementById('rabDraftBanner');
  const textEl = document.getElementById('rabDraftBannerText');
  if (!banner) return;
  if (!savedAtIso) {
    banner.style.display = 'none';
    return;
  }
  let timeLabel = '';
  try {
    timeLabel = new Date(savedAtIso).toLocaleString('id-ID', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  } catch (_) {}
  if (textEl) {
    textEl.textContent = `Melanjutkan draft usulan RAB tersimpan${timeLabel ? ` (${timeLabel})` : ''}.`;
  }
  banner.style.display = 'flex';
}

let hasRestoredProposalDraft = false;
function restoreProposalDraft(force = false) {
  if (hasRestoredProposalDraft && !force) return;
  let raw = null;
  try {
    raw = localStorage.getItem(getProposalDraftKey());
  } catch (_) {}
  if (!raw) {
    updateProposalDraftBanner(null);
    return;
  }

  let draft = null;
  try {
    draft = JSON.parse(raw);
  } catch (_) {
    return;
  }
  if (!draft) return;

  hasRestoredProposalDraft = true;
  const selPos = document.getElementById('selectPosAnggaran');
  if (selPos && draft.pos_anggaran_id) {
    selPos.value = String(draft.pos_anggaran_id);
    syncRkasComboboxFromSelect();
  }
  const elNama = document.getElementById('inputNamaKegiatan');
  if (elNama && draft.nama_kegiatan !== undefined) elNama.value = draft.nama_kegiatan;
  const elBidang = document.getElementById('selectBidangKegiatan');
  if (elBidang && draft.bidang_kegiatan) elBidang.value = draft.bidang_kegiatan;
  if (draft.latar_belakang !== undefined) {
    setRichTextValue('inputLatarBelakang', draft.latar_belakang);
  }
  const elMulai = document.getElementById('inputTglMulai');
  if (elMulai && draft.tanggal_mulai) elMulai.value = draft.tanggal_mulai;
  const elSelesai = document.getElementById('inputTglSelesai');
  if (elSelesai && draft.tanggal_selesai) elSelesai.value = draft.tanggal_selesai;

  const container = document.getElementById('rabItemsContainer');
  if (container && Array.isArray(draft.items) && draft.items.length > 0) {
    container.innerHTML = '';
    draft.items.forEach(it => addItemRow(it));
  }
  calculateGrandTotal();
  updateProposalDraftBanner(draft.saved_at || new Date().toISOString());
}

async function clearProposalDraft(askConfirm = false) {
  if (askConfirm) {
    let confirmed = true;
    if (typeof Swal !== 'undefined') {
      const res = await Swal.fire({
        icon: 'warning',
        title: 'Hapus Draft Usulan?',
        text: 'Semua isian draft yang belum dikirim ke Bendahara akan dikosongkan.',
        showCancelButton: true,
        confirmButtonColor: '#e11d48',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Ya, Hapus Draft',
        cancelButtonText: 'Batal'
      });
      confirmed = res.isConfirmed;
    } else {
      confirmed = confirm('Hapus draft usulan RAB ini?');
    }
    if (!confirmed) return;
  }

  try {
    localStorage.removeItem(getProposalDraftKey());
  } catch (_) {}
  hasRestoredProposalDraft = false;
  updateProposalDraftBanner(null);

  if (askConfirm) {
    const form = document.getElementById('formPengajuanRab');
    if (form) form.reset();
    setRichTextValue('inputLatarBelakang', '');
    const container = document.getElementById('rabItemsContainer');
    if (container) {
      container.innerHTML = '';
      addItemRow();
    }
    calculateGrandTotal();
    showNotification('Draft usulan RAB telah dihapus.');
  }
}
window.clearProposalDraft = clearProposalDraft;

// --- 5. FASE 2: PROPOSAL HISTORY & DETAIL MODAL ---

async function loadProposalsList() {
  const container = document.getElementById('proposalsListContainer');
  container.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--text-muted);">Memuat riwayat usulan...</div>';

  try {
    const qs = activeGlobalTahunAjaran && activeGlobalTahunAjaran !== 'ALL'
      ? `?tahun_ajaran=${encodeURIComponent(activeGlobalTahunAjaran)}` : '';
    const res = await fetch('/api/pengajuan' + qs);
    if (res.status === 401) {
      showLoginScreen();
      return;
    }
    const data = await res.json();
    if (data.success && data.data) {
      currentProposals = data.data;

      const isGuru = currentUser && currentUser.role === 'GURU';
      const titleEl = document.getElementById('riwayatViewTitle');
      const subtitleEl = document.getElementById('riwayatViewSubtitle');
      
      if (titleEl && subtitleEl) {
        if (isGuru) {
          titleEl.textContent = 'Riwayat Usulan Saya';
          subtitleEl.innerHTML = `<span style="display:inline-flex; align-items:center; gap:4px; color:#059669; font-weight:700;">🔒 Area Usulan Pribadi:</span> Menampilkan khusus usulan dari akun Anda (<strong>${currentUser.nama_lengkap}</strong>). Berkas usulan guru/unit lain terisolasi & tidak dapat diakses.`;
        } else {
          titleEl.textContent = 'Daftar Seluruh Usulan Sekolah';
          subtitleEl.innerHTML = `<span style="display:inline-flex; align-items:center; gap:4px; color:#2563eb; font-weight:700;">🌐 Mode Pengawasan Institusi (${currentUser.role}):</span> Memantau seluruh usulan kegiatan dari semua guru dan unit pembina sekolah.`;
        }
      }

      const badge = document.getElementById('proposalCountBadge');
      if (badge) {
        badge.textContent = `${currentProposals.length}`;
        badge.title = `${currentProposals.length} Usulan Terdaftar`;
      }
      renderProposalsList(currentProposals);
      if (activeViewName === 'laporan') {
        renderLpjView();
      }
    }
  } catch (err) {
    container.innerHTML = '<div style="color:var(--rose); padding: 20px;">Gagal memuat usulan kegiatan.</div>';
  }
}

function filterProposalTab(tabKey) {
  currentProposalFilterTab = tabKey || 'ALL';
  const sel = document.getElementById('selectProposalStatusFilter');
  if (sel) sel.value = currentProposalFilterTab;
  document.querySelectorAll('.proposal-status-tabs .status-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-filter') === currentProposalFilterTab);
  });
  if (activeViewName === 'riwayat' || activeViewName === 'verifikasi') {
    setAppHash(`${activeViewName}/${currentProposalFilterTab}`);
  }
  renderProposalsList(currentProposals);
}
window.filterProposalTab = filterProposalTab;

function updateProposalTabCounters(proposals) {
  if (!proposals) return;
  const countAll = proposals.length;
  const countReview = proposals.filter(p => ['MENUNGGU_REVIEW', 'MENUNGGU_PERSETUJUAN_KEPSEK', 'PERLU_REVISI'].includes(p.status)).length;
  const countSiapCair = proposals.filter(p => p.status === 'DISETUJUI').length;
  const countDicairkan = proposals.filter(p => ['DICAIRKAN', 'MENUNGGU_VERIFIKASI_LPJ'].includes(p.status)).length;
  const countSelesai = proposals.filter(p => p.status === 'SELESAI').length;

  const sel = document.getElementById('selectProposalStatusFilter');
  if (sel) {
    const labels = {
      ALL: `Semua Usulan (${countAll})`,
      MENUNGGU_REVIEW: `Menunggu Review (${countReview})`,
      SIAP_CAIR: `Menunggu Dicairkan (${countSiapCair})`,
      DICAIRKAN: `Sudah Dicairkan (${countDicairkan})`,
      SELESAI: `LPJ Selesai (${countSelesai})`
    };
    Array.from(sel.options).forEach(opt => {
      if (labels[opt.value]) opt.textContent = labels[opt.value];
    });
  }

  const elAll = document.getElementById('badgeCountAll');
  if (elAll) elAll.textContent = countAll;
  const elReview = document.getElementById('badgeCountReview');
  if (elReview) elReview.textContent = countReview;
  const elSiapCair = document.getElementById('badgeCountSiapCair');
  if (elSiapCair) elSiapCair.textContent = countSiapCair;
  const elDicairkan = document.getElementById('badgeCountDicairkan');
  if (elDicairkan) elDicairkan.textContent = countDicairkan;
  const elSelesai = document.getElementById('badgeCountSelesai');
  if (elSelesai) elSelesai.textContent = countSelesai;
}

function renderProposalsList(proposals) {
  const container = document.getElementById('proposalsListContainer');
  if (!container) return;
  container.innerHTML = '';

  updateProposalTabCounters(proposals);

  let filtered = proposals;
  if (currentProposalFilterTab === 'MENUNGGU_REVIEW') {
    filtered = proposals.filter(p => ['MENUNGGU_REVIEW', 'MENUNGGU_PERSETUJUAN_KEPSEK', 'PERLU_REVISI'].includes(p.status));
  } else if (currentProposalFilterTab === 'SIAP_CAIR') {
    filtered = proposals.filter(p => p.status === 'DISETUJUI');
  } else if (currentProposalFilterTab === 'DICAIRKAN') {
    filtered = proposals.filter(p => ['DICAIRKAN', 'MENUNGGU_VERIFIKASI_LPJ'].includes(p.status));
  } else if (currentProposalFilterTab === 'SELESAI') {
    filtered = proposals.filter(p => p.status === 'SELESAI');
  } else if (currentProposalFilterTab === 'ALL') {
    // Pada tab 'Semua Usulan', kelompokkan berdasarkan fase alur kerja agar tertib dan rapi
    const statusPriority = {
      'MENUNGGU_REVIEW': 1,
      'PERLU_REVISI': 1,
      'MENUNGGU_PERSETUJUAN_KEPSEK': 2,
      'DISETUJUI': 3,
      'MENUNGGU_VERIFIKASI_LPJ': 4,
      'DICAIRKAN': 5,
      'SELESAI': 6,
      'DITOLAK': 7
    };
    filtered = [...proposals].sort((a, b) => {
      const pA = statusPriority[a.status] || 99;
      const pB = statusPriority[b.status] || 99;
      if (pA !== pB) return pA - pB;
      return b.id - a.id;
    });
  }

  if (filtered.length === 0) {
    let emptyTitle = 'Tidak Ada Usulan dalam Kategori Ini';
    let emptyDesc = 'Saat ini tidak ada usulan kegiatan pada status ini.';
    if (currentProposalFilterTab === 'MENUNGGU_REVIEW') {
      emptyTitle = 'Antrean Bersih: Tidak Ada Usulan Menunggu Review';
      emptyDesc = 'Semua usulan kegiatan yang masuk telah ditelaah atau belum ada pengajuan baru.';
    } else if (currentProposalFilterTab === 'SIAP_CAIR') {
      emptyTitle = 'Tidak Ada Usulan Menunggu Pencairan Kas';
      emptyDesc = 'Tidak ada usulan berstatus disetujui yang belum diserahkan dananya oleh Bendahara.';
    } else if (currentProposalFilterTab === 'DICAIRKAN') {
      emptyTitle = 'Belum Ada Usulan yang Dicairkan';
      emptyDesc = 'Usulan yang telah dicairkan kasnya akan muncul di sini untuk penyusunan LPJ.';
    } else if (currentProposalFilterTab === 'SELESAI') {
      emptyTitle = 'Belum Ada LPJ Selesai';
      emptyDesc = 'Kegiatan yang LPJ-nya telah diverifikasi sah oleh bendahara akan diarsipkan di sini.';
    } else if (proposals.length === 0) {
      const isGuru = currentUser && currentUser.role === 'GURU';
      emptyTitle = isGuru ? 'Anda Belum Memiliki Usulan RAB' : 'Belum Ada Usulan Masuk dari Guru';
      emptyDesc = isGuru 
        ? 'Anda belum mengajukan rencana anggaran kegiatan. Tekan tombol di bawah untuk membuat usulan baru.'
        : 'Saat ini belum ada proposal kegiatan yang diajukan oleh guru pembina sekolah.';
    }

    container.innerHTML = `
      <div style="text-align: center; padding: 45px 20px; background: #ffffff; border-radius: var(--radius-lg); border: 1.5px dashed var(--border-subtle); margin-top: 4px;">
        <i class="ti ti-folder-off" style="font-size: 2.5rem; color: #94a3b8; display: block; margin-bottom: 12px;"></i>
        <div style="font-weight: 700; font-size: 1rem; color: var(--text-main);">${emptyTitle}</div>
        <p style="font-size: 0.82rem; color: var(--text-muted); margin: 6px 0 16px; max-width: 480px; margin-inline: auto;">
          ${emptyDesc}
        </p>
        ${currentProposalFilterTab !== 'ALL' ? `
          <button class="btn btn-outline-success btn-sm" onclick="filterProposalTab('ALL')">
            <i class="ti ti-folders"></i> Lihat Semua Usulan (${proposals.length})
          </button>
        ` : `
          <button class="btn btn-primary btn-sm" onclick="switchRabSubTab('form')">
            + Buat Usulan RAB Sekarang
          </button>
        `}
      </div>
    `;
    return;
  }

  let lastGroupKey = '';
  filtered.forEach(p => {
    let groupKey = '';
    let groupTitle = '';
    let groupClass = '';
    let groupIcon = '';

    if (['MENUNGGU_REVIEW', 'MENUNGGU_PERSETUJUAN_KEPSEK', 'PERLU_REVISI'].includes(p.status)) {
      groupKey = 'REVIEW';
      groupTitle = 'Menunggu Telaah & Persetujuan (Perlu Ditindaklanjuti)';
      groupClass = 'warning';
      groupIcon = 'ti-clock-hour-4';
    } else if (p.status === 'DISETUJUI') {
      groupKey = 'SIAP_CAIR';
      groupTitle = 'Disetujui — Siap Pencairan Kas oleh Bendahara';
      groupClass = 'success';
      groupIcon = 'ti-cash';
    } else if (['DICAIRKAN', 'MENUNGGU_VERIFIKASI_LPJ'].includes(p.status)) {
      groupKey = 'DICAIRKAN';
      groupTitle = 'Dana Telah Dicairkan — Dalam Pelaksanaan & LPJ';
      groupClass = 'info';
      groupIcon = 'ti-check-double';
    } else if (p.status === 'SELESAI') {
      groupKey = 'SELESAI';
      groupTitle = 'Arsip Kegiatan & LPJ Selesai';
      groupClass = 'done';
      groupIcon = 'ti-circle-check';
    }

    if (currentProposalFilterTab === 'ALL' && groupKey && groupKey !== lastGroupKey) {
      lastGroupKey = groupKey;
      const countInGroup = proposals.filter(item => {
        if (groupKey === 'REVIEW') return ['MENUNGGU_REVIEW', 'MENUNGGU_PERSETUJUAN_KEPSEK', 'PERLU_REVISI'].includes(item.status);
        if (groupKey === 'SIAP_CAIR') return item.status === 'DISETUJUI';
        if (groupKey === 'DICAIRKAN') return ['DICAIRKAN', 'MENUNGGU_VERIFIKASI_LPJ'].includes(item.status);
        if (groupKey === 'SELESAI') return item.status === 'SELESAI';
        return false;
      }).length;

      const heading = document.createElement('div');
      heading.className = `proposal-group-heading ${groupClass}`;
      heading.innerHTML = `
        <span><i class="ti ${groupIcon}" style="margin-right: 6px;"></i> ${groupTitle}</span>
        <span class="tab-badge-pill badge-${groupClass}">${countInGroup} Usulan</span>
      `;
      container.appendChild(heading);
    }

    let statusLabel = p.status.replace(/_/g, ' ');
    if (p.status === 'MENUNGGU_REVIEW') statusLabel = 'Menunggu Review Bendahara';
    if (p.status === 'MENUNGGU_PERSETUJUAN_KEPSEK') {
      const sdmOk = !!Number(p.disetujui_analis_sdm);
      const kepsekOk = !!Number(p.disetujui_kepsek);
      if (sdmOk && !kepsekOk) statusLabel = 'Menunggu Persetujuan Kepsek';
      else if (!sdmOk && kepsekOk) statusLabel = 'Menunggu Persetujuan Analis SDM';
      else statusLabel = 'Menunggu Persetujuan Atasan';
    }
    if (p.status === 'DISETUJUI') statusLabel = 'Disetujui (Siap Dicairkan)';
    if (p.status === 'PERLU_REVISI') statusLabel = 'Perlu Revisi';
    if (p.status === 'DICAIRKAN') {
      const isDraftLpj = p.lpj && p.lpj.status_lpj === 'DRAFT';
      statusLabel = isDraftLpj ? 'Dana Dicairkan (Draft LPJ)' : 'Dana Dicairkan (Siap LPJ)';
    }
    if (p.status === 'MENUNGGU_VERIFIKASI_LPJ') statusLabel = 'Menunggu Verifikasi LPJ';
    if (p.status === 'SELESAI') statusLabel = 'Selesai & LPJ Terverifikasi';

    // Role-based quick action button on card
    let roleActionBtn = '';
    const isBendahara = currentUser && (['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role));
    const isKepsek = currentUser && (currentUser.role === 'KEPALA_SEKOLAH' || currentUser.role === 'ANALISIS_SDM' || currentUser.role === 'ADMIN');
    const isOwnerGuru = currentUser && (currentUser.id === p.user_id || currentUser.role === 'ADMIN');
    const canManageLpj = currentUser && (currentUser.id === p.user_id || ['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role));
    const isSelfProposal = currentUser && p.user_id === currentUser.id && currentUser.role !== 'ADMIN';

    if (isSelfProposal && ['MENUNGGU_REVIEW', 'PERLU_REVISI', 'MENUNGGU_PERSETUJUAN_KEPSEK', 'DISETUJUI', 'MENUNGGU_VERIFIKASI_LPJ'].includes(p.status)) {
      roleActionBtn = `
        <span class="badge" style="background: #fef3c7; color: #92400e; border: 1px solid #fde68a; font-size: 0.72rem; padding: 4px 8px; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px;" title="Anda adalah pengusul usulan ini. Otorisasi harus dilakukan oleh pejabat berwenang lainnya.">
          <i class="ti ti-shield-alert"></i> Usulan Anda (Tunggu Pejabat Lain)
        </span>
      `;
    } else if (isBendahara && (p.status === 'MENUNGGU_REVIEW' || p.status === 'PERLU_REVISI')) {
      roleActionBtn = `
        <button class="btn btn-outline-secondary btn-sm" onclick="event.stopPropagation(); openProposalDetail(${p.id})" title="Buka Detail Usulan, Pindah Pos RKAS, atau Ubah Bidang">
          <i class="ti ti-eye"></i> Detail &amp; Atur Pos
        </button>
        <button class="btn btn-warning btn-sm" style="background: #d97706; border-color: #d97706; color: #fff;" onclick="event.stopPropagation(); openReviewModal(${p.id})">
          <i class="ti ti-edit"></i> Telaah & Koreksi
        </button>
      `;
    } else if (isKepsek && p.status === 'MENUNGGU_PERSETUJUAN_KEPSEK') {
      const sdmOk = !!Number(p.disetujui_analis_sdm);
      const kepsekOk = !!Number(p.disetujui_kepsek);
      const alreadyApprovedByMe =
        (currentUser.role === 'ANALISIS_SDM' && sdmOk) ||
        (currentUser.role === 'KEPALA_SEKOLAH' && kepsekOk);

      if (alreadyApprovedByMe) {
        const waitWho = currentUser.role === 'ANALISIS_SDM' ? 'Kepala Sekolah' : 'Analisis SDM';
        roleActionBtn = `
          <span class="badge" style="background: #dbeafe; color: #1e40af; border: 1px solid #93c5fd; font-size: 0.72rem; padding: 4px 8px; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px;">
            <i class="ti ti-check"></i> Anda Setuju (Menunggu ${waitWho})
          </span>
        `;
      } else {
        roleActionBtn = `
          <button class="btn btn-primary btn-sm" onclick="event.stopPropagation(); openKepsekModal(${p.id})">
            <i class="ti ti-shield-check"></i> Beri Otorisasi (${(sdmOk ? 1 : 0) + (kepsekOk ? 1 : 0)}/2)
          </button>
        `;
      }
    } else if (isBendahara && p.status === 'DISETUJUI') {
      roleActionBtn = `
        <button class="btn btn-primary btn-sm" onclick="event.stopPropagation(); openCairkanModal(${p.id})">
          <i class="ti ti-cash"></i> Cairkan Kas
        </button>
      `;
    } else if (canManageLpj && p.status === 'DICAIRKAN') {
      const isDraftLpj = p.lpj && p.lpj.status_lpj === 'DRAFT';
      const btnTitle = isDraftLpj ? 'Lanjutkan Laporan (Draft)' : 'Susun Laporan';
      const btnIcon = isDraftLpj ? 'ti ti-file-pencil' : 'ti ti-file-certificate';
      const btnClass = isDraftLpj ? 'btn btn-warning btn-sm' : 'btn btn-primary btn-sm';
      const btnStyle = isDraftLpj ? 'background: #f59e0b; border-color: #f59e0b; color: #fff;' : '';
      roleActionBtn = `
        <button class="${btnClass}" style="${btnStyle}" onclick="event.stopPropagation(); navigateToLpjEditor(${p.id})" title="Buka formulir lengkap penyusunan LPJ &amp; unggah bukti">
          <i class="${btnIcon}"></i> ${btnTitle}
        </button>
      `;
    } else if (p.status === 'MENUNGGU_VERIFIKASI_LPJ') {
      let btns = '';
      if (isBendahara) {
        btns += `
          <button class="btn btn-warning btn-sm" style="background: #d97706; border-color: #d97706; color: #fff; margin-right: 4px;" onclick="event.stopPropagation(); openVerifikasiLpjModal(${p.id})" title="Periksa berkas nota &amp; sahkan LPJ">
            <i class="ti ti-clipboard-check"></i> Verifikasi Laporan
          </button>
        `;
      }
      if (canManageLpj) {
        btns += `
          <button class="btn btn-secondary btn-sm" onclick="event.stopPropagation(); navigateToLpjEditor(${p.id})" title="Ubah atau lengkapi laporan LPJ &amp; berkas nota">
            <i class="ti ti-edit"></i> Edit Laporan
          </button>
        `;
      }
      roleActionBtn = btns;
    } else if (p.status === 'SELESAI' && canManageLpj) {
      roleActionBtn = `
        <button class="btn btn-secondary btn-sm" onclick="event.stopPropagation(); navigateToLpjEditor(${p.id})" title="Buka dan tinjau berkas LPJ yang telah disahkan">
          <i class="ti ti-file-check"></i> Berkas Laporan
        </button>
      `;
    }

    let printActionBtn = '';
    if (p.status === 'DICAIRKAN' || p.status === 'MENUNGGU_VERIFIKASI_LPJ' || p.status === 'SELESAI') {
      printActionBtn = `
        <a href="/cetak-lpj-bundel/${p.akses_token || p.id}" target="_blank" class="btn-print-action" onclick="event.stopPropagation()" style="color:#1d4ed8; border-color:#bfdbfe; background:#eff6ff;" title="Cetak Bundel Lengkap Laporan Kegiatan &amp; Keuangan (LPJ)">
          <i class="ti ti-printer"></i> Cetak Laporan
        </a>
      `;
    }

    let deleteProposalBtn = '';
    if (canUserDelete()) {
      deleteProposalBtn = `
        <button class="btn btn-outline-danger btn-sm" onclick="event.stopPropagation(); handleDeleteProposal(${p.id}, '${escapeHtml(p.nama_kegiatan)}')" title="Hapus Usulan Kegiatan">
          <i class="ti ti-trash"></i> Hapus
        </button>
      `;
    }

    let revisionNoteHtml = '';
    if (p.status === 'PERLU_REVISI' && p.catatan_bendahara) {
      revisionNoteHtml = `
        <div style="background: var(--rose-bg); border: 1px solid var(--rose-border); border-radius: var(--radius-sm); padding: 8px 12px; font-size: 0.78rem; color: #9f1239; margin-top: 8px;">
          <strong>Catatan Revisi:</strong> ${p.catatan_bendahara}
        </div>
      `;
    }

    let statusThemeClass = '';
    if (p.status === 'MENUNGGU_REVIEW') {
      statusThemeClass = 'status-review';
    } else if (p.status === 'PERLU_REVISI') {
      statusThemeClass = 'status-revisi';
    } else if (p.status === 'MENUNGGU_PERSETUJUAN_KEPSEK') {
      statusThemeClass = 'status-kepsek';
    } else if (p.status === 'DISETUJUI') {
      statusThemeClass = 'status-siap-cair';
    } else if (p.status === 'DICAIRKAN') {
      statusThemeClass = 'status-dicairkan';
    } else if (p.status === 'MENUNGGU_VERIFIKASI_LPJ') {
      statusThemeClass = 'status-verif-lpj';
    } else if (p.status === 'SELESAI') {
      statusThemeClass = 'status-selesai';
    }

    const card = document.createElement('div');
    card.className = `proposal-item-card ${statusThemeClass}`;
    card.onclick = () => openProposalDetail(p.id);
    card.innerHTML = `
      <div class="proposal-top-row" style="align-items: center; flex-wrap: wrap;">
        <span class="proposal-number-tag">${p.nomor_surat_ajuan}</span>
        <span class="status-pill ${p.status}">
          ${statusLabel}
        </span>
      </div>
      <h3 class="proposal-title" style="margin: 8px 0 10px;">${p.nama_kegiatan}</h3>

      <div class="proposal-meta-row">
        <span class="proposal-meta-item">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="2" y="4" width="20" height="16" rx="2"></rect>
            <line x1="2" y1="10" x2="22" y2="10"></line>
          </svg>
          ${p.nama_pos}
        </span>
        <span class="proposal-meta-item">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
            <circle cx="12" cy="7" r="4"></circle>
          </svg>
          ${p.pemohon_nama} (${p.pemohon_unit})
        </span>
        <span class="proposal-meta-item">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
            <line x1="16" y1="2" x2="16" y2="6"></line>
            <line x1="8" y1="2" x2="8" y2="6"></line>
            <line x1="3" y1="10" x2="21" y2="10"></line>
          </svg>
          ${p.tanggal_mulai || '-'} s/d ${p.tanggal_selesai || '-'}
        </span>
      </div>

      ${revisionNoteHtml}

      <div class="proposal-bottom-row" style="margin-top: 10px;">
        <div style="font-size: 0.75rem; color: var(--text-subtle); display: flex; align-items: center; gap: 4px;">
          <i class="ti ti-calendar" style="font-size: 0.85rem;"></i> Diajukan: ${p.created_at}
        </div>
        <div>
          <span style="font-size: 0.72rem; color: var(--text-muted); margin-right: 4px;">Nominal Usulan:</span>
          <span class="proposal-cost-val">${formatRupiah(p.total_dana_disetujui || p.total_dana_diajukan)}</span>
        </div>
      </div>

      <div class="proposal-actions-row">
        ${roleActionBtn}
        ${printActionBtn}
        ${deleteProposalBtn}
      </div>
    `;

    container.appendChild(card);
  });
}

async function openProposalDetail(id) {
  const modal = document.getElementById('modalDetailProposal');
  modal.classList.add('active');

  document.getElementById('detailNomorSurat').textContent = 'Memuat...';
  document.getElementById('detailNamaKegiatan').textContent = 'Mengambil rincian RAB...';
  document.getElementById('detailItemsTableBody').innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 20px;">Memuat item belanja...</td></tr>';
  document.getElementById('detailAuditTimeline').innerHTML = '<div style="color:var(--text-subtle); font-size:0.8rem;">Memuat riwayat pemeriksaan...</div>';

  try {
    const res = await fetch(`/api/pengajuan/${id}`);
    const data = await res.json();
    if (data.success && data.data) {
      const p = data.data;

      const isBendahara = currentUser && (['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role));
      const isKepsek = currentUser && (currentUser.role === 'KEPALA_SEKOLAH' || currentUser.role === 'ANALISIS_SDM' || currentUser.role === 'ADMIN');
      const isOwnerGuru = currentUser && (currentUser.id === p.user_id || currentUser.role === 'ADMIN');
      const canManageLpj = currentUser && (currentUser.id === p.user_id || ['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role));
      const isSelfProposal = currentUser && p.user_id === currentUser.id && currentUser.role !== 'ADMIN';

      document.getElementById('detailNomorSurat').textContent = p.nomor_surat_ajuan;
      document.getElementById('detailNamaKegiatan').textContent = p.nama_kegiatan;
      document.getElementById('detailPemohon').textContent = `${p.pemohon_nama} (${p.pemohon_unit})`;
      document.getElementById('detailPosAnggaran').textContent = `${p.nama_pos} (T.A. ${p.tahun_ajaran})`;
      document.getElementById('detailTanggal').textContent = `${p.tanggal_mulai || '-'} s/d ${p.tanggal_selesai || '-'}`;
      const detailLbEl = document.getElementById('detailLatarBelakang');
      if (detailLbEl) {
        detailLbEl.classList.add('rich-html-content');
        detailLbEl.innerHTML = sanitizeRichHtml(p.latar_belakang) || '-';
      }
      document.getElementById('detailTotalBiaya').textContent = formatRupiah(p.total_dana_disetujui || p.total_dana_diajukan);

      let detailStatusText = p.status.replace(/_/g, ' ');
      if (p.status === 'MENUNGGU_PERSETUJUAN_KEPSEK') {
        const sdmOk = !!Number(p.disetujui_analis_sdm);
        const kepsekOk = !!Number(p.disetujui_kepsek);
        if (sdmOk && !kepsekOk) detailStatusText = 'Menunggu Persetujuan Kepsek';
        else if (!sdmOk && kepsekOk) detailStatusText = 'Menunggu Persetujuan Analis SDM';
        else detailStatusText = 'Menunggu Persetujuan Atasan';
      }
      document.getElementById('detailStatusBadge').innerHTML = `
        <span class="status-pill ${p.status}">${detailStatusText}</span>
      `;

      // Banner Info Realisasi Pencairan Kas (Fase 4)
      const bannerCair = document.getElementById('detailPencairanInfoBanner');
      if (bannerCair) {
        if (p.status === 'DICAIRKAN' || p.status === 'MENUNGGU_VERIFIKASI_LPJ' || p.status === 'SELESAI') {
          const metodeStr = p.metode_pencairan === 'TRANSFER_BANK'
            ? `Transfer Bank ${p.bank_tujuan || ''} (No. Rek: ${p.nomor_rekening || '-'}, Ref: ${p.nomor_referensi_transfer || '-'})`
            : 'Kas Tunai Langsung';

          const buktiTfHtml = p.file_bukti_transfer_url
            ? `<div style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed #a7f3d0; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px;">
                 <div style="display: flex; align-items: center; gap: 6px;">
                   <span style="font-weight: 700; color: #065f46;">📄 Berkas Bukti Transfer:</span>
                   <a href="${p.file_bukti_transfer_url}" target="_blank" class="btn btn-outline-success btn-xs" style="text-decoration: none; font-weight: 700;">
                     <i class="ti ti-eye"></i> Lihat Slip Bank
                   </a>
                 </div>
                 ${(isBendahara) ? `<button type="button" class="btn btn-secondary btn-xs" onclick="triggerUploadBuktiTransfer(${p.id})"><i class="ti ti-upload"></i> Ganti File Slip</button>` : ''}
               </div>`
            : `<div style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed #fca5a5; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; background: #fff1f2; padding: 6px 10px; border-radius: 6px;">
                 <div style="font-size: 0.78rem; color: #991b1b;">
                   <strong>⚠️ Slip Bukti Transfer Bank:</strong> Belum ada scan slip yang dilampirkan.
                 </div>
                 ${(isBendahara) ? `<button type="button" class="btn btn-primary btn-xs" style="background:#059669; border-color:#059669; font-weight:700;" onclick="triggerUploadBuktiTransfer(${p.id})"><i class="ti ti-upload"></i> Unggah Bukti Transfer Sekarang</button>` : ''}
               </div>`;

          bannerCair.style.display = 'block';
          bannerCair.innerHTML = `
            <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: var(--radius-md); padding: 12px 16px; font-size: 0.82rem; color: #065f46;">
              <div style="font-weight: 800; font-size: 0.88rem; margin-bottom: 4px;">💵 REALISASI KAS: TELAH DICAIRKAN RESMI</div>
              <div>Dicairkan pada <strong>${p.tanggal_pencairan || '-'}</strong> via <strong>${metodeStr}</strong> kepada <strong>${p.penerima_dana || p.pemohon_nama}</strong>.</div>
              ${p.catatan_pencairan ? `<div style="font-size: 0.75rem; margin-top: 4px; font-style: italic; color: #047857;">Catatan: "${p.catatan_pencairan}"</div>` : ''}
              ${buktiTfHtml}
            </div>
          `;
        } else {
          bannerCair.style.display = 'none';
          bannerCair.innerHTML = '';
        }
      }

      // Banner Info LPJ & Bukti Nota (Fase 5)
      const bannerLpj = document.getElementById('detailLpjInfoBanner');
      if (bannerLpj) {
        if (p.lpj) {
          const l = p.lpj;
          const fileNotaLink = l.file_nota_url
            ? `<a href="${l.file_nota_url}" target="_blank" style="color:var(--primary); font-weight:700; text-decoration:underline;">📎 Lihat Berkas Bukti Nota</a>`
            : '<span style="color:var(--text-muted); font-size:0.75rem;">Nota fisik diserahkan langsung</span>';

          bannerLpj.style.display = 'block';
          bannerLpj.innerHTML = `
            <div style="background: #f8fafc; border: 1.5px solid var(--border-card); border-radius: var(--radius-md); padding: 12px 16px; font-size: 0.82rem;">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span style="font-weight: 800; color: var(--text-main);">📋 PERTANGGUNGJAWABAN BIAYA (LPJ)</span>
                <span class="status-pill ${p.status}">${l.status_lpj.replace(/_/g, ' ')}</span>
              </div>
              <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin-bottom: 8px;">
                <div><span style="color:var(--text-muted); font-size:0.72rem;">Belanja Riil:</span><br><strong>${formatRupiah(l.total_belanja_riil)}</strong></div>
                <div><span style="color:var(--text-muted); font-size:0.72rem;">Sisa Pengembalian:</span><br><strong style="color:#059669;">${formatRupiah(l.sisa_pengembalian_dana)}</strong></div>
                <div><span style="color:var(--text-muted); font-size:0.72rem;">Bukti Nota:</span><br>${fileNotaLink}</div>
              </div>
              ${l.catatan_lpj ? `<div style="color:var(--text-body); font-style:italic; font-size:0.76rem; border-top:1px dashed var(--border-subtle); padding-top:6px;">Catatan: "${l.catatan_lpj}"</div>` : ''}
            </div>
          `;
        } else {
          bannerLpj.style.display = 'none';
          bannerLpj.innerHTML = '';
        }
      }

      // Render Baris Belanja
      const tbody = document.getElementById('detailItemsTableBody');
      tbody.innerHTML = '';
      if (!p.items || p.items.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 20px;">Tidak ada rincian belanja.</td></tr>';
      } else {
        p.items.forEach((item, idx) => {
          const subtotalFinal = item.subtotal_disetujui !== null ? item.subtotal_disetujui : item.subtotal_ajuan;
          const hargaFinal = item.harga_satuan_disetujui !== null ? item.harga_satuan_disetujui : item.harga_satuan_ajuan;
          const volFinal = item.volume_disetujui !== null ? item.volume_disetujui : item.volume_ajuan;

          let koreksiNote = '';
          if (item.catatan_koreksi) {
            koreksiNote = `<div style="font-size:0.7rem; color:var(--amber); margin-top:2px;">⚠️ ${item.catatan_koreksi}</div>`;
          }

          const tr = document.createElement('tr');
          tr.style.borderBottom = '1px solid var(--border-subtle)';
          tr.innerHTML = `
            <td style="padding: 10px 6px; color: var(--text-muted);">${idx + 1}</td>
            <td style="padding: 10px 6px;"><span class="badge-counter" style="font-size:0.68rem;">${item.kategori_belanja}</span></td>
            <td style="padding: 10px 6px; font-weight: 600; color: var(--text-main);">
              ${item.deskripsi_item}
              ${koreksiNote}
            </td>
            <td style="padding: 10px 6px; text-align: center;">${volFinal} ${item.satuan}</td>
            <td style="padding: 10px 6px; text-align: right;">${formatRupiah(hargaFinal)}</td>
            <td style="padding: 10px 6px; text-align: right; font-weight: 700; color: var(--primary);">${formatRupiah(subtotalFinal)}</td>
          `;
          tbody.appendChild(tr);
        });
      }

      // Load Audit Trail Timeline
      loadAuditTimeline(id);

      // Render Footer Action Buttons based on User Role
      const footer = document.getElementById('detailModalFooter');
      footer.innerHTML = `<button type="button" class="btn btn-secondary btn-sm" onclick="closeDetailModal()">Tutup</button>`;

      if (canUserDelete()) {
        const btnDelete = document.createElement('button');
        btnDelete.type = 'button';
        btnDelete.className = 'btn btn-danger btn-sm';
        btnDelete.style.marginRight = 'auto';
        btnDelete.innerHTML = '<i class="ti ti-trash"></i> Hapus Usulan Ini';
        btnDelete.onclick = () => handleDeleteProposal(p.id, p.nama_kegiatan);
        footer.prepend(btnDelete);
      }

      // Self-approval notice di modal detail
      if (isSelfProposal && ['MENUNGGU_REVIEW', 'PERLU_REVISI', 'MENUNGGU_PERSETUJUAN_KEPSEK', 'DISETUJUI', 'MENUNGGU_VERIFIKASI_LPJ'].includes(p.status)) {
        const selfNotice = document.createElement('div');
        selfNotice.style.cssText = 'color:#92400e; background:#fef3c7; border:1px solid #fde68a; padding:6px 12px; border-radius:6px; font-size:0.75rem; font-weight:600; display:inline-flex; align-items:center; gap:6px;';
        selfNotice.innerHTML = '<i class="ti ti-shield-alert"></i> Usulan Sendiri: Menunggu persetujuan / verifikasi pejabat otorisasi lainnya.';
        footer.appendChild(selfNotice);
      }

      // Tombol Pindah Pos RKAS (Sebelum Pencairan)
      if ((isBendahara || isKepsek) && ['MENUNGGU_REVIEW', 'MENUNGGU_PERSETUJUAN_KEPSEK', 'PERLU_REVISI', 'DISETUJUI'].includes(p.status)) {
        const btnPindahPos = document.createElement('button');
        btnPindahPos.type = 'button';
        btnPindahPos.className = 'btn btn-outline-secondary btn-sm';
        btnPindahPos.innerHTML = '<i class="ti ti-arrows-exchange"></i> Pindah Pos RKAS';
        btnPindahPos.onclick = () => {
          closeDetailModal();
          openModalPindahPos(p);
        };
        footer.appendChild(btnPindahPos);
      }

      // Tombol Ubah Bidang Penanggung Jawab
      if ((isBendahara || isKepsek) && ['MENUNGGU_REVIEW', 'MENUNGGU_PERSETUJUAN_KEPSEK', 'PERLU_REVISI', 'DISETUJUI', 'DICAIRKAN'].includes(p.status)) {
        const btnUbahBidang = document.createElement('button');
        btnUbahBidang.type = 'button';
        btnUbahBidang.className = 'btn btn-outline-secondary btn-sm';
        btnUbahBidang.innerHTML = `<i class="ti ti-users"></i> Bidang: ${p.bidang_kegiatan || 'KESISWAAN'}`;
        btnUbahBidang.title = 'Ubah bidang penanggung jawab kegiatan';
        btnUbahBidang.onclick = () => {
          closeDetailModal();
          promptUbahBidang(p);
        };
        footer.appendChild(btnUbahBidang);
      }

      // Tombol Cetak Lembar Disposisi dinonaktifkan sementara sesuai permintaan pengguna

      if (isBendahara && (p.status === 'MENUNGGU_REVIEW' || p.status === 'PERLU_REVISI')) {
        const btnReview = document.createElement('button');
        btnReview.className = 'btn btn-warning btn-sm';
        btnReview.style.background = '#d97706';
        btnReview.style.borderColor = '#d97706';
        btnReview.style.color = '#fff';
        btnReview.innerHTML = '<i class="ti ti-edit"></i> Buka Modul Telaah & Koreksi';
        btnReview.onclick = () => {
          closeDetailModal();
          openReviewModal(p.id);
        };
        footer.appendChild(btnReview);
      } else if (isKepsek && p.status === 'MENUNGGU_PERSETUJUAN_KEPSEK') {
        const sdmOk = !!Number(p.disetujui_analis_sdm);
        const kepsekOk = !!Number(p.disetujui_kepsek);
        const alreadyApprovedByMe =
          (currentUser.role === 'ANALISIS_SDM' && sdmOk) ||
          (currentUser.role === 'KEPALA_SEKOLAH' && kepsekOk);

        if (alreadyApprovedByMe) {
          const waitWho = currentUser.role === 'ANALISIS_SDM' ? 'Kepala Sekolah' : 'Analisis SDM';
          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.style.cssText = 'background:#dbeafe; color:#1e40af; border:1px solid #93c5fd; font-size:0.76rem; padding:6px 10px; border-radius:8px; font-weight:700;';
          badge.innerHTML = `<i class="ti ti-check"></i> Anda Sudah Menyetujui (Menunggu ${waitWho})`;
          footer.appendChild(badge);
        } else {
          const btnKepsek = document.createElement('button');
          btnKepsek.className = 'btn btn-primary btn-sm';
          btnKepsek.innerHTML = `<i class="ti ti-shield-check"></i> Berikan Otorisasi (${(sdmOk ? 1 : 0) + (kepsekOk ? 1 : 0)}/2)`;
          btnKepsek.onclick = () => {
            closeDetailModal();
            openKepsekModal(p.id);
          };
          footer.appendChild(btnKepsek);
        }
      } else if (isBendahara && p.status === 'DISETUJUI') {
        const btnCairkan = document.createElement('button');
        btnCairkan.className = 'btn btn-primary btn-sm';
        btnCairkan.innerHTML = '<i class="ti ti-cash"></i> Cairkan Kas Sekarang';
        btnCairkan.onclick = () => {
          closeDetailModal();
          openCairkanModal(p.id);
        };
        footer.appendChild(btnCairkan);
      } else if (canManageLpj && p.status === 'DICAIRKAN') {
        const btnLpj = document.createElement('button');
        btnLpj.className = 'btn btn-primary btn-sm';
        btnLpj.innerHTML = '<i class="ti ti-file-certificate"></i> Buat Laporan LPJ';
        btnLpj.onclick = () => {
          closeDetailModal();
          navigateToLpjEditor(p.id);
        };
        footer.appendChild(btnLpj);
      } else if (p.status === 'MENUNGGU_VERIFIKASI_LPJ') {
        if (isBendahara) {
          const btnVerifLpj = document.createElement('button');
          btnVerifLpj.className = 'btn btn-warning btn-sm';
          btnVerifLpj.style.background = '#d97706';
          btnVerifLpj.style.borderColor = '#d97706';
          btnVerifLpj.style.color = '#fff';
          btnVerifLpj.innerHTML = '<i class="ti ti-clipboard-check"></i> Verifikasi LPJ Bendahara';
          btnVerifLpj.onclick = () => {
            closeDetailModal();
            openVerifikasiLpjModal(p.id);
          };
          footer.appendChild(btnVerifLpj);
        }
        if (canManageLpj) {
          const btnEditLpj = document.createElement('button');
          btnEditLpj.className = 'btn btn-secondary btn-sm';
          btnEditLpj.innerHTML = '<i class="ti ti-edit"></i> Edit Laporan LPJ';
          btnEditLpj.onclick = () => {
            closeDetailModal();
            navigateToLpjEditor(p.id);
          };
          footer.appendChild(btnEditLpj);
        }
      } else if (p.status === 'SELESAI' && p.lpj) {
        const btnViewLpj = document.createElement('button');
        btnViewLpj.className = 'btn btn-outline-success btn-sm';
        btnViewLpj.innerHTML = '<i class="ti ti-file-check"></i> Lihat Berkas LPJ &amp; Nota';
        btnViewLpj.onclick = () => {
          closeDetailModal();
          openVerifikasiLpjModal(p.id);
        };
        footer.appendChild(btnViewLpj);

        const btnCetakLpj = document.createElement('a');
        btnCetakLpj.className = 'btn btn-outline-success btn-sm';
        btnCetakLpj.href = `/cetak-lpj/${p.akses_token || p.id}`;
        btnCetakLpj.target = '_blank';
        btnCetakLpj.innerHTML = '<i class="ti ti-file-certificate"></i> Cetak Lap. Kegiatan';
        footer.appendChild(btnCetakLpj);

        const btnCetakBundel = document.createElement('a');
        btnCetakBundel.className = 'btn btn-primary btn-sm';
        btnCetakBundel.href = `/cetak-lpj-bundel/${p.akses_token || p.id}`;
        btnCetakBundel.target = '_blank';
        btnCetakBundel.innerHTML = '<i class="ti ti-printer"></i> Cetak Lap. Keuangan';
        footer.appendChild(btnCetakBundel);
      } else if (p.status === 'DICAIRKAN') {
        const btnCetakLpj = document.createElement('a');
        btnCetakLpj.className = 'btn btn-outline-success btn-sm';
        btnCetakLpj.href = `/cetak-lpj/${p.akses_token || p.id}`;
        btnCetakLpj.target = '_blank';
        btnCetakLpj.innerHTML = '<i class="ti ti-file-certificate"></i> Cetak Lap. Kegiatan';
        footer.appendChild(btnCetakLpj);

        const btnCetakBundel = document.createElement('a');
        btnCetakBundel.className = 'btn btn-outline-primary btn-sm';
        btnCetakBundel.href = `/cetak-lpj-bundel/${p.akses_token || p.id}`;
        btnCetakBundel.target = '_blank';
        btnCetakBundel.innerHTML = '<i class="ti ti-printer"></i> Cetak Lap. Keuangan';
        footer.appendChild(btnCetakBundel);
      }
    }
  } catch (err) {
    console.error('Error fetching proposal detail:', err);
  }
}

async function loadAuditTimeline(proposalId) {
  const container = document.getElementById('detailAuditTimeline');
  try {
    const res = await fetch(`/api/pengajuan/${proposalId}/audit`);
    const data = await res.json();
    if (data.success && data.data && data.data.length > 0) {
      container.innerHTML = '';
      data.data.forEach(log => {
        const entry = document.createElement('div');
        entry.className = 'audit-entry';
        entry.innerHTML = `
          <div class="audit-dot"></div>
          <div class="audit-time">${log.waktu_dibuat}</div>
          <div class="audit-text">
            <span class="audit-author">${log.user_nama || 'Sistem'}:</span>
            ${log.aktivitas}
          </div>
        `;
        container.appendChild(entry);
      });
    } else {
      container.innerHTML = '<div style="color:var(--text-subtle); font-size:0.78rem;">Belum ada catatan aktivitas.</div>';
    }
  } catch (err) {
    container.innerHTML = '<div style="color:var(--text-subtle); font-size:0.78rem;">-</div>';
  }
}

function closeDetailModal() {
  document.getElementById('modalDetailProposal').classList.remove('active');
}

// --- FASE 3: MODAL REVIEW BENDAHARA & 2-TIER AMBANG BATAS ---
let activeReviewProposal = null;

async function openReviewModal(id) {
  const modal = document.getElementById('modalReviewBendahara');
  modal.classList.add('active');

  const container = document.getElementById('reviewItemsListContainer');
  container.innerHTML = '<div style="text-align:center; padding:30px; color:var(--text-muted);">Memuat berkas usulan...</div>';

  try {
    const res = await fetch(`/api/pengajuan/${id}`);
    const data = await res.json();
    if (data.success && data.data) {
      activeReviewProposal = data.data;
      const p = activeReviewProposal;

      document.getElementById('reviewNomorSurat').textContent = p.nomor_surat_ajuan;
      document.getElementById('reviewNamaKegiatan').textContent = p.nama_kegiatan;
      document.getElementById('reviewSubHeader').textContent = `Diajukan oleh: ${p.pemohon_nama} • Pos: ${p.nama_pos}`;
      document.getElementById('reviewCatatanBendahara').value = p.catatan_bendahara || '';

      renderReviewItems(p.items);
      recalculateReviewTotal();
    }
  } catch (err) {
    container.innerHTML = '<div style="color:var(--rose);">Gagal memuat rincian usulan.</div>';
  }
}

function renderReviewItems(items) {
  const container = document.getElementById('reviewItemsListContainer');
  container.innerHTML = '';

  items.forEach((item, idx) => {
    const volDefault = item.volume_disetujui !== null ? item.volume_disetujui : item.volume_ajuan;
    const hargaDefault = item.harga_satuan_disetujui !== null ? item.harga_satuan_disetujui : item.harga_satuan_ajuan;

    const card = document.createElement('div');
    card.className = 'review-item-card';
    card.dataset.itemId = item.id;
    card.innerHTML = `
      <div class="review-item-original">
        <div>
          <span style="font-weight:700; color:var(--text-main);">#${idx + 1}. ${item.deskripsi_item}</span>
          <span class="badge-counter" style="font-size:0.65rem; margin-left:6px;">${item.kategori_belanja}</span>
        </div>
        <div>
          Usulan Awal: <strong>${item.volume_ajuan} ${item.satuan} × ${formatRupiah(item.harga_satuan_ajuan)}</strong> = 
          <strong style="color:var(--primary);">${formatRupiah(item.subtotal_ajuan)}</strong>
        </div>
      </div>

      <div class="review-inputs-grid">
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" style="font-size:0.7rem;">Volume Disetujui</label>
          <input type="number" class="form-input review-vol" value="${volDefault}" min="0" step="1" oninput="recalculateReviewTotal()">
        </div>

        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" style="font-size:0.7rem;">Harga Satuan Disetujui (Rp)</label>
          <input type="text" inputmode="numeric" class="form-input review-harga rupiah-input" value="${hargaDefault ? Number(hargaDefault).toLocaleString('id-ID') : '0'}" oninput="formatCurrencyInput(this); recalculateReviewTotal()">
        </div>

        <div class="form-group full-mobile" style="margin-bottom:0;">
          <label class="form-label" style="font-size:0.7rem;">Catatan Koreksi (Jika Diubah/Dipotong)</label>
          <input type="text" class="form-input review-note" placeholder="Cth: Disesuaikan standar rapat Rp 20.000" value="${item.catatan_koreksi || ''}">
        </div>
      </div>

      <div style="margin-top:8px; display:flex; justify-content:space-between; align-items:center;">
        <span style="font-size:0.72rem; color:var(--text-subtle);">Satuan: ${item.satuan}</span>
        <div>
          <span style="font-size:0.72rem; color:var(--text-muted); margin-right:4px;">Subtotal Disetujui:</span>
          <span class="review-subtotal-val" style="font-weight:700; color:var(--primary); font-family:'Outfit',sans-serif;">Rp 0</span>
        </div>
      </div>
    `;

    container.appendChild(card);
  });
}

function recalculateReviewTotal() {
  const container = document.getElementById('reviewItemsListContainer');
  const cards = container.querySelectorAll('.review-item-card');
  let totalDisetujui = 0;

  cards.forEach(card => {
    const vol = Number(card.querySelector('.review-vol').value) || 0;
    const harga = parseRupiahInput(card.querySelector('.review-harga').value);
    const subtotal = vol * harga;
    totalDisetujui += subtotal;
    card.querySelector('.review-subtotal-val').textContent = formatRupiah(subtotal);
  });

  const banner = document.getElementById('reviewThresholdBanner');
  const bannerText = document.getElementById('reviewThresholdText');
  const btnSubmit = document.getElementById('btnSubmitReview');

  // 2-Tier Approval Threshold (Ambang Batas Rp 1.000.000)
  if (totalDisetujui >= 1000000) {
    banner.className = 'threshold-banner multi-tier';
    banner.querySelector('.threshold-icon').textContent = '🛡️';
    bannerText.innerHTML = `
      <strong>Otorisasi Bertingkat (Total: ${formatRupiah(totalDisetujui)} $\ge$ Rp 1.000.000):</strong>
      <br>Karena nominal anggaran berskala besar, proposal ini akan otomatis diteruskan ke portal <strong>Kepala Sekolah</strong> untuk otorisasi final.
    `;
    btnSubmit.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M5 12h14M12 5l7 7-7 7"></path>
      </svg>
      Teruskan ke Kepala Sekolah
    `;
  } else {
    banner.className = 'threshold-banner fast-track';
    banner.querySelector('.threshold-icon').textContent = '⚡';
    bannerText.innerHTML = `
      <strong>Jalur Cepat (Total: ${formatRupiah(totalDisetujui)} < Rp 1.000.000):</strong>
      <br>Nominal berada di bawah ambang batas Rp 1.000.000. Bendahara dapat <strong>menyetujui langsung</strong> tanpa perlu menunggu Kepala Sekolah.
    `;
    btnSubmit.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M20 6L9 17l-5-5"></path>
      </svg>
      Setujui Langsung (Bendahara)
    `;
  }
}

async function handleBendaharaAction(tindakan) {
  if (!activeReviewProposal) return;

  const catatan_bendahara = document.getElementById('reviewCatatanBendahara').value.trim();
  const cards = document.querySelectorAll('#reviewItemsListContainer .review-item-card');
  const items_koreksi = [];

  cards.forEach(card => {
    const id = Number(card.dataset.itemId);
    const volume_disetujui = Number(card.querySelector('.review-vol').value) || 0;
    const harga_satuan_disetujui = parseRupiahInput(card.querySelector('.review-harga').value);
    const catatan_koreksi = card.querySelector('.review-note').value.trim();
    items_koreksi.push({
      id,
      volume_disetujui,
      harga_satuan_disetujui,
      catatan_koreksi,
      status_item: (volume_disetujui <= 0 || harga_satuan_disetujui <= 0) ? 'DITOLAK' : 'DISESUAIKAN'
    });
  });

  try {
    const res = await fetch(`/api/pengajuan/${activeReviewProposal.id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tindakan, // 'SETUJUI' atau 'REVISI'
        catatan_bendahara,
        items_koreksi
      })
    });

    const data = await res.json();
    if (data.success) {
      closeReviewModal();
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Telaah Disimpan!',
          text: data.message,
          confirmButtonColor: '#059669',
          timer: 3000
        });
      } else {
        showNotification(`✨ ${data.message}`);
      }
      await loadSummaryStats();
      await loadPosAnggaran();
      await loadProposalsList();
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: 'Gagal Memproses Telaah',
          text: data.message || 'Gagal memproses review bendahara.',
          confirmButtonColor: '#059669'
        });
      } else {
        alert(data.message || 'Gagal memproses review bendahara.');
      }
    }
  } catch (err) {
    console.error('Error submitting review:', err);
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Kesalahan Koneksi',
        text: 'Terjadi kesalahan koneksi atau server.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Terjadi kesalahan koneksi.');
    }
  }
}

function closeReviewModal() {
  document.getElementById('modalReviewBendahara').classList.remove('active');
  activeReviewProposal = null;
}

// --- FASE 3: MODAL OTORISASI KEPALA SEKOLAH ---
let activeKepsekProposal = null;

async function openKepsekModal(id) {
  const modal = document.getElementById('modalApprovalKepsek');
  modal.classList.add('active');

  const container = document.getElementById('kepsekItemsPreviewList');
  container.innerHTML = '<div style="text-align:center; padding:20px; color:var(--text-muted);">Memuat berkas telaah...</div>';

  try {
    const res = await fetch(`/api/pengajuan/${id}`);
    const data = await res.json();
    if (data.success && data.data) {
      activeKepsekProposal = data.data;
      const p = activeKepsekProposal;

      document.getElementById('kepsekNomorSurat').textContent = p.nomor_surat_ajuan;
      document.getElementById('kepsekNamaKegiatan').textContent = p.nama_kegiatan;
      document.getElementById('kepsekSubHeader').textContent = `Pemohon: ${p.pemohon_nama} (${p.pemohon_unit}) • Pos: ${p.nama_pos}`;
      document.getElementById('kepsekTotalDanaDisetujui').textContent = formatRupiah(p.total_dana_disetujui);
      document.getElementById('kepsekCatatan').value = '';

      container.innerHTML = '';
      p.items.forEach((item, idx) => {
        const itemRow = document.createElement('div');
        itemRow.style.cssText = 'display:flex; justify-content:space-between; padding:8px 0; border-bottom:1px solid var(--border-subtle);';
        itemRow.innerHTML = `
          <div>
            <span style="color:var(--text-main); font-weight:600;">#${idx+1}. ${item.deskripsi_item}</span>
            <span style="font-size:0.72rem; color:var(--text-muted); margin-left:6px;">(${item.volume_disetujui} ${item.satuan} × ${formatRupiah(item.harga_satuan_disetujui)})</span>
          </div>
          <span style="font-weight:700; color:var(--primary); font-family:'Outfit',sans-serif;">${formatRupiah(item.subtotal_disetujui)}</span>
        `;
        container.appendChild(itemRow);
      });
    }
  } catch (err) {
    container.innerHTML = '<div style="color:var(--rose);">Gagal memuat rincian usulan.</div>';
  }
}

async function handleKepsekAction(tindakan) {
  if (!activeKepsekProposal) return;

  const catatan_kepsek = document.getElementById('kepsekCatatan').value.trim();

  try {
    const res = await fetch(`/api/pengajuan/${activeKepsekProposal.id}/kepsek-decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tindakan, // 'APPROVE' atau 'REVISI'
        catatan_kepsek
      })
    });

    const data = await res.json();
    if (data.success) {
      closeKepsekModal();
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Keputusan Disimpan!',
          text: data.message,
          confirmButtonColor: '#059669',
          timer: 3000
        });
      } else {
        showNotification(`🏛️ ${data.message}`);
      }
      await loadSummaryStats();
      await loadPosAnggaran();
      await loadProposalsList();
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: 'Gagal Otorisasi',
          text: data.message || 'Gagal memproses otorisasi Kepala Sekolah.',
          confirmButtonColor: '#059669'
        });
      } else {
        alert(data.message || 'Gagal memproses otorisasi Kepala Sekolah.');
      }
    }
  } catch (err) {
    console.error('Error submitting kepsek decision:', err);
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Kesalahan Jaringan',
        text: 'Terjadi kesalahan jaringan atau server saat memproses otorisasi.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Terjadi kesalahan koneksi.');
    }
  }
}

function closeKepsekModal() {
  document.getElementById('modalApprovalKepsek').classList.remove('active');
  activeKepsekProposal = null;
}

// --- 6. Add / Edit Pos Anggaran Modal (From Phase 1) ---

function populateParentGroupDropdown() {
  const select = document.getElementById('selectParentGroup');
  if (!select) return;
  select.innerHTML = '';

  const groupsMap = new Map();
  currentPosList.forEach(item => {
    const kKode = item.kode_kelompok || (item.kode_rekening ? item.kode_rekening.split('.').slice(0, 3).join('.') : null);
    if (kKode && !groupsMap.has(kKode)) {
      groupsMap.set(kKode, {
        no: item.no_kelompok || 999,
        kode: kKode,
        nama: item.nama_kelompok || item.nama_pos,
        snp: item.snp || 'Standar Proses',
        program_induk: item.program_induk || '',
        existingCodes: []
      });
    }
    if (kKode && item.kode_rekening) {
      groupsMap.get(kKode).existingCodes.push(item.kode_rekening.trim());
    }
  });

  // Urutkan berdasarkan no_kelompok
  const sorted = Array.from(groupsMap.values()).sort((a, b) => a.no - b.no);
  sorted.forEach(g => {
    const opt = document.createElement('option');
    opt.value = g.kode;
    opt.textContent = `[${g.kode}] ${g.nama}`;
    opt.dataset.no = g.no;
    opt.dataset.nama = g.nama;
    opt.dataset.snp = g.snp;
    opt.dataset.program = g.program_induk;
    opt.dataset.codes = JSON.stringify(g.existingCodes);
    select.appendChild(opt);
  });
}

function handleParentGroupSelected() {
  const select = document.getElementById('selectParentGroup');
  if (!select || !select.selectedOptions || select.selectedOptions.length === 0) return;
  const opt = select.selectedOptions[0];

  const snp = opt.dataset.snp || 'Standar Proses';
  const program = opt.dataset.program || '';
  const baseCode = opt.value; // e.g. "03.03.04"

  const snpSelect = document.getElementById('selectSnp');
  if (snpSelect) snpSelect.value = snp;

  const progInput = document.getElementById('inputProgramInduk');
  if (progInput) progInput.value = program;

  // Hitung nomor rincian sub-kegiatan berikutnya (.01, .02, dst.)
  let existingCodes = [];
  try {
    existingCodes = JSON.parse(opt.dataset.codes || '[]');
  } catch (e) {
    existingCodes = [];
  }

  let maxSubNum = 0;
  existingCodes.forEach(c => {
    if (c.startsWith(baseCode + '.')) {
      const subPart = c.substring(baseCode.length + 1);
      const num = parseInt(subPart, 10);
      if (!isNaN(num) && num > maxSubNum) {
        maxSubNum = num;
      }
    }
  });

  const nextSubNum = String(maxSubNum + 1).padStart(2, '0');
  const suggestedCode = `${baseCode}.${nextSubNum}`;

  const kodeInput = document.getElementById('inputKodeRekening');
  if (kodeInput) kodeInput.value = suggestedCode;
}

function handlePosStructureTypeChange() {
  const isSub = document.getElementById('typeSub').checked;
  const groupSelectWrapper = document.getElementById('groupSelectWrapper');
  const newParentFieldsWrap = document.getElementById('newParentFieldsWrap');
  const labelSub = document.getElementById('labelTypeSub');
  const labelParent = document.getElementById('labelTypeParent');
  const hint = document.getElementById('posTypeHint');

  if (labelSub) labelSub.classList.toggle('active', isSub);
  if (labelParent) labelParent.classList.toggle('active', !isSub);

  if (isSub) {
    if (groupSelectWrapper) groupSelectWrapper.style.display = 'block';
    if (newParentFieldsWrap) newParentFieldsWrap.style.display = 'none';
    if (hint) hint.innerHTML = '💡 <strong>Sub-Kegiatan:</strong> Kode rekening anak otomatis menginduk ke folder kelompok yang Anda pilih.';
    handleParentGroupSelected();
  } else {
    if (groupSelectWrapper) groupSelectWrapper.style.display = 'none';
    if (newParentFieldsWrap) newParentFieldsWrap.style.display = 'block';
    if (hint) hint.innerHTML = '✨ <strong>Kelompok Induk Baru:</strong> Masukkan nama folder induk dan kode 3 blok (misal: <code>03.03.36</code>).';

    // Cari no_kelompok tertinggi + 1 untuk saran kode baru
    let maxNo = 0;
    currentPosList.forEach(p => {
      if (p.no_kelompok && p.no_kelompok > maxNo) maxNo = p.no_kelompok;
    });
    const nextGroupNo = String(maxNo + 1).padStart(2, '0');
    const inputKodeKel = document.getElementById('inputKodeKelompokBaru');
    if (inputKodeKel && !inputKodeKel.value) {
      inputKodeKel.value = `03.03.${nextGroupNo}`;
    }
    const inputKodeRek = document.getElementById('inputKodeRekening');
    if (inputKodeRek && inputKodeKel) {
      inputKodeRek.value = `${inputKodeKel.value}.01`;
    }
  }
}

function openAddPosModal() {
  if (currentUser && currentUser.role === 'GURU') {
    alert('Akses Ditolak: Akun Guru tidak memiliki wewenang untuk menambahkan pos anggaran. Hanya Bendahara, Kepala Sekolah, dan Analisis SDM yang berhak mengatur pagu anggaran sekolah.');
    return;
  }
  document.getElementById('modalPosTitle').textContent = 'Tambah Pos Anggaran Baru';
  document.getElementById('formPosAnggaran').reset();
  document.getElementById('posIdInput').value = '';

  const deleteBtnWrap = document.getElementById('modalPosDeleteBtnWrap');
  if (deleteBtnWrap) deleteBtnWrap.innerHTML = '';

  const selectorWrap = document.getElementById('posTypeSelectorWrap');
  if (selectorWrap) selectorWrap.style.display = 'block';

  document.getElementById('typeSub').checked = true;
  document.getElementById('inputVolume').value = '1';
  document.getElementById('inputSatuan').value = 'kegiatan';
  const defaultTahun = (activeGlobalTahunAjaran && activeGlobalTahunAjaran !== 'ALL')
    ? activeGlobalTahunAjaran
    : (serverActiveTahunAjaran || '2026');
  document.getElementById('inputTahunAjaran').value = defaultTahun;

  populateParentGroupDropdown();
  handlePosStructureTypeChange();

  document.getElementById('modalPos').classList.add('active');
}

function openEditPosModal(id) {
  if (!canUserManagePagu()) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Akses Ditolak',
        text: 'Perubahan pagu anggaran hanya dapat dilakukan oleh Analisis SDM Aparatur dan Kepala Sekolah.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Akses Ditolak: Perubahan pagu anggaran hanya dapat dilakukan oleh Analisis SDM Aparatur dan Kepala Sekolah.');
    }
    return;
  }
  const item = currentPosList.find(p => p.id === id);
  if (!item) return;

  document.getElementById('modalPosTitle').textContent = 'Ubah Plafon Pos Anggaran';
  document.getElementById('posIdInput').value = item.id;

  const deleteBtnWrap = document.getElementById('modalPosDeleteBtnWrap');
  if (deleteBtnWrap) {
    if (canUserManagePagu()) {
      deleteBtnWrap.innerHTML = `
        <button type="button" class="btn btn-danger btn-sm" onclick="handleDeletePosAnggaran(${item.id}, '${escapeHtml(item.nama_pos)}')">
          <i class="ti ti-trash"></i> Hapus Pos Ini
        </button>
      `;
    } else {
      deleteBtnWrap.innerHTML = '';
    }
  }

  // Sembunyikan toggle tipe saat edit pos yang sudah ada
  const selectorWrap = document.getElementById('posTypeSelectorWrap');
  if (selectorWrap) selectorWrap.style.display = 'none';
  const groupSelectWrapper = document.getElementById('groupSelectWrapper');
  if (groupSelectWrapper) groupSelectWrapper.style.display = 'none';
  const newParentFieldsWrap = document.getElementById('newParentFieldsWrap');
  if (newParentFieldsWrap) newParentFieldsWrap.style.display = 'none';

  document.getElementById('inputKodeRekening').value = item.kode_rekening || '';
  document.getElementById('selectSnp').value = item.snp || 'Standar Proses';
  document.getElementById('inputProgramInduk').value = item.program_induk || '';
  document.getElementById('inputNamaPos').value = item.nama_pos;
  document.getElementById('inputVolume').value = item.volume || 1;
  document.getElementById('inputSatuan').value = item.satuan || 'kegiatan';
  document.getElementById('inputTahunAjaran').value = item.tahun_ajaran;
  document.getElementById('inputPaguAwal').value = item.pagu_awal ? Number(item.pagu_awal).toLocaleString('id-ID') : '0';
  setRichTextValue('inputKeterangan', item.keterangan || '');

  document.getElementById('modalPos').classList.add('active');
}

function closePosModal() {
  document.getElementById('modalPos').classList.remove('active');
}

async function handleSavePosAnggaran(e) {
  e.preventDefault();
  if (currentUser && currentUser.role === 'GURU') {
    alert('Akses Ditolak: Akun Guru tidak memiliki wewenang untuk menyimpan pos anggaran.');
    return;
  }

  const id = document.getElementById('posIdInput').value;
  let payload = {
    kode_rekening: document.getElementById('inputKodeRekening').value.trim(),
    snp: document.getElementById('selectSnp').value,
    program_induk: document.getElementById('inputProgramInduk').value.trim(),
    nama_pos: document.getElementById('inputNamaPos').value.trim(),
    volume: Number(document.getElementById('inputVolume').value) || 1,
    satuan: document.getElementById('inputSatuan').value.trim() || 'kegiatan',
    pagu_awal: parseRupiahInput(document.getElementById('inputPaguAwal').value),
    tahun_ajaran: document.getElementById('inputTahunAjaran').value.trim(),
    keterangan: getRichTextValue('inputKeterangan')
  };

  if (!id) {
    const isSub = document.getElementById('typeSub').checked;
    if (isSub) {
      const selectGroup = document.getElementById('selectParentGroup');
      if (selectGroup && selectGroup.selectedOptions && selectGroup.selectedOptions.length > 0) {
        const opt = selectGroup.selectedOptions[0];
        payload.no_kelompok = Number(opt.dataset.no);
        payload.kode_kelompok = opt.value;
        payload.nama_kelompok = opt.dataset.nama;
      }
    } else {
      const namaKelBaru = (document.getElementById('inputNamaKelompokBaru').value || '').trim();
      const kodeKelBaru = (document.getElementById('inputKodeKelompokBaru').value || '').trim();
      if (namaKelBaru) payload.nama_kelompok = namaKelBaru;
      if (kodeKelBaru) payload.kode_kelompok = kodeKelBaru;
    }
  }

  try {
    let url = '/api/pos-anggaran';
    let method = 'POST';

    if (id) {
      url = `/api/pos-anggaran/${id}`;
      method = 'PUT';
    }

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (data.success) {
      closePosModal();
      showNotification(data.message || 'Pos anggaran berhasil disimpan!');
      await loadSummaryStats();
      await loadPosAnggaran();
    } else {
      alert(data.message || 'Gagal menyimpan');
    }
  } catch (err) {
    console.error('Error saving pos anggaran:', err);
  }
}

// Toast Notification (SweetAlert2 dengan Fallback Native)
function showNotification(msg, icon = 'success') {
  const toast = getSwalToast();
  if (toast) {
    const cleanMsg = String(msg).replace(/^[✓✨🏛️🎉✅]\s*/, '');
    toast.fire({
      icon: icon,
      title: cleanMsg
    });
    return;
  }

  const toastEl = document.createElement('div');
  toastEl.style.cssText = `
    position: fixed;
    top: 20px;
    left: 50%;
    transform: translateX(-50%);
    background: #0f172a;
    border: 1px solid #334155;
    color: #ffffff;
    padding: 12px 22px;
    border-radius: var(--radius-full);
    font-size: 0.85rem;
    font-weight: 600;
    z-index: 999;
    box-shadow: 0 10px 25px rgba(15, 23, 42, 0.25);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    gap: 8px;
    animation: fadeInDown 0.3s ease;
  `;
  toastEl.innerHTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5">
      <path d="M20 6L9 17l-5-5"></path>
    </svg>
    <span>${msg}</span>
  `;
  document.body.appendChild(toastEl);
  setTimeout(() => {
    toastEl.style.opacity = '0';
    toastEl.style.transition = 'opacity 0.4s ease';
    setTimeout(() => toastEl.remove(), 400);
  }, 3000);
}

// ==========================================================================
// FASE 4: LOGIKA MODUL PENCAIRAN KAS (CASH DISBURSEMENT)
// ==========================================================================

// Validasi Ekstensi dan Tipe Berkas (Hanya Gambar & PDF)
function validateUploadedFile(file, allowPdf = true) {
  if (!file) return false;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const validExts = allowPdf ? ['jpg', 'jpeg', 'png', 'webp', 'pdf'] : ['jpg', 'jpeg', 'png', 'webp'];
  const validTypes = allowPdf
    ? ['image/jpeg', 'image/png', 'image/webp', 'image/jpg', 'application/pdf']
    : ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];

  const isExtValid = validExts.includes(ext);
  const isTypeValid = validTypes.includes(file.type) || file.type.startsWith('image/');

  if (!isExtValid && !isTypeValid) {
    const jenisStr = allowPdf ? 'file gambar (JPG, PNG) atau dokumen PDF' : 'file foto/gambar (JPG, PNG)';
    showNotification(`Format berkas tidak diizinkan! Hanya diperbolehkan mengunggah ${jenisStr}.`, 'error');
    return false;
  }
  return true;
}

let activeCairkanProposal = null;
let selectedCairkanTransferFile = null;

function handleCairkanFileSelect(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!validateUploadedFile(file, true)) {
    event.target.value = '';
    return;
  }
  selectedCairkanTransferFile = file;
  const wrap = document.getElementById('cairkanBuktiTransferPreviewWrap');
  const nameSpan = document.getElementById('cairkanBuktiTransferFileName');
  if (wrap && nameSpan) {
    wrap.style.display = 'flex';
    nameSpan.textContent = `${file.name} (${Math.round(file.size / 1024)} KB)`;
  }
}

function clearCairkanFile(event) {
  if (event) event.stopPropagation();
  selectedCairkanTransferFile = null;
  const input = document.getElementById('cairkanBuktiTransferFile');
  if (input) input.value = '';
  const wrap = document.getElementById('cairkanBuktiTransferPreviewWrap');
  if (wrap) wrap.style.display = 'none';
}

async function openCairkanModal(proposalId) {
  const modal = document.getElementById('modalCairkanDana');
  modal.classList.add('active');

  try {
    const res = await fetch(`/api/pengajuan/${proposalId}`);
    const data = await res.json();
    if (data.success && data.data) {
      activeCairkanProposal = data.data;
      const p = activeCairkanProposal;

      document.getElementById('cairkanProposalId').value = p.id;
      document.getElementById('cairkanNomorSurat').textContent = p.nomor_surat_ajuan;
      document.getElementById('cairkanNamaKegiatan').textContent = p.nama_kegiatan;
      document.getElementById('cairkanSubHeader').textContent = `Pemohon: ${p.pemohon_nama} (${p.pemohon_unit}) • Pos: ${p.nama_pos}`;
      document.getElementById('cairkanTotalDanaDisplay').textContent = formatRupiah(p.total_dana_disetujui);

      // Default data penerima & tanggal
      document.getElementById('cairkanPenerimaDana').value = p.pemohon_nama;
      document.getElementById('cairkanTanggal').value = new Date().toISOString().split('T')[0];
      document.getElementById('cairkanCatatan').value = '';
      document.getElementById('cairkanNomorRef').value = '';
      document.getElementById('cairkanNomorRekening').value = '';

      // Kode Kwitansi & Bukti Transfer
      const elKode = document.getElementById('cairkanNomorKodeKwitansi');
      if (elKode) elKode.value = p.nomor_kode_kwitansi || '7';
      selectedCairkanTransferFile = null;
      const wrapTf = document.getElementById('cairkanBuktiTransferPreviewWrap');
      const nameTf = document.getElementById('cairkanBuktiTransferFileName');
      if (p.file_bukti_transfer_url && wrapTf && nameTf) {
        wrapTf.style.display = 'flex';
        nameTf.textContent = p.file_bukti_transfer_url.split('/').pop();
      } else if (wrapTf) {
        wrapTf.style.display = 'none';
      }

      // Reset ke mode Kas Tunai
      const radioTunai = document.querySelector('input[name="metode_pencairan"][value="TUNAI"]');
      if (radioTunai) radioTunai.checked = true;
      handlePaymentMethodChange();
    }
  } catch (err) {
    console.error('Error fetching proposal for disbursement:', err);
    showNotification('Gagal memuat data proposal untuk pencairan.');
  }
}

function closeCairkanModal() {
  document.getElementById('modalCairkanDana').classList.remove('active');
  activeCairkanProposal = null;
  selectedCairkanTransferFile = null;
}

function handlePaymentMethodChange() {
  const selectedMetode = document.querySelector('input[name="metode_pencairan"]:checked')?.value || 'TUNAI';
  const sectionTransfer = document.getElementById('sectionTransferBank');
  const labelTunai = document.getElementById('labelMethodTunai');
  const labelTransfer = document.getElementById('labelMethodTransfer');

  if (selectedMetode === 'TRANSFER_BANK') {
    sectionTransfer.style.display = 'block';
    labelTransfer.classList.add('active');
    labelTunai.classList.remove('active');
  } else {
    sectionTransfer.style.display = 'none';
    labelTunai.classList.add('active');
    labelTransfer.classList.remove('active');
  }
}

async function handlePencairanSubmit(e) {
  e.preventDefault();
  if (!activeCairkanProposal) return;

  const id = activeCairkanProposal.id;
  const metode_pencairan = document.querySelector('input[name="metode_pencairan"]:checked')?.value || 'TUNAI';
  const bank_tujuan = document.getElementById('cairkanBankTujuan').value;
  const nomor_rekening = document.getElementById('cairkanNomorRekening').value.trim();
  const nomor_referensi_transfer = document.getElementById('cairkanNomorRef').value.trim();
  const penerima_dana = document.getElementById('cairkanPenerimaDana').value.trim();
  const tanggal_pencairan = document.getElementById('cairkanTanggal').value;
  const catatan_pencairan = document.getElementById('cairkanCatatan').value.trim();
  const nomor_kode_kwitansi = document.getElementById('cairkanNomorKodeKwitansi')?.value.trim() || '7';

  const formData = new FormData();
  formData.append('metode_pencairan', metode_pencairan);
  formData.append('bank_tujuan', bank_tujuan);
  formData.append('nomor_rekening', nomor_rekening);
  formData.append('nomor_referensi_transfer', nomor_referensi_transfer);
  formData.append('penerima_dana', penerima_dana);
  formData.append('tanggal_pencairan', tanggal_pencairan);
  formData.append('catatan_pencairan', catatan_pencairan);
  formData.append('nomor_kode_kwitansi', nomor_kode_kwitansi);

  if (selectedCairkanTransferFile) {
    formData.append('file_bukti_transfer', selectedCairkanTransferFile);
  }

  try {
    const res = await fetch(`/api/pengajuan/${id}/cairkan`, {
      method: 'POST',
      body: formData
    });

    const data = await res.json();
    if (data.success) {
      closeCairkanModal();
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Kas Berhasil Dicairkan!',
          html: `
            <p>${data.message}</p>
            <div style="margin-top: 14px; display: flex; gap: 8px; justify-content: center; flex-wrap: wrap;">
              <a href="/cetak-lpj-bundel/${id}" target="_blank" class="btn btn-outline-primary" style="font-size: 0.85rem; padding: 6px 12px; text-decoration: none;">
                📑 Cetak Bundel Kwitansi &amp; Dokumen
              </a>
            </div>
          `,
          confirmButtonColor: '#059669',
          confirmButtonText: 'Tutup'
        });
      } else {
        showNotification(`✓ ${data.message}`);
      }
      loadSummaryStats();
      loadPosAnggaran();
      loadProposalsList();
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: 'Gagal Mencairkan Kas',
          text: data.message,
          confirmButtonColor: '#059669'
        });
      } else {
        alert(`Gagal mencairkan kas: ${data.message}`);
      }
    }
  } catch (err) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Kesalahan Jaringan',
        text: `Terjadi kesalahan saat mencairkan kas: ${err.message}`,
        confirmButtonColor: '#059669'
      });
    } else {
      alert(`Terjadi kesalahan jaringan saat mencairkan kas: ${err.message}`);
    }
  }
}

// Upload / Perbarui Bukti Transfer Kas Langsung (Untuk Usulan yang Sudah Dicairkan)
let activeUploadTransferProposalId = null;

function triggerUploadBuktiTransfer(proposalId) {
  activeUploadTransferProposalId = proposalId;
  let fileInput = document.getElementById('hiddenUploadTransferInput');
  if (!fileInput) {
    fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.id = 'hiddenUploadTransferInput';
    fileInput.accept = 'image/*,application/pdf';
    fileInput.style.display = 'none';
    fileInput.onchange = handleUploadTransferFileDirect;
    document.body.appendChild(fileInput);
  }
  fileInput.click();
}

async function handleUploadTransferFileDirect(e) {
  const file = e.target.files[0];
  if (!file || !activeUploadTransferProposalId) return;
  if (!validateUploadedFile(file, true)) {
    e.target.value = '';
    return;
  }

  const id = activeUploadTransferProposalId;
  const formData = new FormData();
  formData.append('file_bukti_transfer', file);

  try {
    showNotification('Mengunggah bukti transfer kas...');
    const res = await fetch(`/api/pengajuan/${id}/bukti-transfer`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (data.success) {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Bukti Transfer Berhasil Disimpan!',
          html: `<p>${data.message}</p><p style="font-size:0.8rem; color:#64748b; margin-top:8px;">Halaman Lampiran Bukti Transfer di Bundel LPJ kini telah terlampir resmi.</p>`,
          confirmButtonColor: '#059669'
        });
      } else {
        showNotification(`✓ ${data.message}`);
      }
      loadProposalsList();
      openProposalDetail(id);
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: 'Gagal Mengunggah',
          text: data.message,
          confirmButtonColor: '#ef4444'
        });
      } else {
        alert(data.message || 'Gagal mengunggah bukti transfer.');
      }
    }
  } catch (err) {
    console.error('Error uploading transfer proof:', err);
    alert('Terjadi kesalahan saat mengunggah bukti transfer.');
  } finally {
    e.target.value = '';
    activeUploadTransferProposalId = null;
  }
}

// ==========================================================================
// FASE 5: MODUL LPJ (LAPORAN PERTANGGUNGJAWABAN) & REKONSILIASI KAS
// ==========================================================================

// State Editor Halaman Penuh LPJ
let activeLpjProposal = null;
let selectedEditorMasterFile = null;
let selectedEditorDaftarHadirFile = null;
let selectedEditorBuktiTransferFile = null;
let editorReceiptRows = [];
let nextEditorReceiptId = 1;
let editorFotoRows = [];
let nextEditorFotoId = 1;

// Kompatibilitas mundur modal
function openSubmitLpjModal(proposalId) {
  navigateToLpjEditor(proposalId);
}
function closeSubmitLpjModal() {
  goBackFromLpjEditor();
}

function toggleLpjFloatingSidebar(show, persist = true) {
  const sidebar = document.getElementById('lpjFloatingSidebar');
  const toggleBtn = document.getElementById('lpjFloatingToggleBtn');
  if (!sidebar || !toggleBtn) return;

  if (show) {
    sidebar.style.display = 'flex';
    toggleBtn.style.display = 'none';
    if (persist && window.innerWidth >= 1180) {
      try { localStorage.setItem('lpj_float_sidebar_open', '1'); } catch (_) {}
    }
  } else {
    sidebar.style.display = 'none';
    toggleBtn.style.display = 'inline-flex';
    if (persist && window.innerWidth >= 1180) {
      try { localStorage.setItem('lpj_float_sidebar_open', '0'); } catch (_) {}
    }
  }
}
window.toggleLpjFloatingSidebar = toggleLpjFloatingSidebar;

async function renderLpjFloatingSidebar(activeProposalId) {
  const listEl = document.getElementById('lpjFloatingSidebarList');
  const badgeCount = document.getElementById('lpjFloatCountBadge');
  const toggleCount = document.getElementById('lpjFloatToggleCount');
  if (!listEl) return;

  // Pada layar kecil (< 1180px), selalu mulai dalam keadaan tersembunyi agar tidak menutupi form/tabel
  let shouldOpen = false;
  if (window.innerWidth >= 1180) {
    let savedPref = null;
    try { savedPref = localStorage.getItem('lpj_float_sidebar_open'); } catch (_) {}
    shouldOpen = savedPref !== null ? savedPref === '1' : true;
  }
  toggleLpjFloatingSidebar(shouldOpen, false);

  try {
    if (!currentProposals || currentProposals.length === 0) {
      const res = await fetch('/api/pengajuan');
      const data = await res.json();
      if (data.success && Array.isArray(data.data)) {
        currentProposals = data.data;
      }
    }
  } catch (err) {
    console.warn('Gagal memuat daftar laporan sidebar:', err);
  }

  const all = currentProposals || [];
  const activeIdNum = Number(activeProposalId);
  const canManageAll = currentUser && ['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role);

  const items = all.filter(item => {
    const canAccess = canManageAll || (currentUser && item.user_id === currentUser.id);
    if (!canAccess) return false;
    const isInProgressLpj = ['DICAIRKAN', 'MENUNGGU_VERIFIKASI_LPJ'].includes(item.status);
    return isInProgressLpj || item.id === activeIdNum;
  });

  if (badgeCount) badgeCount.textContent = items.length;
  if (toggleCount) toggleCount.textContent = items.length;

  if (items.length === 0) {
    listEl.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--text-muted); font-size: 0.78rem;">Belum ada laporan LPJ lain yang sedang dibuat.</div>';
    return;
  }

  listEl.innerHTML = items.map(item => {
    const isActive = item.id === activeIdNum;
    let statusBadgeText = 'Siap LPJ';
    let statusBadgeCls = 'badge-info';
    if (item.status === 'DICAIRKAN' && item.lpj && item.lpj.status_lpj === 'DRAFT') {
      statusBadgeText = 'Draft LPJ';
      statusBadgeCls = 'badge-warning';
    } else if (item.status === 'MENUNGGU_VERIFIKASI_LPJ') {
      statusBadgeText = 'Verifikasi';
      statusBadgeCls = 'badge-warning';
    } else if (item.status === 'SELESAI') {
      statusBadgeText = 'Selesai';
      statusBadgeCls = 'badge-success';
    }

    const danaCair = formatRupiah(item.total_dana_disetujui || item.total_dana_diajukan || 0);
    return `
      <button type="button" class="lpj-float-item ${isActive ? 'active' : ''}" onclick="navigateToLpjEditor(${item.id})" title="${escapeHtml(item.nama_kegiatan)}">
        <div class="lpj-float-item-top">
          <span class="lpj-float-item-no">${escapeHtml(item.nomor_surat_ajuan || '-')}</span>
          <span class="lpj-float-status ${statusBadgeCls}">${statusBadgeText}</span>
        </div>
        <div class="lpj-float-item-name">${escapeHtml(item.nama_kegiatan)}</div>
        <div class="lpj-float-item-meta">
          <span>${danaCair}</span>
          ${isActive ? '<span class="lpj-float-active-dot">Sedang Dibuka</span>' : '<span class="lpj-float-open-hint">Buka →</span>'}
        </div>
      </button>
    `;
  }).join('');
}

let selectedEditorJasaPerjanjianFile = null;
let existingEditorJasaPerjanjianUrl = null;

const LPJ_ALL_COMPONENTS = [
  { key: 'cover', label: 'Cover Resmi Laporan', desc: 'Sampul depan berbingkai resmi + logo sekolah (Wajib di urutan #1)', locked: true },
  { key: 'narasi', label: 'Narasi Pelaksanaan & Evaluasi', desc: 'Kop Bali, tujuan, tempat, peserta, resume hasil, kendala & solusi' },
  { key: 'kwitansi', label: 'Kwitansi Resmi Pembayaran', desc: 'Kop Bali, terbilang, nominal & 6 tanda tangan (Wakasek sesuai bidang)' },
  { key: 'rincian_belanja', label: 'Rincian Realisasi Belanja (LPJ vs RAB)', desc: 'Kop Bali, perbandingan dana cair vs belanja riil & sisa kas' },
  { key: 'nota_pesanan', label: 'Nota Pesanan Barang', desc: 'Surat pemesanan resmi ke toko/penyedia barang' },
  { key: 'bast', label: 'Berita Acara Serah Terima (BAST)', desc: 'Kop Bali, serah terima barang Pihak Pertama & Pengurus Barang' },
  { key: 'daftar_barang', label: 'Daftar Barang / Serah Terima Pekerjaan', desc: 'Kop Bali, tabel rincian volume, harga satuan & kondisi barang' },
  { key: 'perjanjian', label: 'Surat Perjanjian Kerja Sama / Kontrak', desc: 'Scan PDF atau teks naskah perjanjian kerja sama mitra/jasa' },
  { key: 'transfer', label: 'Bukti Transfer / Setoran Bank', desc: 'Lampiran slip transfer pencairan atau setoran bank' },
  { key: 'nota_toko', label: 'Bukti Nota / Faktur Toko Fisik', desc: 'Lampiran foto/scan struk, nota toko, atau bundel kuitansi' },
  { key: 'daftar_hadir', label: 'Lampiran Daftar Hadir / Presensi', desc: 'Lampiran berkas PDF/scan daftar hadir peserta & panitia' },
  { key: 'foto', label: 'Dokumentasi Foto Kegiatan', desc: 'Lampiran foto-foto pelaksanaan (2 foto per halaman A4)' }
];

let lpjModalItems = [];

function getDefaultComponentsForBidang(bidang, templateKey) {
  const b = String(bidang || '').toUpperCase();
  if (templateKey === 'PENGADAAN_JASA' || b === 'HUMAS') {
    return ['cover', 'kwitansi', 'foto', 'perjanjian', 'transfer'];
  }
  if (templateKey === 'PENGADAAN_BARANG' || b === 'SARPRAS') {
    return ['cover', 'kwitansi', 'nota_pesanan', 'bast', 'daftar_barang', 'foto', 'nota_toko', 'transfer'];
  }
  return ['cover', 'narasi', 'kwitansi', 'rincian_belanja', 'transfer', 'nota_toko', 'daftar_hadir', 'foto'];
}

function initLpjModalItems(selectedOrderedKeys) {
  const validKeys = new Set(LPJ_ALL_COMPONENTS.map(c => c.key));
  const cleanSelected = ['cover'];
  (Array.isArray(selectedOrderedKeys) ? selectedOrderedKeys : []).forEach(k => {
    if (k !== 'cover' && validKeys.has(k) && !cleanSelected.includes(k)) {
      cleanSelected.push(k);
    }
  });
  const selectedSet = new Set(cleanSelected);
  const items = cleanSelected.map(k => ({ key: k, checked: true }));
  LPJ_ALL_COMPONENTS.forEach(c => {
    if (!selectedSet.has(c.key)) {
      items.push({ key: c.key, checked: false });
    }
  });
  lpjModalItems = items;
}

function getSelectedOrderedLpjComponents() {
  if (!Array.isArray(lpjModalItems) || lpjModalItems.length === 0) {
    return ['cover', 'narasi', 'kwitansi', 'rincian_belanja', 'transfer', 'nota_toko', 'daftar_hadir', 'foto'];
  }
  return lpjModalItems.filter(it => it.checked || it.key === 'cover').map(it => it.key);
}

function renderKomponenChecklistModal() {
  const container = document.getElementById('komponenLaporanChecklist');
  if (!container) return;
  const metaMap = Object.fromEntries(LPJ_ALL_COMPONENTS.map(c => [c.key, c]));

  container.innerHTML = lpjModalItems.map((it, idx) => {
    const meta = metaMap[it.key] || { label: it.key, desc: '', locked: false };
    const isFirstMovable = idx <= 1;
    const isLast = idx >= lpjModalItems.length - 1;
    return `
      <div class="komponen-check-row ${it.checked ? 'is-checked' : ''} ${meta.locked ? 'is-locked' : ''}">
        <div class="komponen-order-num">#${idx + 1}</div>
        <label class="komponen-check-label">
          <input type="checkbox"
            ${it.checked ? 'checked' : ''}
            ${meta.locked ? 'disabled' : ''}
            onchange="toggleLpjComponentCheck('${it.key}', this.checked)">
          <div class="komponen-check-text">
            <div class="komponen-check-title">${escapeHtml(meta.label)} ${meta.locked ? '<span class="komponen-lock-badge">Wajib #1</span>' : ''}</div>
            <div class="komponen-check-desc">${escapeHtml(meta.desc)}</div>
          </div>
        </label>
        <div class="komponen-move-btns">
          ${meta.locked ? '<span style="font-size:0.7rem;color:#64748b;padding:0 6px;">Terkunci</span>' : `
            <button type="button" class="btn-move-comp" ${isFirstMovable ? 'disabled' : ''} onclick="moveLpjComponent(${idx}, -1)" title="Geser Naik">↑</button>
            <button type="button" class="btn-move-comp" ${isLast ? 'disabled' : ''} onclick="moveLpjComponent(${idx}, 1)" title="Geser Turun">↓</button>
          `}
        </div>
      </div>
    `;
  }).join('');
}

function toggleLpjComponentCheck(key, checked) {
  if (key === 'cover') return;
  const item = lpjModalItems.find(it => it.key === key);
  if (item) item.checked = !!checked;
  renderKomponenChecklistModal();
}
window.toggleLpjComponentCheck = toggleLpjComponentCheck;

function moveLpjComponent(idx, dir) {
  const target = idx + dir;
  if (idx < 1 || target < 1 || target >= lpjModalItems.length) return;
  const tmp = lpjModalItems[idx];
  lpjModalItems[idx] = lpjModalItems[target];
  lpjModalItems[target] = tmp;
  renderKomponenChecklistModal();
}
window.moveLpjComponent = moveLpjComponent;

function applyLpjPreset(presetKey) {
  const keys = getDefaultComponentsForBidang('', presetKey);
  initLpjModalItems(keys);
  renderKomponenChecklistModal();
}
window.applyLpjPreset = applyLpjPreset;

function openModalKomponenLaporan() {
  renderKomponenChecklistModal();
  const modal = document.getElementById('modalKomponenLaporan');
  if (modal) modal.classList.add('active');
}
window.openModalKomponenLaporan = openModalKomponenLaporan;

function closeModalKomponenLaporan() {
  const modal = document.getElementById('modalKomponenLaporan');
  if (modal) modal.classList.remove('active');
}
window.closeModalKomponenLaporan = closeModalKomponenLaporan;

function renderEditorKomponenSummary() {
  const box = document.getElementById('editorLpjKomponenSummary');
  if (!box) return;
  const metaMap = Object.fromEntries(LPJ_ALL_COMPONENTS.map(c => [c.key, c]));
  const selected = getSelectedOrderedLpjComponents();
  box.innerHTML = selected.map((k, i) => `
    <span class="lpj-komp-pill"><strong>${i + 1}.</strong> ${escapeHtml((metaMap[k] && metaMap[k].label) || k)}</span>
  `).join('');
}

function applyLpjComponentsSelection() {
  closeModalKomponenLaporan();
  renderEditorKomponenSummary();
  applyLpjComponentsLayout();
}
window.applyLpjComponentsSelection = applyLpjComponentsSelection;

function applyLpjComponentsLayout() {
  const selected = getSelectedOrderedLpjComponents();
  const active = new Set(selected);

  const hasKwitansi = active.has('kwitansi');
  const hasPerjanjian = active.has('perjanjian');
  const hasBarang = active.has('nota_pesanan') || active.has('bast') || active.has('daftar_barang');
  const hasNarasi = active.has('narasi');
  const hasNota = active.has('rincian_belanja') || active.has('nota_toko');
  const hasDaftarHadir = active.has('daftar_hadir');
  const hasFoto = active.has('foto');
  const hasTransfer = active.has('transfer');

  const jasaCard = document.getElementById('editorLpjPengadaanJasaCard');
  if (jasaCard) {
    jasaCard.style.display = (hasKwitansi || hasPerjanjian) ? 'block' : 'none';
    const partKwitansi = jasaCard.querySelector('[data-lpj-part="kwitansi"]');
    if (partKwitansi) partKwitansi.style.display = hasKwitansi ? 'block' : 'none';
    const partPerjanjian = jasaCard.querySelector('[data-lpj-part="perjanjian"]');
    if (partPerjanjian) partPerjanjian.style.display = hasPerjanjian ? 'block' : 'none';
  }

  const barangCard = document.getElementById('editorLpjPengadaanBarangCard');
  if (barangCard) barangCard.style.display = hasBarang ? 'block' : 'none';

  const narasiCard = document.getElementById('editorLpjNarasiCard');
  if (narasiCard) narasiCard.style.display = hasNarasi ? 'block' : 'none';
  const resumeCard = document.getElementById('editorLpjResumeCard');
  if (resumeCard) resumeCard.style.display = hasNarasi ? 'block' : 'none';

  const notaCard = document.getElementById('editorLpjNotaCard');
  if (notaCard) notaCard.style.display = hasNota ? 'block' : 'none';

  const daftarHadirCard = document.getElementById('editorLpjDaftarHadirCard');
  if (daftarHadirCard) daftarHadirCard.style.display = hasDaftarHadir ? 'block' : 'none';

  const fotoCard = document.getElementById('editorLpjFotoCard');
  if (fotoCard) fotoCard.style.display = hasFoto ? 'block' : 'none';

  const catatanCard = document.getElementById('editorLpjCatatanCard');
  if (catatanCard) catatanCard.style.display = (hasNarasi || active.has('rincian_belanja')) ? 'block' : 'none';

  const pajakCard = document.getElementById('editorLpjPajakCard');
  if (pajakCard) pajakCard.style.display = (hasKwitansi || hasNota) ? 'block' : 'none';

  const elTem = document.getElementById('editorLpjTempat');
  const elPes = document.getElementById('editorLpjPeserta');
  if (elTem) elTem.required = hasNarasi;
  if (elPes) elPes.required = hasNarasi;

  const cardTransfer = document.getElementById('editorLpjBendaharaTransferCard');
  if (cardTransfer) {
    cardTransfer.style.display = hasTransfer ? 'block' : 'none';
  }

  const tplInput = document.getElementById('editorLpjTemplateSelect');
  if (tplInput) {
    if (hasBarang) tplInput.value = 'PENGADAAN_BARANG';
    else if (hasPerjanjian) tplInput.value = 'PENGADAAN_JASA';
    else tplInput.value = 'KEGIATAN';
  }
}
window.applyLpjComponentsLayout = applyLpjComponentsLayout;

function toggleLpjTemplateMode(templateKey) {
  applyLpjPreset(templateKey);
  renderEditorKomponenSummary();
  applyLpjComponentsLayout();
}
window.toggleLpjTemplateMode = toggleLpjTemplateMode;

function parseQtyFromVolumeText(volStr) {
  const m = String(volStr || '1').match(/[\d.,]+/);
  if (!m) return 1;
  const num = Number(m[0].replace(/\./g, '').replace(',', '.'));
  return isNaN(num) || num <= 0 ? 1 : num;
}

function addEditorBarangRow(data = {}) {
  const tbody = document.getElementById('editorBarangItemsBody');
  if (!tbody) return;
  const idx = tbody.children.length + 1;
  const harga = Number(data.harga_satuan) || 0;
  const volText = data.volume || '1 Unit';
  const tr = document.createElement('tr');
  tr.className = 'editor-barang-row';
  tr.innerHTML = `
    <td class="excel-cell-no"><span class="barang-row-no">${idx}</span></td>
    <td><input type="text" class="excel-input barang-nama" placeholder="Nama barang" value="${escapeHtml(data.nama_barang || '')}"></td>
    <td><input type="text" class="excel-input barang-spek" placeholder="Spesifikasi teknis" value="${escapeHtml(data.spesifikasi || '')}"></td>
    <td><input type="text" class="excel-input excel-input-center barang-vol" placeholder="1 Set" value="${escapeHtml(volText)}" oninput="recalculateEditorBarangTotals()"></td>
    <td><input type="text" inputmode="numeric" class="excel-input excel-input-right rupiah-input barang-harga" placeholder="0" value="${harga ? harga.toLocaleString('id-ID') : ''}" oninput="formatCurrencyInput(this); recalculateEditorBarangTotals()"></td>
    <td class="excel-cell-subtotal"><span class="barang-subtotal">Rp 0</span></td>
    <td class="excel-cell-action">
      <button type="button" class="btn-excel-remove" onclick="removeEditorBarangRow(this)" title="Hapus baris"><i class="ti ti-trash"></i></button>
    </td>
  `;
  tbody.appendChild(tr);
  recalculateEditorBarangTotals();
}
window.addEditorBarangRow = addEditorBarangRow;

function removeEditorBarangRow(btn) {
  const tbody = document.getElementById('editorBarangItemsBody');
  if (!tbody || tbody.children.length <= 1) return;
  btn.closest('tr').remove();
  tbody.querySelectorAll('.barang-row-no').forEach((el, i) => {
    el.textContent = i + 1;
  });
  recalculateEditorBarangTotals();
}
window.removeEditorBarangRow = removeEditorBarangRow;

function recalculateEditorBarangTotals() {
  const tbody = document.getElementById('editorBarangItemsBody');
  if (!tbody) return 0;
  let subtotal = 0;
  tbody.querySelectorAll('tr.editor-barang-row').forEach(tr => {
    const qty = parseQtyFromVolumeText(tr.querySelector('.barang-vol')?.value);
    const harga = parseRupiahInput(tr.querySelector('.barang-harga')?.value || '0');
    const jml = Math.round(qty * harga);
    subtotal += jml;
    const subEl = tr.querySelector('.barang-subtotal');
    if (subEl) subEl.textContent = formatRupiah(jml);
  });
  const ppn = Number(document.getElementById('editorBarangPpnPersen')?.value || 0);
  const total = subtotal + (ppn > 0 ? Math.round(subtotal * (ppn / 100)) : 0);
  const disp = document.getElementById('editorBarangTotalDisplay');
  if (disp) disp.textContent = formatRupiah(total);
  return total;
}
window.recalculateEditorBarangTotals = recalculateEditorBarangTotals;

function collectEditorBarangMeta() {
  const tbody = document.getElementById('editorBarangItemsBody');
  const items_barang = [];
  if (tbody) {
    tbody.querySelectorAll('tr.editor-barang-row').forEach(tr => {
      const nama_barang = (tr.querySelector('.barang-nama')?.value || '').trim();
      const spesifikasi = (tr.querySelector('.barang-spek')?.value || '').trim();
      const volume = (tr.querySelector('.barang-vol')?.value || '1 Unit').trim();
      const harga_satuan = parseRupiahInput(tr.querySelector('.barang-harga')?.value || '0');
      const qty = parseQtyFromVolumeText(volume);
      if (nama_barang || harga_satuan > 0) {
        items_barang.push({
          nama_barang: nama_barang || 'Barang',
          spesifikasi: spesifikasi || nama_barang || '-',
          volume,
          harga_satuan,
          jumlah: Math.round(qty * harga_satuan)
        });
      }
    });
  }
  return {
    nomor_surat: (document.getElementById('editorBarangNomorSurat')?.value || '').trim(),
    ppn_persen: Number(document.getElementById('editorBarangPpnPersen')?.value || 0),
    untuk_pembayaran: (document.getElementById('editorBarangUntukPembayaran')?.value || '').trim(),
    nama_toko: (document.getElementById('editorBarangNamaToko')?.value || '').trim(),
    nama_penyedia: (document.getElementById('editorBarangNamaPenyedia')?.value || '').trim(),
    jabatan_penyedia: (document.getElementById('editorBarangJabatanPenyedia')?.value || '').trim(),
    alamat_penyedia: (document.getElementById('editorBarangAlamatPenyedia')?.value || '').trim(),
    pemesan_nama: (document.getElementById('editorBarangPemesanNama')?.value || '').trim(),
    pemesan_nip: (document.getElementById('editorBarangPemesanNip')?.value || '').trim(),
    items_barang
  };
}

function handleEditorJasaPerjanjianSelect(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!validateUploadedFile(file, true)) {
    event.target.value = '';
    return;
  }
  selectedEditorJasaPerjanjianFile = file;
  existingEditorJasaPerjanjianUrl = null;
  const wrap = document.getElementById('editorJasaPerjanjianPreviewWrap');
  const nameEl = document.getElementById('editorJasaPerjanjianFileName');
  if (wrap && nameEl) {
    wrap.style.display = 'flex';
    nameEl.textContent = `${file.name} (${Math.round(file.size / 1024)} KB)`;
  }
}
window.handleEditorJasaPerjanjianSelect = handleEditorJasaPerjanjianSelect;

function clearEditorJasaPerjanjian(event) {
  if (event) event.stopPropagation();
  selectedEditorJasaPerjanjianFile = null;
  existingEditorJasaPerjanjianUrl = null;
  const inp = document.getElementById('editorJasaFilePerjanjianInput');
  if (inp) inp.value = '';
  const wrap = document.getElementById('editorJasaPerjanjianPreviewWrap');
  if (wrap) wrap.style.display = 'none';
}
window.clearEditorJasaPerjanjian = clearEditorJasaPerjanjian;

function previewEditorJasaPerjanjian() {
  if (selectedEditorJasaPerjanjianFile) {
    if (activePreviewObjectUrl) URL.revokeObjectURL(activePreviewObjectUrl);
    activePreviewObjectUrl = URL.createObjectURL(selectedEditorJasaPerjanjianFile);
    openFilePreviewModal(activePreviewObjectUrl, selectedEditorJasaPerjanjianFile.name);
  } else if (existingEditorJasaPerjanjianUrl) {
    openFilePreviewModal(existingEditorJasaPerjanjianUrl, existingEditorJasaPerjanjianUrl.split('/').pop());
  }
}
window.previewEditorJasaPerjanjian = previewEditorJasaPerjanjian;

/**
 * Navigasi ke Halaman Editor LPJ Terpisah
 */
async function navigateToLpjEditor(proposalId) {
  setAppHash(`lpj/${proposalId}`);
  if (typeof switchView === 'function') {
    switchView('formLpj');
  } else {
    document.querySelectorAll('.app-view').forEach(v => v.classList.remove('active'));
    const v = document.getElementById('viewFormLpj');
    if (v) v.classList.add('active');
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
  renderLpjFloatingSidebar(proposalId);

  try {
    const res = await fetch(`/api/pengajuan/${proposalId}`);
    const data = await res.json();
    if (!data.success || !data.data) {
      showNotification('Gagal memuat rincian usulan untuk LPJ');
      return;
    }

    const p = data.data;
    activeLpjProposal = p;

    // Reset Form
    const elId = document.getElementById('editorLpjProposalId');
    if (elId) elId.value = p.id;
    const elNomor = document.getElementById('editorLpjNomorSurat');
    if (elNomor) elNomor.textContent = p.nomor_surat_ajuan;
    const elNama = document.getElementById('editorLpjNamaKegiatan');
    if (elNama) elNama.textContent = p.nama_kegiatan;
    const elSub = document.getElementById('editorLpjSubHeader');
    if (elSub) elSub.textContent = `Pemohon: ${p.pemohon_nama} (${p.pemohon_unit}) • Pos Anggaran: ${p.nama_pos}`;
    const elCair = document.getElementById('editorLpjTotalDanaCairDisplay');
    if (elCair) elCair.textContent = formatRupiah(p.total_dana_disetujui);

    // Setup tombol cetak langsung
    const btnCetakTop = document.getElementById('btnEditorCetakLpj');
    const btnCetakBottom = document.getElementById('btnEditorCetakLpjBottom');
    [btnCetakTop, btnCetakBottom].forEach(btn => {
      if (btn) {
        btn.href = `/cetak-lpj/${p.akses_token || p.id}`;
        btn.style.display = p.lpj ? 'inline-flex' : 'none';
      }
    });

    const btnBundelTop = document.getElementById('btnEditorCetakLpjBundel');
    const btnBundelBottom = document.getElementById('btnEditorCetakLpjBundelBottom');
    [btnBundelTop, btnBundelBottom].forEach(btn => {
      if (btn) {
        btn.href = `/cetak-lpj-bundel/${p.akses_token || p.id}`;
        btn.style.display = p.lpj ? 'inline-flex' : 'none';
      }
    });

    // Atur tombol aksi Editor berdasarkan peran (Guru vs Bendahara/Pejabat)
    const isBendaharaEditor = currentUser && currentUser.role !== 'GURU';
    ['btnEditorDraftLpjTop', 'btnEditorDraftLpjBottom'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = isBendaharaEditor ? 'none' : 'inline-flex';
    });
    ['btnEditorSubmitLpjTop', 'btnEditorSubmitLpjBottom'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.innerHTML = isBendaharaEditor
          ? '<i class="ti ti-device-floppy"></i> Simpan Perubahan'
          : '<i class="ti ti-send"></i> Simpan &amp; Serahkan ke Bendahara';
      }
    });
    ['btnEditorRevisiLpjTop', 'btnEditorRevisiLpjBottom'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.style.display = (isBendaharaEditor && p.status === 'MENUNGGU_VERIFIKASI_LPJ') ? 'inline-flex' : 'none';
      }
    });

    // Tampilkan Referensi Rincian Item RAB Disetujui (Tabel Ringkas)
    const refBox = document.getElementById('editorLpjApprovedItemsRefBox');
    const refList = document.getElementById('editorLpjApprovedItemsList');
    if (refBox && refList) {
      if (p.items && p.items.length > 0) {
        refBox.style.display = 'block';
        const rowsHtml = p.items.map((it, idx) => {
          const nama = it.deskripsi_item || it.nama_item || '-';
          const vol = it.volume_disetujui !== null && it.volume_disetujui !== undefined ? it.volume_disetujui : (it.volume_ajuan || 0);
          const sat = it.satuan || '-';
          const harga = it.harga_satuan_disetujui !== null && it.harga_satuan_disetujui !== undefined ? it.harga_satuan_disetujui : (it.harga_satuan_ajuan || 0);
          const sub = it.subtotal_disetujui !== null && it.subtotal_disetujui !== undefined ? it.subtotal_disetujui : (it.subtotal_ajuan || 0);
          return `
            <tr>
              <td class="excel-cell-no">${idx + 1}</td>
              <td style="padding: 6px 10px; font-weight: 600; color: #0f172a;">${escapeHtml(nama)}</td>
              <td style="padding: 6px 8px; text-align: center; white-space: nowrap;">${vol} ${escapeHtml(sat)}</td>
              <td style="padding: 6px 10px; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums;">${formatRupiah(harga)}</td>
              <td class="excel-cell-subtotal" style="padding: 6px 10px !important;">${formatRupiah(sub)}</td>
            </tr>
          `;
        }).join('');
        refList.innerHTML = `
          <table class="rab-excel-table" style="min-width: 540px; font-size: 0.8rem;">
            <thead>
              <tr>
                <th style="width: 40px; text-align: center;">No</th>
                <th>Uraian Barang / Jasa</th>
                <th style="width: 105px; text-align: center;">Vol &amp; Satuan</th>
                <th style="width: 125px; text-align: right;">Harga Satuan</th>
                <th style="width: 130px; text-align: right;">Subtotal</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        `;
      } else {
        refBox.style.display = 'none';
      }
    }

    // Reset Data Repeater
    editorReceiptRows = [];
    nextEditorReceiptId = 1;
    editorFotoRows = [];
    nextEditorFotoId = 1;
    selectedEditorMasterFile = null;
    selectedEditorDaftarHadirFile = null;
    clearEditorDaftarHadir();
    selectedEditorBuktiTransferFile = null;
    existingEditorBuktiTransferUrl = p.file_bukti_transfer_url || null;
    clearEditorBuktiTransfer();

    // Setup kartu upload bukti transfer susulan khusus Bendahara & Admin / saat komponen transfer aktif
    const cardTransferBendahara = document.getElementById('editorLpjBendaharaTransferCard');
    if (cardTransferBendahara) {
      const wrapTransfer = document.getElementById('editorLpjTransferPreviewWrap');
      const nameTransfer = document.getElementById('editorLpjTransferFileName');
      const linkTransfer = document.getElementById('editorLpjTransferViewLink');
      const clearBtnTransfer = document.getElementById('editorLpjTransferClearBtn');
      const badgeTransfer = document.getElementById('editorLpjTransferStatusBadge');
      if (existingEditorBuktiTransferUrl) {
        if (badgeTransfer) badgeTransfer.textContent = 'Sudah Ada Bukti';
        if (wrapTransfer && nameTransfer) {
          wrapTransfer.style.display = 'flex';
          nameTransfer.innerHTML = `${escapeHtml(existingEditorBuktiTransferUrl.split('/').pop())} <span class="badge" style="background:#e0e7ff; color:#3730a3; font-size:0.7rem; margin-left:6px;">Tersimpan</span>`;
        }
        if (linkTransfer) linkTransfer.style.display = 'inline-flex';
        if (clearBtnTransfer) clearBtnTransfer.style.display = 'none';
      } else {
        if (badgeTransfer) badgeTransfer.textContent = 'Belum Ada Bukti';
        if (wrapTransfer) wrapTransfer.style.display = 'none';
      }
    }

    const receiptStack = document.getElementById('editorLpjNotaStack');
    if (receiptStack) receiptStack.innerHTML = '';
    const fotoStack = document.getElementById('editorLpjFotoStack');
    if (fotoStack) fotoStack.innerHTML = '';

    // Isi Nilai Deskripsi & Resume jika sudah ada LPJ
    if (p.lpj) {
      setRichTextValue('editorLpjLatarBelakang', p.lpj.catatan_lpj || p.latar_belakang || '');
      setRichTextValue('editorLpjTujuan', p.lpj.tujuan_kegiatan || p.tujuan_kegiatan || '');
      const elTem = document.getElementById('editorLpjTempat');
      if (elTem) elTem.value = p.lpj.tempat_pelaksanaan || '';
      const elPes = document.getElementById('editorLpjPeserta');
      if (elPes) elPes.value = p.lpj.jumlah_peserta || '';

      setRichTextValue('editorLpjResumeHasil', p.lpj.resume_hasil || '');
      setRichTextValue('editorLpjKendala', p.lpj.kendala || '');
      setRichTextValue('editorLpjSolusi', p.lpj.solusi_tindak_lanjut || '');
      setRichTextValue('editorLpjCatatanTambahan', p.lpj.catatan_lpj || '');

      // Master PDF file
      if (p.lpj.file_nota_url) {
        const wrap = document.getElementById('editorLpjMasterPreviewWrap');
        const nameSpan = document.getElementById('editorLpjMasterFileName');
        if (wrap && nameSpan) {
          wrap.style.display = 'flex';
          nameSpan.textContent = p.lpj.file_nota_url.split('/').pop();
        }
      } else {
        clearEditorMasterFile();
      }

      // Berkas Daftar Hadir PDF
      if (p.lpj.file_daftar_hadir_url) {
        const wrapDh = document.getElementById('editorLpjDaftarHadirPreviewWrap');
        const nameDh = document.getElementById('editorLpjDaftarHadirFileName');
        if (wrapDh && nameDh) {
          wrapDh.style.display = 'flex';
          nameDh.textContent = p.lpj.file_daftar_hadir_url.split('/').pop();
        }
      } else {
        clearEditorDaftarHadir();
      }

      // Nota Items
      if (p.lpj && p.lpj.nota_items && p.lpj.nota_items.length > 0) {
        p.lpj.nota_items.forEach(it => addEditorReceiptRow(it));
      } else {
        // Otomatis populasi dari rincian RAB usulan
        populateReceiptsFromRab(p);
      }

      // Foto Dokumentasi
      if (p.lpj.foto_dokumentasi && p.lpj.foto_dokumentasi.length > 0) {
        p.lpj.foto_dokumentasi.forEach(ft => addEditorFotoRow(ft));
      } else {
        addEditorFotoRow();
      }
    } else {
      // Usulan Baru Belum Ada LPJ
      setRichTextValue('editorLpjLatarBelakang', p.latar_belakang || '');
      setRichTextValue('editorLpjTujuan', p.tujuan_kegiatan || '');
      const elTem = document.getElementById('editorLpjTempat');
      if (elTem) elTem.value = '';
      const elPes = document.getElementById('editorLpjPeserta');
      if (elPes) elPes.value = '';

      setRichTextValue('editorLpjResumeHasil', '');
      setRichTextValue('editorLpjKendala', '');
      setRichTextValue('editorLpjSolusi', '');
      setRichTextValue('editorLpjCatatanTambahan', '');

      clearEditorMasterFile();

      // Otomatis populasi daftar nota persis sesuai rincian item RAB usulan
      populateReceiptsFromRab(p);

      // Tambahkan default 1 baris foto dokumentasi
      addEditorFotoRow();
    }

    // Setup Template Laporan & Field Pengadaan Jasa / Pengadaan Barang
    const lpjData = p.lpj || {};
    const bidangUpper = String(p.bidang_kegiatan || '').toUpperCase();
    let defaultTemplateByBidang = 'KEGIATAN';
    if (bidangUpper === 'HUMAS') defaultTemplateByBidang = 'PENGADAAN_JASA';
    else if (bidangUpper === 'SARPRAS') defaultTemplateByBidang = 'PENGADAAN_BARANG';
    const detectedTemplate = lpjData.template_laporan || defaultTemplateByBidang;
    const elTplSelect = document.getElementById('editorLpjTemplateSelect');
    if (elTplSelect) elTplSelect.value = detectedTemplate;

    const elJasaNoKode = document.getElementById('editorJasaNoKode');
    if (elJasaNoKode) elJasaNoKode.value = lpjData.jasa_no_kode || p.nomor_kode_kwitansi || '';
    const elJasaRek = document.getElementById('editorJasaKodeRekening');
    if (elJasaRek) elJasaRek.value = lpjData.jasa_kode_rekening || p.kode_rekening_pos || p.kode_rekening || '';
    const elJasaNom = document.getElementById('editorJasaNominal');
    if (elJasaNom) {
      const nomVal = lpjData.total_belanja_riil || p.total_dana_disetujui || 0;
      elJasaNom.value = nomVal ? Number(nomVal).toLocaleString('id-ID') : '';
    }
    const elJasaPen = document.getElementById('editorJasaPenerima');
    if (elJasaPen) elJasaPen.value = lpjData.jasa_penerima_nama || p.pemohon_nama || '';
    const elJasaPemb = document.getElementById('editorJasaUntukPembayaran');
    if (elJasaPemb) {
      elJasaPemb.value = lpjData.jasa_untuk_pembayaran || `Dibayar Belanja Barang dan Jasa ${p.nama_kegiatan} Pada Dana Komite SMAN 1 Gianyar`;
    }
    setRichTextValue('editorJasaTeksPerjanjian', lpjData.jasa_teks_perjanjian || '');

    selectedEditorJasaPerjanjianFile = null;
    existingEditorJasaPerjanjianUrl = lpjData.jasa_file_perjanjian_url || null;
    const jasaPerjWrap = document.getElementById('editorJasaPerjanjianPreviewWrap');
    const jasaPerjName = document.getElementById('editorJasaPerjanjianFileName');
    if (existingEditorJasaPerjanjianUrl && jasaPerjWrap && jasaPerjName) {
      jasaPerjWrap.style.display = 'flex';
      jasaPerjName.textContent = existingEditorJasaPerjanjianUrl.split('/').pop();
    } else if (jasaPerjWrap) {
      jasaPerjWrap.style.display = 'none';
    }

    // Setup Field Pengadaan Barang (Sarana)
    let bMeta = {};
    if (lpjData.barang_meta) {
      try {
        bMeta = typeof lpjData.barang_meta === 'string' ? JSON.parse(lpjData.barang_meta) : lpjData.barang_meta;
      } catch (_) {}
    }
    const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
    setVal('editorBarangNomorSurat', bMeta.nomor_surat || '/SMA N 1 GIANYAR/DIKPORA');
    setVal('editorBarangPpnPersen', bMeta.ppn_persen !== undefined ? bMeta.ppn_persen : 0);
    setVal('editorBarangUntukPembayaran', bMeta.untuk_pembayaran || `Dibayar Belanja Barang dan Jasa ${p.nama_kegiatan}`);
    setVal('editorBarangNamaToko', bMeta.nama_toko || '');
    setVal('editorBarangNamaPenyedia', bMeta.nama_penyedia || '');
    setVal('editorBarangJabatanPenyedia', bMeta.jabatan_penyedia || 'Pemilik');
    setVal('editorBarangAlamatPenyedia', bMeta.alamat_penyedia || '');
    setVal('editorBarangPemesanNama', bMeta.pemesan_nama || p.pemohon_nama || '');
    setVal('editorBarangPemesanNip', bMeta.pemesan_nip || p.pemohon_nip || '');

    const barangBody = document.getElementById('editorBarangItemsBody');
    if (barangBody) {
      barangBody.innerHTML = '';
      if (Array.isArray(bMeta.items_barang) && bMeta.items_barang.length > 0) {
        bMeta.items_barang.forEach(it => addEditorBarangRow(it));
      } else if (Array.isArray(p.items) && p.items.length > 0) {
        p.items.forEach(it => addEditorBarangRow({
          nama_barang: it.deskripsi_item || it.nama_item || '',
          spesifikasi: it.deskripsi_item || '',
          volume: `${it.volume_disetujui ?? it.volume_ajuan ?? 1} ${it.satuan || 'Unit'}`,
          harga_satuan: it.harga_satuan_disetujui ?? it.harga_satuan_ajuan ?? 0
        }));
      } else {
        addEditorBarangRow();
      }
    }

    // Setup Pajak Belanja
    let pMeta = {};
    if (lpjData.pajak_meta) {
      try {
        pMeta = typeof lpjData.pajak_meta === 'string' ? JSON.parse(lpjData.pajak_meta) : lpjData.pajak_meta;
      } catch (_) {}
    }
    const setPajakVal = (id, num) => {
      const el = document.getElementById(id);
      if (el) el.value = Number(num) > 0 ? Number(num).toLocaleString('id-ID') : '';
    };
    setPajakVal('editorPajakPpn', pMeta.ppn_nominal || 0);
    setPajakVal('editorPajakPph21', pMeta.pph21_nominal || 0);
    setPajakVal('editorPajakPph22', pMeta.pph22_nominal || 0);
    setPajakVal('editorPajakPph23', pMeta.pph23_nominal || 0);
    setPajakVal('editorPajakDaerah', pMeta.pajak_daerah_nominal || 0);
    const elNtpn = document.getElementById('editorPajakNtpn');
    if (elNtpn) elNtpn.value = pMeta.ntpn_kode_billing || '';
    const elStatusPajak = document.getElementById('editorPajakStatus');
    if (elStatusPajak) elStatusPajak.value = pMeta.status_setor || 'BELUM_SETOR';
    selectedEditorPajakFile = null;
    existingEditorPajakFileUrl = pMeta.file_bukti_pajak_url || null;
    const pajakInput = document.getElementById('editorPajakFileInput');
    if (pajakInput) pajakInput.value = '';
    const pajakBtnPrev = document.getElementById('btnPreviewEditorPajakFile');
    const pajakFileNameEl = document.getElementById('editorPajakFileName');
    if (existingEditorPajakFileUrl) {
      if (pajakBtnPrev) pajakBtnPrev.style.display = 'inline-flex';
      if (pajakFileNameEl) pajakFileNameEl.textContent = existingEditorPajakFileUrl.split('/').pop();
    } else {
      if (pajakBtnPrev) pajakBtnPrev.style.display = 'none';
      if (pajakFileNameEl) pajakFileNameEl.textContent = '';
    }
    recalculateEditorPajakTotal();

    // Inisialisasi Komponen Modular (12 Item)
    let savedComponents = null;
    if (lpjData.komponen_laporan) {
      try {
        const parsedComp = typeof lpjData.komponen_laporan === 'string'
          ? JSON.parse(lpjData.komponen_laporan)
          : lpjData.komponen_laporan;
        if (Array.isArray(parsedComp) && parsedComp.length > 0) savedComponents = parsedComp;
      } catch (_) {}
    }
    if (!savedComponents) {
      savedComponents = getDefaultComponentsForBidang(p.bidang_kegiatan, detectedTemplate);
    }
    initLpjModalItems(savedComponents);
    renderEditorKomponenSummary();
    applyLpjComponentsLayout();

    // Jika laporan baru (belum pernah disimpan sama sekali), tampilkan modal pemilihan komponen terlebih dahulu
    if (!p.lpj) {
      openModalKomponenLaporan();
    }

    // Setup tanggal laporan pengesahan
    const elTglLaporan = document.getElementById('editorLpjTanggalLaporan');
    if (elTglLaporan) {
      if (p.lpj && p.lpj.tanggal_laporan) {
        elTglLaporan.value = p.lpj.tanggal_laporan;
      } else {
        const todayStr = new Date().toISOString().split('T')[0];
        elTglLaporan.value = todayStr;
      }
    }

    recalculateEditorMultiTotals();
  } catch (err) {
    console.error('Error navigateToLpjEditor:', err);
    showNotification('Terjadi kesalahan memuat data usulan.');
  }
}

function goBackFromLpjEditor() {
  if (typeof switchView === 'function') {
    switchView('riwayat');
  } else {
    document.querySelectorAll('.app-view').forEach(v => v.classList.remove('active'));
    const v = document.getElementById('viewRiwayat');
    if (v) v.classList.add('active');
  }
}

// --------------------------------------------------------------------------
// Multi-Nota Repeater di Halaman Editor LPJ
// --------------------------------------------------------------------------

function populateReceiptsFromRab(proposal) {
  if (!proposal) return false;
  const items = Array.isArray(proposal.items) ? proposal.items : [];

  const receiptStack = document.getElementById('editorLpjNotaStack');
  if (receiptStack) receiptStack.innerHTML = '';
  editorReceiptRows = [];
  nextEditorReceiptId = 1;

  if (items.length > 0) {
    items.forEach(it => {
      const vol = it.volume_disetujui !== null && it.volume_disetujui !== undefined ? it.volume_disetujui : it.volume_ajuan;
      const sat = it.satuan_disetujui || it.satuan || '';
      const harga = it.harga_satuan_disetujui !== null && it.harga_satuan_disetujui !== undefined ? it.harga_satuan_disetujui : it.harga_satuan_ajuan;
      const sub = it.subtotal_disetujui !== null && it.subtotal_disetujui !== undefined ? it.subtotal_disetujui : (it.subtotal_ajuan || (vol * harga));

      let defaultToko = 'Toko / Rekanan Penyedia';
      const kat = (it.kategori_belanja || '').toLowerCase();
      const nama = (it.deskripsi_item || it.nama_item || '').toLowerCase();
      if (kat.includes('konsumsi') || nama.includes('snack') || nama.includes('makan') || nama.includes('nasi') || nama.includes('minum')) {
        defaultToko = 'Warung Konsumsi & Katering';
      } else if (kat.includes('perlengkapan') || kat.includes('alat') || nama.includes('spanduk') || nama.includes('banner') || nama.includes('cetak')) {
        defaultToko = 'Toko Perlengkapan & Olahraga';
      } else if (kat.includes('jasa') || kat.includes('honor') || nama.includes('honor') || nama.includes('juri') || nama.includes('narasumber')) {
        defaultToko = 'Penerima Honor & Jasa';
      } else if (kat.includes('atk') || nama.includes('kertas') || nama.includes('buku') || nama.includes('alat tulis')) {
        defaultToko = 'Toko ATK & Fotokopi';
      }

      addEditorReceiptRow({
        nama_toko: defaultToko,
        uraian: `${it.deskripsi_item || it.nama_item} (${vol} ${sat})`,
        nominal: sub || 0,
        file_url: null
      });
    });
  } else {
    addEditorReceiptRow({
      nama_toko: 'Nota Pembelian / Rekanan',
      uraian: `Belanja riil kegiatan: ${proposal.nama_kegiatan}`,
      nominal: proposal.total_dana_disetujui || 0,
      file_url: null
    });
  }

  recalculateEditorMultiTotals();
  return true;
}

function confirmResetReceiptsFromRab() {
  if (!activeLpjProposal) return;
  const rabCount = (activeLpjProposal.items || []).length;
  const msg = rabCount > 0
    ? `Muat ulang daftar nota belanja sesuai ${rabCount} item rincian RAB usulan? Uraian dan nominal akan diset persis seperti anggaran RAB (Anda tetap bisa mengedit manual jika nota fisik berbeda).`
    : 'Muat ulang nota belanja sesuai total anggaran usulan?';

  if (typeof Swal !== 'undefined') {
    Swal.fire({
      icon: 'question',
      title: 'Sesuaikan dengan Rincian RAB?',
      text: msg,
      showCancelButton: true,
      confirmButtonText: 'Ya, Sesuaikan dengan RAB',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#2563eb'
    }).then(res => {
      if (res.isConfirmed) {
        populateReceiptsFromRab(activeLpjProposal);
        showNotification('Daftar nota belanja berhasil disesuaikan dengan rincian RAB.');
      }
    });
  } else {
    if (confirm(msg)) {
      populateReceiptsFromRab(activeLpjProposal);
      showNotification('Daftar nota belanja berhasil disesuaikan dengan rincian RAB.');
    }
  }
}

let activePreviewObjectUrl = null;
function openFilePreviewModal(url, title = 'Pratinjau Nota') {
  const modal = document.getElementById('modalPreviewNota');
  const titleEl = document.getElementById('previewNotaTitle');
  const contentEl = document.getElementById('previewNotaContent');
  const newTabBtn = document.getElementById('btnPreviewNotaNewTab');
  if (!modal || !contentEl) return;

  if (titleEl) titleEl.textContent = title || 'Pratinjau Nota';
  if (newTabBtn) newTabBtn.href = url;

  const isPdf = /\.pdf(\?|$)/i.test(url) || /\.pdf$/i.test(title || '');
  if (isPdf) {
    contentEl.innerHTML = `<iframe src="${escapeHtml(url)}" style="width: 100%; height: 68vh; border: none; border-radius: 6px; background: #fff;"></iframe>`;
  } else {
    contentEl.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(title)}" style="max-width: 100%; max-height: 68vh; object-fit: contain; border-radius: 6px; box-shadow: 0 4px 16px rgba(0,0,0,0.12);">`;
  }

  modal.classList.add('active');
}
window.openFilePreviewModal = openFilePreviewModal;

function closeFilePreviewModal() {
  const modal = document.getElementById('modalPreviewNota');
  const contentEl = document.getElementById('previewNotaContent');
  if (modal) modal.classList.remove('active');
  if (contentEl) contentEl.innerHTML = '';
  if (activePreviewObjectUrl) {
    URL.revokeObjectURL(activePreviewObjectUrl);
    activePreviewObjectUrl = null;
  }
}
window.closeFilePreviewModal = closeFilePreviewModal;

function previewEditorReceiptFile(rowId) {
  const row = editorReceiptRows.find(r => r.id === rowId);
  if (!row) return;
  if (row.file) {
    if (activePreviewObjectUrl) URL.revokeObjectURL(activePreviewObjectUrl);
    activePreviewObjectUrl = URL.createObjectURL(row.file);
    openFilePreviewModal(activePreviewObjectUrl, row.file.name);
  } else if (row.existing_file_url) {
    const filename = row.existing_file_url.split('/').pop();
    openFilePreviewModal(row.existing_file_url, filename);
  }
}
window.previewEditorReceiptFile = previewEditorReceiptFile;

function buildEditorReceiptFileCellHtml(rowId, rowItem) {
  if (rowItem.existing_file_url) {
    const filename = rowItem.existing_file_url.split('/').pop();
    return `
      <div class="lpj-excel-file-chip" id="editorReceiptPreviewChip_${rowId}">
        <span class="file-name" title="${escapeHtml(filename)}">📎 ${escapeHtml(filename)}</span>
        <div class="lpj-excel-file-actions">
          <button type="button" class="btn-excel-file-btn view" onclick="event.stopPropagation(); previewEditorReceiptFile(${rowId})">Lihat</button>
          <button type="button" class="btn-excel-file-btn del" onclick="clearEditorReceiptFile(event, ${rowId})" title="Hapus / ganti berkas nota">Ganti</button>
        </div>
      </div>
    `;
  }
  return `
    <button type="button" class="lpj-excel-file-picker" id="editorReceiptFilePicker_${rowId}" onclick="document.getElementById('editorReceiptFileInput_${rowId}').click()">
      <i class="ti ti-camera" style="color: var(--primary); font-size: 0.95rem;"></i>
      <span>Unggah Nota</span>
    </button>
    <div class="lpj-excel-file-chip" id="editorReceiptPreviewChip_${rowId}" style="display: none;"></div>
  `;
}

function addEditorReceiptRow(data = null) {
  const rowId = nextEditorReceiptId++;
  const rowItem = {
    id: rowId,
    nama_toko: data ? (data.nama_toko || '') : '',
    uraian: data ? (data.uraian || '') : '',
    nominal: data ? (Number(data.nominal) || 0) : 0,
    file: null,
    existing_file_url: data ? (data.file_url || null) : null
  };
  editorReceiptRows.push(rowItem);

  const container = document.getElementById('editorLpjNotaStack');
  if (!container) return;

  const row = document.createElement('tr');
  row.className = 'lpj-excel-row';
  row.id = `editorReceiptCard_${rowId}`;

  const rowNum = editorReceiptRows.length;
  const initialNominal = rowItem.nominal ? Number(rowItem.nominal).toLocaleString('id-ID') : '';
  const fileStatusHtml = buildEditorReceiptFileCellHtml(rowId, rowItem);

  row.innerHTML = `
    <td class="excel-cell-no">
      <span id="editorReceiptBadgeNum_${rowId}">${rowNum}</span>
    </td>
    <td>
      <input type="text" class="excel-input" id="editorReceiptToko_${rowId}" placeholder="Cth: Toko ATK / Katering" value="${escapeHtml(rowItem.nama_toko)}" oninput="updateEditorReceiptMeta(${rowId})">
    </td>
    <td>
      <input type="text" class="excel-input" id="editorReceiptUraian_${rowId}" placeholder="Cth: 5 Rim Kertas A4 + Spidol" value="${escapeHtml(rowItem.uraian)}" oninput="updateEditorReceiptMeta(${rowId})">
    </td>
    <td>
      <input type="text" inputmode="numeric" class="excel-input excel-input-right rupiah-input" id="editorReceiptNominal_${rowId}" placeholder="0" value="${initialNominal}" oninput="formatCurrencyInput(this); updateEditorReceiptNominal(${rowId})">
    </td>
    <td>
      <input type="file" id="editorReceiptFileInput_${rowId}" accept=".pdf,.jpg,.jpeg,.png,.webp,image/*,application/pdf" style="display: none;" onchange="handleEditorReceiptFileSelect(event, ${rowId})">
      <div id="editorReceiptFileArea_${rowId}">
        ${fileStatusHtml}
      </div>
    </td>
    <td class="excel-cell-action">
      <button type="button" class="btn-excel-remove" onclick="removeEditorReceiptRow(${rowId})" title="Hapus baris item belanja ini" ${editorReceiptRows.length <= 1 ? 'style="display:none;"' : ''} id="btnRemoveEditorReceipt_${rowId}">
        <i class="ti ti-trash"></i>
      </button>
    </td>
  `;

  container.appendChild(row);
  updateEditorReceiptRemoveButtons();
  recalculateEditorMultiTotals();
}

function removeEditorReceiptRow(rowId) {
  if (editorReceiptRows.length <= 1) return;
  if (!confirm('Apakah Anda yakin ingin menghapus baris item belanja ini dari daftar realisasi LPJ?')) {
    return;
  }
  editorReceiptRows = editorReceiptRows.filter(r => r.id !== rowId);
  const card = document.getElementById(`editorReceiptCard_${rowId}`);
  if (card) card.remove();

  editorReceiptRows.forEach((r, idx) => {
    const badge = document.getElementById(`editorReceiptBadgeNum_${r.id}`);
    if (badge) badge.textContent = idx + 1;
  });

  updateEditorReceiptRemoveButtons();
  recalculateEditorMultiTotals();
}

function clearEditorReceiptFileOnly(rowId) {
  const row = editorReceiptRows.find(r => r.id === rowId);
  if (!row) return;

  const hadFile = !!(row.file || row.existing_file_url);

  // Hapus hanya berkas nota fisik yang di-upload, jangan hapus item belanjanya
  row.file = null;
  row.existing_file_url = null;

  const input = document.getElementById(`editorReceiptFileInput_${rowId}`);
  if (input) input.value = '';

  const area = document.getElementById(`editorReceiptFileArea_${rowId}`);
  if (area) {
    area.innerHTML = buildEditorReceiptFileCellHtml(rowId, row);
  }

  if (hadFile) {
    showNotification('Berkas nota fisik berhasil dihapus. Item rincian belanja tetap tersimpan.', 'info');
  } else {
    showNotification('Belum ada berkas nota yang diunggah pada item ini. Item belanja tetap aman.', 'info');
  }
}

function clearEditorReceiptFile(event, rowId) {
  if (event) event.stopPropagation();
  clearEditorReceiptFileOnly(rowId);
}

function updateEditorReceiptRemoveButtons() {
  const show = editorReceiptRows.length > 1;
  editorReceiptRows.forEach(r => {
    const btn = document.getElementById(`btnRemoveEditorReceipt_${r.id}`);
    if (btn) btn.style.display = show ? 'inline-flex' : 'none';
  });
}

function updateEditorReceiptMeta(rowId) {
  const row = editorReceiptRows.find(r => r.id === rowId);
  if (!row) return;
  const tokoInput = document.getElementById(`editorReceiptToko_${rowId}`);
  const uraianInput = document.getElementById(`editorReceiptUraian_${rowId}`);
  if (tokoInput) {
    row.nama_toko = tokoInput.value.trim();
    const sub = document.getElementById(`editorReceiptSubtitle_${rowId}`);
    if (sub) sub.textContent = row.nama_toko || 'Nota Pembelian / Jasa';
  }
  if (uraianInput) row.uraian = uraianInput.value.trim();
}

function updateEditorReceiptNominal(rowId) {
  const row = editorReceiptRows.find(r => r.id === rowId);
  if (!row) return;
  const nominalInput = document.getElementById(`editorReceiptNominal_${rowId}`);
  row.nominal = nominalInput ? parseRupiahInput(nominalInput.value) : 0;
  recalculateEditorMultiTotals();
}

function handleEditorReceiptFileSelect(event, rowId) {
  const file = event.target.files[0];
  if (!file) return;

  if (!validateUploadedFile(file, true)) {
    event.target.value = '';
    return;
  }

  const row = editorReceiptRows.find(r => r.id === rowId);
  if (!row) return;
  row.file = file;

  const area = document.getElementById(`editorReceiptFileArea_${rowId}`);
  if (area) {
    area.innerHTML = `
      <div class="lpj-excel-file-chip" id="editorReceiptPreviewChip_${rowId}">
        <span class="file-name" title="${escapeHtml(file.name)}">📎 ${escapeHtml(file.name)} (${Math.round(file.size / 1024)} KB)</span>
        <div class="lpj-excel-file-actions">
          <button type="button" class="btn-excel-file-btn view" onclick="event.stopPropagation(); previewEditorReceiptFile(${rowId})">Lihat</button>
          <button type="button" class="btn-excel-file-btn del" onclick="clearEditorReceiptFile(event, ${rowId})" title="Hapus berkas nota">Hapus</button>
        </div>
      </div>
    `;
  }
}

function recalculateEditorMultiTotals() {
  const totalBelanja = editorReceiptRows.reduce((sum, r) => sum + (Number(r.nominal) || 0), 0);
  const display = document.getElementById('editorLpjTotalBelanjaDisplay');
  const hiddenInput = document.getElementById('editorLpjTotalBelanja');
  if (display) display.textContent = formatRupiah(totalBelanja);
  if (hiddenInput) hiddenInput.value = totalBelanja;
  recalculateEditorCashback();
}

function recalculateEditorCashback() {
  if (!activeLpjProposal) return;

  const danaCair = activeLpjProposal.total_dana_disetujui || 0;
  const inputEl = document.getElementById('editorLpjTotalBelanja');
  const belanjaRiil = inputEl ? Number(inputEl.value) || 0 : 0;
  const selisih = danaCair - belanjaRiil;

  const box = document.getElementById('editorLpjCashbackBox');
  const title = document.getElementById('editorLpjCashbackTitle');
  const val = document.getElementById('editorLpjCashbackVal');
  const desc = document.getElementById('editorLpjCashbackDesc');

  if (!box || !title || !val || !desc) return;

  box.className = 'lpj-calc-box';

  if (selisih > 0) {
    box.classList.add('refund');
    title.textContent = '💵 Sisa Kas yang Wajib Disetor Kembali ke Bendahara Sekolah';
    val.textContent = formatRupiah(selisih);
    desc.textContent = `Terdapat kelebihan kas sebesar ${formatRupiah(selisih)}. Dana sisa ini wajib disetor tunai/transfer ke Bendahara dan akan otomatis mengembalikan saldo kuota pos anggaran sekolah.`;
  } else if (selisih === 0) {
    box.classList.add('exact');
    title.textContent = '✓ Realisasi Belanja Tepat 100%';
    val.textContent = 'Rp 0';
    desc.textContent = 'Total pengeluaran riil sesuai persis dengan nominal pencairan dana. Tidak ada sisa kas pengembalian.';
  } else {
    box.classList.add('over');
    title.textContent = '⚠️ Realisasi Melebihi Kas Dicairkan (Talangan Mandiri)';
    val.textContent = formatRupiah(Math.abs(selisih));
    desc.textContent = `Belanja riil melebihi dana kas yang dicairkan sebesar ${formatRupiah(Math.abs(selisih))}. Kelebihan belanja ini ditanggung secara mandiri sesuai kesepakatan sekolah.`;
  }
}

// Master File (Bundel PDF)
function handleEditorMasterFileSelect(event) {
  const file = event.target.files[0];
  if (!file) return;

  if (!validateUploadedFile(file, true)) {
    event.target.value = '';
    return;
  }
  selectedEditorMasterFile = file;

  const wrap = document.getElementById('editorLpjMasterPreviewWrap');
  const nameSpan = document.getElementById('editorLpjMasterFileName');

  if (wrap && nameSpan) {
    wrap.style.display = 'flex';
    nameSpan.textContent = `${file.name} (${Math.round(file.size / 1024)} KB)`;
  }
}

function clearEditorMasterFile(event) {
  if (event) event.stopPropagation();
  selectedEditorMasterFile = null;

  const input = document.getElementById('editorLpjMasterFileInput');
  if (input) input.value = '';

  const wrap = document.getElementById('editorLpjMasterPreviewWrap');
  if (wrap) {
    wrap.style.display = 'none';
  }
}

// Berkas Daftar Hadir (PDF)
function handleEditorDaftarHadirSelect(event) {
  const file = event.target.files[0];
  if (!file) return;

  if (!validateUploadedFile(file, true)) {
    event.target.value = '';
    return;
  }
  selectedEditorDaftarHadirFile = file;

  const wrap = document.getElementById('editorLpjDaftarHadirPreviewWrap');
  const nameSpan = document.getElementById('editorLpjDaftarHadirFileName');

  if (wrap && nameSpan) {
    wrap.style.display = 'flex';
    nameSpan.textContent = `${file.name} (${Math.round(file.size / 1024)} KB)`;
  }
}

function clearEditorDaftarHadir(event) {
  if (event) event.stopPropagation();
  selectedEditorDaftarHadirFile = null;

  const input = document.getElementById('editorLpjDaftarHadirInput');
  if (input) input.value = '';

  const wrap = document.getElementById('editorLpjDaftarHadirPreviewWrap');
  if (wrap) {
    wrap.style.display = 'none';
  }
}

let existingEditorBuktiTransferUrl = null;

// Berkas Bukti Transfer (Khusus Bendahara)
function handleEditorBuktiTransferSelect(event) {
  const file = event.target.files[0];
  if (!file) return;

  if (!validateUploadedFile(file, true)) {
    event.target.value = '';
    return;
  }
  selectedEditorBuktiTransferFile = file;

  const wrap = document.getElementById('editorLpjTransferPreviewWrap');
  const nameSpan = document.getElementById('editorLpjTransferFileName');
  const linkEl = document.getElementById('editorLpjTransferViewLink');
  const clearBtn = document.getElementById('editorLpjTransferClearBtn');
  const badgeEl = document.getElementById('editorLpjTransferStatusBadge');

  if (wrap && nameSpan) {
    wrap.style.display = 'flex';
    nameSpan.innerHTML = `${escapeHtml(file.name)} (${Math.round(file.size / 1024)} KB) <span class="badge" style="background:#dcfce7; color:#166534; font-size:0.7rem; margin-left:6px;">Baru Dipilih</span>`;
  }
  if (linkEl) {
    linkEl.style.display = 'inline-flex';
  }
  if (clearBtn) {
    clearBtn.style.display = 'inline-flex';
  }
  if (badgeEl) {
    badgeEl.textContent = 'Siap Disimpan';
  }
}

function previewEditorBuktiTransfer() {
  if (selectedEditorBuktiTransferFile) {
    if (activePreviewObjectUrl) URL.revokeObjectURL(activePreviewObjectUrl);
    activePreviewObjectUrl = URL.createObjectURL(selectedEditorBuktiTransferFile);
    openFilePreviewModal(activePreviewObjectUrl, `Bukti Transfer: ${selectedEditorBuktiTransferFile.name}`);
  } else if (existingEditorBuktiTransferUrl) {
    openFilePreviewModal(existingEditorBuktiTransferUrl, `Bukti Transfer: ${existingEditorBuktiTransferUrl.split('/').pop()}`);
  }
}
window.previewEditorBuktiTransfer = previewEditorBuktiTransfer;

function clearEditorBuktiTransfer(event) {
  if (event) event.stopPropagation();
  selectedEditorBuktiTransferFile = null;

  const input = document.getElementById('editorLpjBuktiTransferInput');
  if (input) input.value = '';

  const wrap = document.getElementById('editorLpjTransferPreviewWrap');
  const nameSpan = document.getElementById('editorLpjTransferFileName');
  const clearBtn = document.getElementById('editorLpjTransferClearBtn');
  const badgeEl = document.getElementById('editorLpjTransferStatusBadge');

  if (existingEditorBuktiTransferUrl) {
    if (wrap && nameSpan) {
      wrap.style.display = 'flex';
      nameSpan.innerHTML = `${escapeHtml(existingEditorBuktiTransferUrl.split('/').pop())} <span class="badge" style="background:#e0e7ff; color:#3730a3; font-size:0.7rem; margin-left:6px;">Tersimpan</span>`;
    }
    if (clearBtn) clearBtn.style.display = 'none';
    if (badgeEl) badgeEl.textContent = 'Sudah Ada Bukti';
  } else {
    if (wrap) wrap.style.display = 'none';
    if (badgeEl) badgeEl.textContent = 'Belum Ada Bukti';
  }
}

// --------------------------------------------------------------------------
// Dokumentasi Foto Kegiatan di Halaman Editor LPJ
// --------------------------------------------------------------------------

function addEditorFotoRow(data = null) {
  const fotoId = nextEditorFotoId++;
  const fotoItem = {
    id: fotoId,
    keterangan: data ? (data.keterangan || '') : '',
    file: null,
    existing_file_url: data ? (data.file_url || null) : null
  };
  editorFotoRows.push(fotoItem);

  const container = document.getElementById('editorLpjFotoStack');
  if (!container) return;

  const card = document.createElement('div');
  card.className = 'lpj-foto-card';
  card.id = `editorFotoCard_${fotoId}`;

  const initialPreview = fotoItem.existing_file_url
    ? `<img src="${fotoItem.existing_file_url}" alt="Dokumentasi" style="width:100%; height:100%; object-fit:cover; border-radius:6px;">`
    : `<div style="text-align:center; color:var(--text-muted); padding:10px;"><i class="ti ti-camera" style="font-size:1.8rem; display:block; margin-bottom:4px; color:var(--primary);"></i><span style="font-size:0.75rem;">Pilih / Ambil Foto</span></div>`;

  card.innerHTML = `
    <div style="position: relative;">
      <div class="lpj-foto-preview-box" id="editorFotoPreviewBox_${fotoId}" onclick="document.getElementById('editorFotoInput_${fotoId}').click()">
        ${initialPreview}
      </div>
      <input type="file" id="editorFotoInput_${fotoId}" accept=".jpg,.jpeg,.png,.webp,image/*" style="display:none;" onchange="handleEditorFotoSelect(event, ${fotoId})">
      <button type="button" class="btn btn-danger btn-xs" style="position:absolute; top:6px; right:6px; border-radius:50%; width:24px; height:24px; padding:0; display:flex; align-items:center; justify-content:center;" onclick="removeEditorFotoRow(${fotoId})" title="Hapus foto">
        ✕
      </button>
    </div>
    <div style="padding: 10px;">
      <label class="form-label" style="font-size: 0.72rem; font-weight: 700; margin-bottom: 4px;">Keterangan / Caption Foto</label>
      <input type="text" class="form-input form-input-sm" id="editorFotoCaption_${fotoId}" placeholder="Cth: Pembukaan kegiatan oleh Kepala Sekolah" value="${escapeHtml(fotoItem.keterangan)}" oninput="updateEditorFotoCaption(${fotoId})">
    </div>
  `;

  container.appendChild(card);
}

function removeEditorFotoRow(fotoId) {
  editorFotoRows = editorFotoRows.filter(f => f.id !== fotoId);
  const card = document.getElementById(`editorFotoCard_${fotoId}`);
  if (card) card.remove();
}

function updateEditorFotoCaption(fotoId) {
  const item = editorFotoRows.find(f => f.id === fotoId);
  if (!item) return;
  const input = document.getElementById(`editorFotoCaption_${fotoId}`);
  if (input) item.keterangan = input.value.trim();
}

function handleEditorFotoSelect(event, fotoId) {
  const file = event.target.files[0];
  if (!file) return;

  if (!validateUploadedFile(file, false)) {
    event.target.value = '';
    return;
  }

  const item = editorFotoRows.find(f => f.id === fotoId);
  if (!item) return;
  item.file = file;

  const box = document.getElementById(`editorFotoPreviewBox_${fotoId}`);
  if (box) {
    const reader = new FileReader();
    reader.onload = (e) => {
      box.innerHTML = `<img src="${e.target.result}" alt="Preview" style="width:100%; height:100%; object-fit:cover; border-radius:6px;">`;
    };
    reader.readAsDataURL(file);
  }
}

// --------------------------------------------------------------------------
// Submit LPJ dari Halaman Editor
// --------------------------------------------------------------------------

function saveLpjAsDraft(event) {
  if (event) event.preventDefault();
  executeSaveLpj({ isDraft: true });
}

async function submitLpjFromEditor(event) {
  if (event) event.preventDefault();
  executeSaveLpj({ isDraft: false });
}

async function executeSaveLpj({ isDraft = false } = {}) {
  if (!activeLpjProposal) return;

  const id = activeLpjProposal.id;

  // Sinkronisasi data nota terkini
  editorReceiptRows.forEach(r => {
    const tokoInput = document.getElementById(`editorReceiptToko_${r.id}`);
    const uraianInput = document.getElementById(`editorReceiptUraian_${r.id}`);
    const nominalInput = document.getElementById(`editorReceiptNominal_${r.id}`);
    if (tokoInput) r.nama_toko = tokoInput.value.trim();
    if (uraianInput) r.uraian = uraianInput.value.trim();
    if (nominalInput) r.nominal = parseRupiahInput(nominalInput.value);
  });

  const selectedComponents = getSelectedOrderedLpjComponents();
  const activeCompSet = new Set(selectedComponents);
  const templateLaporan = document.getElementById('editorLpjTemplateSelect')?.value || 'KEGIATAN';
  const isJasaActive = activeCompSet.has('kwitansi') || activeCompSet.has('perjanjian');
  const isBarangActive = activeCompSet.has('nota_pesanan') || activeCompSet.has('bast') || activeCompSet.has('daftar_barang');
  const isNotaActive = activeCompSet.has('rincian_belanja') || activeCompSet.has('nota_toko');

  const jasaNominalVal = parseRupiahInput(document.getElementById('editorJasaNominal')?.value || '0');
  const barangTotalVal = isBarangActive ? recalculateEditorBarangTotals() : 0;
  const totalBelanjaNota = editorReceiptRows.reduce((sum, r) => sum + (Number(r.nominal) || 0), 0);

  let totalBelanja = 0;
  if (isNotaActive && totalBelanjaNota > 0) {
    totalBelanja = totalBelanjaNota;
  } else if (isBarangActive && barangTotalVal > 0) {
    totalBelanja = barangTotalVal;
  } else if (isJasaActive && jasaNominalVal > 0) {
    totalBelanja = jasaNominalVal;
  } else {
    totalBelanja = totalBelanjaNota || barangTotalVal || jasaNominalVal || 0;
  }

  if (!isDraft && totalBelanja <= 0) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'warning',
        title: 'Nominal Belanja Kosong',
        text: 'Harap masukkan nominal belanja pada Kwitansi, Rincian Nota, atau Daftar Barang sebelum menyerahkan ke bendahara.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Harap masukkan nominal belanja sebelum menyerahkan ke bendahara.');
    }
    return;
  }

  // Sinkronisasi foto caption
  editorFotoRows.forEach(f => {
    const capInput = document.getElementById(`editorFotoCaption_${f.id}`);
    if (capInput) f.keterangan = capInput.value.trim();
  });

  const formData = new FormData();
  formData.append('is_draft', isDraft ? 'true' : 'false');
  formData.append('total_belanja_riil', totalBelanja);
  formData.append('template_laporan', templateLaporan);
  formData.append('komponen_laporan', JSON.stringify(selectedComponents));
  formData.append('pajak_meta', JSON.stringify(collectEditorPajakMeta()));
  if (selectedEditorPajakFile) {
    formData.append('file_bukti_pajak', selectedEditorPajakFile);
  }

  if (isBarangActive) {
    formData.append('barang_meta', JSON.stringify(collectEditorBarangMeta()));
  }

  if (isJasaActive) {
    formData.append('jasa_no_kode', (document.getElementById('editorJasaNoKode')?.value || '').trim());
    formData.append('jasa_kode_rekening', (document.getElementById('editorJasaKodeRekening')?.value || '').trim());
    formData.append('jasa_untuk_pembayaran', (document.getElementById('editorJasaUntukPembayaran')?.value || '').trim());
    formData.append('jasa_penerima_nama', (document.getElementById('editorJasaPenerima')?.value || '').trim());
    formData.append('jasa_teks_perjanjian', getRichTextValue('editorJasaTeksPerjanjian'));
    if (selectedEditorJasaPerjanjianFile) {
      formData.append('file_perjanjian', selectedEditorJasaPerjanjianFile);
    } else if (existingEditorJasaPerjanjianUrl) {
      formData.append('existing_perjanjian_url', existingEditorJasaPerjanjianUrl);
    }
  }

  const tglInput = document.getElementById('editorLpjTanggalLaporan');
  const tanggalLaporan = tglInput ? tglInput.value : '';
  if (tanggalLaporan) {
    formData.append('tanggal_laporan', tanggalLaporan);
  }

  // File Bukti Transfer (Khusus jika diupload oleh Bendahara)
  if (selectedEditorBuktiTransferFile) {
    formData.append('file_bukti_transfer', selectedEditorBuktiTransferFile);
  }

  // Field Laporan Deskripsi & Pelaksanaan
  syncAllRichTextEditors();
  const latarBelakang = getRichTextValue('editorLpjLatarBelakang');
  const tujuan = getRichTextValue('editorLpjTujuan');
  const tempat = (document.getElementById('editorLpjTempat')?.value || '').trim();
  const peserta = (document.getElementById('editorLpjPeserta')?.value || '').trim();

  const resumeHasil = getRichTextValue('editorLpjResumeHasil');
  const kendala = getRichTextValue('editorLpjKendala');
  const solusi = getRichTextValue('editorLpjSolusi');
  const catatanTambahan = getRichTextValue('editorLpjCatatanTambahan');

  formData.append('catatan_lpj', latarBelakang || catatanTambahan);
  formData.append('tujuan_kegiatan', tujuan);
  formData.append('tempat_pelaksanaan', tempat);
  formData.append('jumlah_peserta', peserta);

  formData.append('resume_hasil', resumeHasil);
  formData.append('kendala', kendala);
  formData.append('solusi_tindak_lanjut', solusi);

  // Multi-nota items
  const itemsPayload = editorReceiptRows.map((r, idx) => {
    const fileKey = `nota_file_${idx}`;
    if (r.file) {
      formData.append(fileKey, r.file);
    }
    return {
      nama_toko: r.nama_toko || 'Toko / Rekanan',
      uraian: r.uraian || '',
      nominal: r.nominal || 0,
      file_key: fileKey,
      existing_file_url: r.existing_file_url || null
    };
  });
  formData.append('nota_items', JSON.stringify(itemsPayload));

  // Master bundel file (opsional)
  if (selectedEditorMasterFile) {
    formData.append('file_nota', selectedEditorMasterFile);
  }

  // Berkas Daftar Hadir PDF (opsional)
  if (selectedEditorDaftarHadirFile) {
    formData.append('file_daftar_hadir', selectedEditorDaftarHadirFile);
  }

  // Foto dokumentasi
  const fotoPayload = [];
  editorFotoRows.forEach((f, idx) => {
    if (f.file || f.existing_file_url) {
      const fotoKey = `foto_kegiatan_${idx}`;
      if (f.file) {
        formData.append(fotoKey, f.file);
      }
      fotoPayload.push({
        keterangan: f.keterangan || 'Dokumentasi Kegiatan',
        file_key: fotoKey,
        existing_file_url: f.existing_file_url || null
      });
    }
  });
  formData.append('foto_dokumentasi', JSON.stringify(fotoPayload));

  const allActionBtns = [
    document.getElementById('btnEditorSubmitLpjBottom'),
    document.getElementById('btnEditorSubmitLpjTop'),
    document.getElementById('btnEditorDraftLpjBottom'),
    document.getElementById('btnEditorDraftLpjTop')
  ].filter(Boolean);

  allActionBtns.forEach(b => {
    b.disabled = true;
  });

  const activeSubmitBtns = isDraft ? [
    document.getElementById('btnEditorDraftLpjBottom'),
    document.getElementById('btnEditorDraftLpjTop')
  ].filter(Boolean) : [
    document.getElementById('btnEditorSubmitLpjBottom'),
    document.getElementById('btnEditorSubmitLpjTop')
  ].filter(Boolean);

  activeSubmitBtns.forEach(b => {
    b.innerHTML = isDraft ? '<i class="ti ti-loader rotate"></i> Menyimpan Draft...' : '<i class="ti ti-loader rotate"></i> Menyimpan & Mengirim...';
  });

  try {
    const res = await fetch(`/api/pengajuan/${id}/lpj`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (data.success) {
      if (typeof Swal !== 'undefined') {
        const titleText = isDraft ? 'Draft LPJ Berhasil Disimpan!' : 'Laporan LPJ Berhasil Diserahkan!';
        const infoSub = isDraft
          ? 'Laporan tersimpan sebagai draf. Anda dapat melanjutkan pengeditan kapan saja sebelum diserahkan ke Bendahara.'
          : (data.message || 'Laporan telah diteruskan ke Bendahara untuk verifikasi.');
        Swal.fire({
          icon: 'success',
          title: titleText,
          html: `
            <p>${infoSub}</p>
            <div style="margin-top: 15px; display: flex; gap: 8px; justify-content: center; flex-wrap: wrap;">
              <a href="/cetak-lpj-bundel/${id}" target="_blank" class="btn btn-primary" style="font-size: 0.82rem; padding: 6px 14px; text-decoration: none;">
                📑 Cetak Laporan Lengkap (LPJ)
              </a>
            </div>
          `,
          confirmButtonColor: '#059669',
          confirmButtonText: 'Kembali ke Riwayat Proposal'
        }).then(() => {
          goBackFromLpjEditor();
        });
      } else {
        alert(isDraft ? 'Draft LPJ berhasil disimpan.' : data.message);
        goBackFromLpjEditor();
      }

      loadSummaryStats();
      loadPosAnggaran();
      loadProposalsList();
      if (typeof renderLpjView === 'function') {
        const viewLap = document.getElementById('viewLaporan');
        if (viewLap && viewLap.classList.contains('active')) {
          renderLpjView();
        }
      }
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: isDraft ? 'Gagal Menyimpan Draft' : 'Gagal Menyimpan LPJ',
          text: data.message,
          confirmButtonColor: '#059669'
        });
      } else {
        alert(`Gagal: ${data.message}`);
      }
    }
  } catch (err) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Kesalahan Jaringan',
        text: `Terjadi kesalahan saat menyimpan LPJ: ${err.message}`,
        confirmButtonColor: '#059669'
      });
    } else {
      alert(`Error: ${err.message}`);
    }
  } finally {
    allActionBtns.forEach(b => {
      b.disabled = false;
    });
    const draftBtns = [
      document.getElementById('btnEditorDraftLpjBottom'),
      document.getElementById('btnEditorDraftLpjTop')
    ].filter(Boolean);
    draftBtns.forEach(b => {
      b.innerHTML = '<i class="ti ti-file-pencil"></i> Simpan Draft';
    });
    const isBendaharaEditor = currentUser && currentUser.role !== 'GURU';
    const sendBtns = [
      document.getElementById('btnEditorSubmitLpjBottom'),
      document.getElementById('btnEditorSubmitLpjTop')
    ].filter(Boolean);
    sendBtns.forEach(b => {
      b.innerHTML = isBendaharaEditor
        ? '<i class="ti ti-device-floppy"></i> Simpan Perubahan'
        : '<i class="ti ti-check"></i> Simpan & Serahkan ke Bendahara';
    });
  }
}

async function promptRevisiLpjFromEditor() {
  const proposalId = document.getElementById('editorLpjProposalId')?.value;
  if (!proposalId) return;

  if (typeof Swal === 'undefined') {
    const note = prompt('Masukkan deskripsi bagian yang harus direvisi oleh Guru:');
    if (!note || !note.trim()) return;
    await submitRevisiLpjFromEditor(proposalId, note.trim());
    return;
  }

  const { value: catatan, isConfirmed } = await Swal.fire({
    title: '<span style="font-size:1.12rem; font-weight:800; color:#0f172a;">Serahkan ke Guru untuk Revisi</span>',
    html: `
      <div style="text-align:left;">
        <p style="font-size:0.84rem; color:#475569; margin-bottom:10px; line-height:1.45;">
          Tuliskan deskripsi bagian laporan atau bukti nota yang perlu diperbaiki oleh Guru pengusul.
        </p>
        <textarea id="swalRevisiLpjCatatan" class="form-textarea" rows="4" placeholder="Cth: Mohon lengkapi foto nota toko dan perbaiki nominal pada rincian belanja..." style="width:100%; font-size:0.86rem; padding:10px; border:1.5px solid #cbd5e1; border-radius:8px;"></textarea>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: '<i class="ti ti-arrow-back-up"></i> Kirim Permintaan Revisi',
    cancelButtonText: 'Batal',
    confirmButtonColor: '#d97706',
    cancelButtonColor: '#64748b',
    focusConfirm: false,
    preConfirm: () => {
      const val = (document.getElementById('swalRevisiLpjCatatan')?.value || '').trim();
      if (!val) {
        Swal.showValidationMessage('Harap isi deskripsi hal yang harus direvisi.');
        return false;
      }
      return val;
    }
  });

  if (isConfirmed && catatan) {
    await submitRevisiLpjFromEditor(proposalId, catatan);
  }
}
window.promptRevisiLpjFromEditor = promptRevisiLpjFromEditor;

async function submitRevisiLpjFromEditor(proposalId, catatan) {
  try {
    const res = await fetch(`/api/pengajuan/${proposalId}/lpj/verifikasi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tindakan: 'REVISI', catatan_verifikasi: catatan })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.message || 'Gagal mengembalikan laporan untuk revisi.');
    }
    if (typeof showNotification === 'function') {
      showNotification(data.message || 'Laporan berhasil dikembalikan ke Guru untuk direvisi.');
    }
    await loadProposals();
    await loadSummary();
    goBackFromLpjEditor();
  } catch (err) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({ icon: 'error', title: 'Gagal Mengirim Revisi', text: err.message, confirmButtonColor: '#059669' });
    } else {
      alert(err.message);
    }
  }
}

// --------------------------------------------------------------------------
// Verifikasi & Pengesahan LPJ oleh Bendahara
// --------------------------------------------------------------------------

async function openVerifikasiLpjModal(proposalId) {
  const modal = document.getElementById('modalVerifikasiLpj');
  modal.classList.add('active');

  try {
    const res = await fetch(`/api/pengajuan/${proposalId}`);
    const data = await res.json();
    if (data.success && data.data) {
      activeVerifLpjProposal = data.data;
      const p = activeVerifLpjProposal;
      const lpj = p.lpj;

      document.getElementById('verifLpjNomorSurat').textContent = p.nomor_surat_ajuan;
      document.getElementById('verifLpjNamaKegiatan').textContent = p.nama_kegiatan;
      document.getElementById('verifLpjSubHeader').textContent = `Pemohon: ${p.pemohon_nama} (${p.pemohon_unit}) • Pos: ${p.nama_pos}`;

      document.getElementById('verifLpjDanaCair').textContent = formatRupiah(lpj ? lpj.total_dana_cair : p.total_dana_disetujui);
      document.getElementById('verifLpjBelanjaRiil').textContent = formatRupiah(lpj ? lpj.total_belanja_riil : 0);
      document.getElementById('verifLpjSisaUang').textContent = formatRupiah(lpj ? lpj.sisa_pengembalian_dana : 0);
      document.getElementById('verifLpjCatatanGuru').textContent = (lpj && lpj.catatan_lpj) ? lpj.catatan_lpj : '-';
      document.getElementById('verifLpjCatatanBendahara').value = '';

      // Tampilkan tabel rincian multi-nota
      const tableContainer = document.getElementById('verifLpjNotaItemsTableContainer');
      const notaItems = (lpj && lpj.nota_items && lpj.nota_items.length > 0) ? lpj.nota_items : [];

      if (tableContainer) {
        if (notaItems.length > 0) {
          let rowsHtml = '';
          notaItems.forEach((it, idx) => {
            let fileAction = '';
            if (it.file_url) {
              const ext = it.file_url.split('.').pop().toLowerCase();
              const isImg = ['jpg', 'jpeg', 'png', 'webp'].includes(ext);
              fileAction = `
                <a href="${it.file_url}" target="_blank" class="btn btn-outline-success btn-xs" style="display:inline-flex; align-items:center; gap:4px; font-weight:700;">
                  <i class="ti ti-${isImg ? 'photo' : 'file-text'}"></i> Buka Nota
                </a>
              `;
            } else {
              fileAction = `<span style="color:#94a3b8; font-size:0.72rem;">Nota Fisik</span>`;
            }

            rowsHtml += `
              <tr>
                <td style="text-align:center; font-size:0.75rem; color:var(--text-muted);">${idx + 1}</td>
                <td>
                  <strong style="color:var(--text-main); font-size:0.82rem;">${escapeHtml(it.nama_toko || 'Toko / Rekanan')}</strong>
                </td>
                <td style="font-size:0.8rem; color:var(--text-body);">${escapeHtml(it.uraian || '-')}</td>
                <td style="text-align:right; font-weight:800; color:#047857; font-size:0.85rem; white-space:nowrap;">
                  ${formatRupiah(it.nominal)}
                </td>
                <td style="text-align:center;">${fileAction}</td>
              </tr>
            `;
          });

          tableContainer.innerHTML = `
            <div class="table-responsive" style="border:1px solid var(--border-card); border-radius:var(--radius-sm); overflow:hidden; margin-bottom:8px;">
              <table class="table-compact" style="margin-bottom:0; font-size:0.82rem;">
                <thead style="background:#f8fafc;">
                  <tr>
                    <th style="width:36px; text-align:center;">No</th>
                    <th>Nama Toko / Rekanan</th>
                    <th>Uraian Belanja</th>
                    <th style="text-align:right; width:130px;">Nominal (Rp)</th>
                    <th style="text-align:center; width:110px;">Bukti Berkas</th>
                  </tr>
                </thead>
                <tbody>
                  ${rowsHtml}
                </tbody>
                <tfoot style="background:#f1f5f9; font-weight:800;">
                  <tr>
                    <td colspan="3" style="text-align:right; font-size:0.82rem;">Total Belanja Terverifikasi:</td>
                    <td style="text-align:right; color:#047857; font-size:0.9rem;">${formatRupiah(lpj ? lpj.total_belanja_riil : 0)}</td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          `;
        } else {
          tableContainer.innerHTML = `
            <div style="padding:14px; background:#f8fafc; border:1px dashed var(--border-card); border-radius:var(--radius-sm); text-align:center; color:var(--text-muted); font-size:0.82rem;">
              Belum ada rincian nota digital yang dilampirkan.
            </div>
          `;
        }
      }

      // Berkas bundel dokumen PDF
      const masterContainer = document.getElementById('verifLpjMasterBundleContainer');
      const fileBox = document.getElementById('verifLpjFilePreviewBox');
      if (lpj && lpj.file_nota_url) {
        if (masterContainer) masterContainer.style.display = 'block';
        if (fileBox) {
          fileBox.innerHTML = `
            <div style="display: flex; align-items: center; gap: 10px;">
              <span style="font-size: 1.5rem;">📄</span>
              <div>
                <div style="font-weight: 700; font-size: 0.85rem; color: var(--text-main);">Berkas Kolektif / PDF Bundel Lengkap</div>
                <div style="font-size: 0.74rem; color: var(--text-muted);">${escapeHtml(lpj.file_nota_url.split('/').pop())}</div>
              </div>
            </div>
            <a href="${lpj.file_nota_url}" target="_blank" class="btn btn-secondary btn-sm" style="display:inline-flex; align-items:center; gap:6px;">
              👁️ Buka / Unduh Berkas
            </a>
          `;
        }
      } else {
        if (masterContainer) masterContainer.style.display = 'none';
      }
    }
  } catch (err) {
    console.error('Error fetching proposal for LPJ verification:', err);
    showNotification('Gagal memuat data verifikasi LPJ.');
  }
}

function closeVerifikasiLpjModal() {
  document.getElementById('modalVerifikasiLpj').classList.remove('active');
  activeVerifLpjProposal = null;
}

async function handleBendaharaLpjAction(tindakan) {
  if (!activeVerifLpjProposal) return;

  const id = activeVerifLpjProposal.id;
  const catatan_verifikasi = document.getElementById('verifLpjCatatanBendahara').value.trim();

  if (tindakan === 'REVISI' && !catatan_verifikasi) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'warning',
        title: 'Catatan Wajib Diisi',
        text: 'Harap isi catatan pemeriksaan alasan pengembalian/perbaikan LPJ.',
        confirmButtonColor: '#059669'
      });
    } else {
      alert('Harap isi catatan pemeriksaan alasan pengembalian/perbaikan LPJ.');
    }
    return;
  }

  try {
    const res = await fetch(`/api/pengajuan/${id}/lpj/verifikasi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tindakan, catatan_verifikasi })
    });
    const data = await res.json();
    if (data.success) {
      closeVerifikasiLpjModal();
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'Verifikasi Berhasil!',
          text: data.message,
          confirmButtonColor: '#059669',
          timer: 3000
        });
      } else {
        showNotification(`✓ ${data.message}`);
      }
      loadSummaryStats();
      loadPosAnggaran();
      loadProposalsList();
    } else {
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'error',
          title: 'Gagal Verifikasi LPJ',
          text: data.message,
          confirmButtonColor: '#059669'
        });
      } else {
        alert(`Gagal memverifikasi LPJ: ${data.message}`);
      }
    }
  } catch (err) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'error',
        title: 'Kesalahan Jaringan',
        text: `Terjadi kesalahan jaringan: ${err.message}`,
        confirmButtonColor: '#059669'
      });
    } else {
      alert(`Terjadi kesalahan jaringan: ${err.message}`);
    }
  }
}

// ==========================================================================
// FASE 5: HALAMAN LAPORAN REALISASI & ARSIP LPJ TERPADU
// ==========================================================================

function handleLpjFilterChange() {
  renderLpjView();
}

function renderLpjView() {
  const tbody = document.getElementById('lpjTableBody');
  if (!tbody) return;

  // Filter proposal yang relevan dengan laporan pertanggungjawaban
  // (Minimal DICAIRKAN, MENUNGGU_VERIFIKASI_LPJ, SELESAI, atau yang memiliki data LPJ)
  const allLpjEligible = currentProposals.filter(p => 
    p.status === 'DICAIRKAN' || 
    p.status === 'MENUNGGU_VERIFIKASI_LPJ' || 
    p.status === 'SELESAI' || 
    p.lpj_id
  );

  // Hitung 4 Metrik Keuangan LPJ
  let totalKasCair = 0;
  let totalBelanjaRiil = 0;
  let totalSisaSetor = 0;
  let countNotaAda = 0;

  allLpjEligible.forEach(p => {
    const cair = p.lpj_total_cair !== null && p.lpj_total_cair !== undefined ? Number(p.lpj_total_cair) : Number(p.total_dana_disetujui || 0);
    const riil = p.lpj_total_belanja_riil !== null && p.lpj_total_belanja_riil !== undefined ? Number(p.lpj_total_belanja_riil) : 0;
    const sisa = p.lpj_sisa_pengembalian !== null && p.lpj_sisa_pengembalian !== undefined ? Number(p.lpj_sisa_pengembalian) : (cair - riil);

    totalKasCair += cair;
    totalBelanjaRiil += riil;
    totalSisaSetor += sisa;
    if (p.lpj_file_nota_url) countNotaAda++;
  });

  const statKasCair = document.getElementById('statLpjKasCair');
  const statBelanjaRiil = document.getElementById('statLpjBelanjaRiil');
  const statSisaSetor = document.getElementById('statLpjSisaSetor');
  const statNotaCount = document.getElementById('statLpjNotaCount');
  const badgeLpjCount = document.getElementById('lpjCountBadge');

  if (statKasCair) statKasCair.textContent = formatRupiah(totalKasCair);
  if (statBelanjaRiil) statBelanjaRiil.textContent = formatRupiah(totalBelanjaRiil);
  if (statSisaSetor) statSisaSetor.textContent = formatRupiah(totalSisaSetor);
  if (statNotaCount) statNotaCount.textContent = `${countNotaAda} / ${allLpjEligible.length} Berkas`;
  if (badgeLpjCount) badgeLpjCount.textContent = `${allLpjEligible.length} Kegiatan`;

  // Search & Filter Status
  const searchInput = document.getElementById('inputSearchLpj');
  const statusSelect = document.getElementById('selectStatusLpjFilter');
  const kw = searchInput ? searchInput.value.trim().toLowerCase() : '';
  const filterStatus = statusSelect ? statusSelect.value : 'ALL';

  let filtered = allLpjEligible;

  if (filterStatus === 'NEED_NOTA') {
    filtered = filtered.filter(p => p.status === 'DICAIRKAN' && !p.lpj_file_nota_url);
  } else if (filterStatus === 'MENUNGGU_VERIFIKASI_LPJ') {
    filtered = filtered.filter(p => p.status === 'MENUNGGU_VERIFIKASI_LPJ');
  } else if (filterStatus === 'SELESAI') {
    filtered = filtered.filter(p => p.status === 'SELESAI');
  }

  if (kw) {
    filtered = filtered.filter(p => 
      (p.nama_kegiatan || '').toLowerCase().includes(kw) ||
      (p.nomor_surat_ajuan || '').toLowerCase().includes(kw) ||
      (p.pemohon_nama || '').toLowerCase().includes(kw) ||
      (p.nama_pos || '').toLowerCase().includes(kw)
    );
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" style="text-align: center; padding: 40px 20px; color: var(--text-muted);">
          <div style="font-size: 1.75rem; margin-bottom: 6px;">📂</div>
          <div style="font-weight: 700; color: var(--text-main);">Tidak ada data laporan kegiatan.</div>
          <div style="font-size: 0.8rem; margin-top: 4px;">
            ${allLpjEligible.length === 0 ? 'Belum ada kegiatan yang kasnya dicairkan atau memiliki berkas pertanggungjawaban.' : 'Tidak ada hasil yang sesuai dengan kriteria pencarian / filter Anda.'}
          </div>
        </td>
      </tr>
    `;
    return;
  }

  const isBendahara = currentUser && (['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role));
  const isKepsek = currentUser && (currentUser.role === 'KEPALA_SEKOLAH' || currentUser.role === 'ANALISIS_SDM' || currentUser.role === 'ADMIN');

  let rowsHtml = '';
  filtered.forEach((p, idx) => {
    const isOwnerGuru = currentUser && (currentUser.id === p.user_id || currentUser.role === 'ADMIN');
    const danaCair = p.lpj_total_cair !== null && p.lpj_total_cair !== undefined ? Number(p.lpj_total_cair) : Number(p.total_dana_disetujui || 0);
    const belanjaRiil = p.lpj_total_belanja_riil !== null && p.lpj_total_belanja_riil !== undefined ? Number(p.lpj_total_belanja_riil) : 0;
    const sisaKas = p.lpj_sisa_pengembalian !== null && p.lpj_sisa_pengembalian !== undefined ? Number(p.lpj_sisa_pengembalian) : (danaCair - belanjaRiil);

    // Bukti Nota Cell
    let notaCell = '';
    const notaCount = p.lpj_nota_count || (p.lpj_file_nota_url ? 1 : 0);
    if (notaCount > 1) {
      notaCell = `
        <button type="button" class="btn btn-outline-success btn-xs" style="color:#047857; border-color:#a7f3d0; background:#ecfdf5; font-weight:700; display:inline-flex; align-items:center; gap:4px;" onclick="openVerifikasiLpjModal(${p.id})" title="Periksa ${notaCount} berkas nota fisik">
          <i class="ti ti-files"></i> ${notaCount} Nota
        </button>
      `;
    } else if (p.lpj_file_nota_url) {
      notaCell = `
        <a href="${p.lpj_file_nota_url}" target="_blank" class="btn btn-outline-success btn-xs" style="color:#047857; border-color:#a7f3d0; background:#ecfdf5; font-weight:700; display:inline-flex; align-items:center; gap:4px;" title="Buka berkas bukti nota kuitansi">
          <i class="ti ti-file-check"></i> 1 Nota
        </a>
      `;
    } else {
      notaCell = `
        <span style="color:#94a3b8; font-size:0.75rem; font-weight:700; display:inline-flex; align-items:center; gap:4px;">
          <i class="ti ti-alert-circle"></i> Belum Ada
        </span>
      `;
    }

    // Status Pill
    let statusBadge = '';
    if (p.status === 'DICAIRKAN') {
      statusBadge = `<span class="status-pill DICAIRKAN" style="font-size:0.68rem;">Siap Upload LPJ</span>`;
    } else if (p.status === 'MENUNGGU_VERIFIKASI_LPJ') {
      statusBadge = `<span class="status-pill MENUNGGU_VERIFIKASI_LPJ" style="font-size:0.68rem;">Verifikasi Bendahara</span>`;
    } else if (p.status === 'SELESAI') {
      statusBadge = `<span class="status-pill SELESAI" style="font-size:0.68rem;">✅ Sah &amp; Selesai</span>`;
    } else {
      statusBadge = `<span class="status-pill" style="font-size:0.68rem;">${p.status.replace(/_/g, ' ')}</span>`;
    }

    // Action Buttons
    const canManageLpj = currentUser && (currentUser.id === p.user_id || ['BENDAHARA', 'ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role));
    const ddItem = (onclickOrHref, icon, label, opts = {}) => {
      const cls = 'aksi-dd-item' + (opts.cls ? ' ' + opts.cls : '');
      if (opts.href) {
        return `<a class="${cls}" href="${opts.href}" target="_blank" title="${opts.title || ''}"><i class="ti ${icon}"></i> ${label}</a>`;
      }
      return `<button type="button" class="${cls}" onclick="closeAksiMenus(); ${onclickOrHref}" title="${opts.title || ''}"><i class="ti ${icon}"></i> ${label}</button>`;
    };

    let ddItems = ddItem(`openProposalDetail(${p.id})`, 'ti-eye', 'Detail', { title: 'Lihat Rincian Kegiatan' });

    if (p.status === 'DICAIRKAN') {
      if (canManageLpj) {
        ddItems += ddItem(`navigateToLpjEditor(${p.id})`, 'ti-file-certificate', 'Buat LPJ', { cls: 'aksi-dd-primary' });
      }
    } else if (p.status === 'MENUNGGU_VERIFIKASI_LPJ') {
      if (isBendahara) {
        ddItems += ddItem(`openVerifikasiLpjModal(${p.id})`, 'ti-clipboard-check', 'Verifikasi', { cls: 'aksi-dd-warning' });
      }
      if (canManageLpj) {
        ddItems += ddItem(`navigateToLpjEditor(${p.id})`, 'ti-edit', 'Edit LPJ');
      }
    } else if (p.status === 'SELESAI' && canManageLpj) {
      ddItems += ddItem(`navigateToLpjEditor(${p.id})`, 'ti-file-check', 'Lihat / Edit LPJ');
    }

    ddItems += '<div class="aksi-dd-sep"></div>';
    ddItems += ddItem('', 'ti-printer', 'Cetak Laporan (LPJ)', { href: `/cetak-lpj-bundel/${p.akses_token || p.id}`, cls: 'aksi-dd-blue', title: 'Cetak Bundel Lengkap Laporan Kegiatan & Keuangan' });

    if (typeof canUserDelete === 'function' && canUserDelete()) {
      ddItems += '<div class="aksi-dd-sep"></div>';
      ddItems += ddItem(`handleDeleteProposal(${p.id}, '${escapeHtml(p.nama_kegiatan).replace(/'/g, "&#39;")}')`, 'ti-trash', 'Hapus Usulan', { cls: 'aksi-dd-danger', title: 'Hapus permanen usulan beserta LPJ-nya' });
    }

    const actionsHtml = `
      <div class="aksi-dd">
        <button type="button" class="btn btn-secondary btn-xs aksi-dd-btn" onclick="toggleAksiMenu(event, this)">
          Aksi <i class="ti ti-chevron-down"></i>
        </button>
        <div class="aksi-dd-menu">${ddItems}</div>
      </div>
    `;

    rowsHtml += `
      <tr>
        <td style="text-align: center; color: var(--text-muted); font-size: 0.8rem;">${idx + 1}</td>
        <td>
          <div style="font-weight: 800; font-family: monospace; font-size: 0.78rem; color: var(--primary);">${escapeHtml(p.nomor_surat_ajuan)}</div>
          <div style="font-size: 0.7rem; color: var(--text-muted); margin-top: 2px;">📅 ${p.created_at || '-'}</div>
        </td>
        <td>
          <div style="font-weight: 700; color: var(--text-main); font-size: 0.86rem; line-height: 1.35;">${escapeHtml(p.nama_kegiatan)}</div>
          <div style="font-size: 0.72rem; color: var(--text-muted); margin-top: 2px;">
            👤 ${escapeHtml(p.pemohon_nama)} <span style="color:var(--text-light);">(${escapeHtml(p.pemohon_unit)})</span>
          </div>
        </td>
        <td>
          <div style="font-size: 0.82rem; font-weight: 600; color: var(--text-body); line-height: 1.3;">${escapeHtml(p.nama_pos)}</div>
        </td>
        <td style="text-align: right; font-weight: 700; color: #0f172a; font-size: 0.82rem;">
          ${formatRupiah(danaCair)}
        </td>
        <td style="text-align: right; font-weight: 800; color: #047857; font-size: 0.86rem; white-space: nowrap;">
          ${belanjaRiil > 0 ? formatRupiah(belanjaRiil) : '<span style="color:#94a3b8; font-weight:500;">-</span>'}
        </td>
        <td style="text-align: right; font-weight: 700; font-size: 0.86rem; white-space: nowrap; color: ${sisaKas > 0 ? '#059669' : 'var(--text-muted)'};">
          ${sisaKas > 0 ? formatRupiah(sisaKas) : 'Rp 0'}
        </td>
        <td style="text-align: center; white-space: nowrap;">
          ${notaCell}
        </td>
        <td style="text-align: center; white-space: nowrap;">
          ${statusBadge}
        </td>
        <td style="text-align: center; white-space: nowrap;">
          ${actionsHtml}
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = rowsHtml;
}

window.renderLpjView = renderLpjView;
window.handleLpjFilterChange = handleLpjFilterChange;

// =============================================================================
// MODUL LOG AKTIVITAS & AUDIT PENGAWASAN SISTEM (SDM, KEPSEK, ADMIN)
// =============================================================================

let currentAuditCategory = 'ALL';
let auditSearchQuery = '';
let auditSearchTimer = null;

async function loadAuditLogsList() {
  const tbody = document.getElementById('tbodyAuditLogs');
  if (!tbody) return;

  try {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align: center; padding: 40px; color: var(--text-muted);">
          <div class="spinner-border spinner-border-sm" role="status" style="margin-right: 8px;"></div>
          Memuat riwayat log aktivitas...
        </td>
      </tr>
    `;

    const url = `/api/audit-logs?kategori=${encodeURIComponent(currentAuditCategory)}&search=${encodeURIComponent(auditSearchQuery)}&limit=250`;
    const res = await fetch(url);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      tbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align: center; padding: 40px; color: #ef4444;">
            <i class="ti ti-alert-triangle" style="font-size: 1.5rem; display: block; margin-bottom: 6px;"></i>
            ${escapeHtml(err.message || 'Gagal memuat log aktivitas sistem.')}
          </td>
        </tr>
      `;
      return;
    }

    const data = await res.json();
    if (!data.success) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align: center; padding: 40px; color: #ef4444;">
            ${escapeHtml(data.message || 'Gagal memuat data.')}
          </td>
        </tr>
      `;
      return;
    }

    // Update KPI Card Numbers
    const c = data.counts || { total: 0, login: 0, pagu: 0, usulan: 0, lpj: 0, akun: 0 };
    const elTotal = document.getElementById('statAuditTotal');
    if (elTotal) elTotal.textContent = Number(c.total || 0).toLocaleString('id-ID');
    const elLogin = document.getElementById('statAuditLogin');
    if (elLogin) elLogin.textContent = Number(c.login || 0).toLocaleString('id-ID');
    const elPagu = document.getElementById('statAuditPagu');
    if (elPagu) elPagu.textContent = Number(c.pagu || 0).toLocaleString('id-ID');
    const elLainnya = document.getElementById('statAuditLainnya');
    if (elLainnya) {
      const others = Number(c.usulan || 0) + Number(c.lpj || 0) + Number(c.akun || 0);
      elLainnya.textContent = others.toLocaleString('id-ID');
    }

    // Update Filter Badges
    const badgeAll = document.getElementById('badgeCatAll');
    if (badgeAll) badgeAll.textContent = c.total || 0;
    const badgeLogin = document.getElementById('badgeCatLogin');
    if (badgeLogin) badgeLogin.textContent = c.login || 0;
    const badgePagu = document.getElementById('badgeCatPagu');
    if (badgePagu) badgePagu.textContent = c.pagu || 0;
    const badgeUsulan = document.getElementById('badgeCatUsulan');
    if (badgeUsulan) badgeUsulan.textContent = c.usulan || 0;
    const badgeLpj = document.getElementById('badgeCatLpj');
    if (badgeLpj) badgeLpj.textContent = c.lpj || 0;
    const badgeAkun = document.getElementById('badgeCatAkun');
    if (badgeAkun) badgeAkun.textContent = c.akun || 0;

    // Render Table Rows
    renderAuditLogsTable(data.logs || []);
  } catch (err) {
    console.error('Error loadAuditLogsList:', err);
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align: center; padding: 40px; color: #ef4444;">
          Terjadi kesalahan saat menghubungi server: ${escapeHtml(err.message)}
        </td>
      </tr>
    `;
  }
}

function filterAuditCategory(cat) {
  currentAuditCategory = cat;
  document.querySelectorAll('.audit-cat-tab').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-cat') === cat);
  });
  loadAuditLogsList();
}

function handleSearchAuditInput() {
  const input = document.getElementById('inputSearchAudit');
  const btnClear = document.getElementById('btnAuditClearSearch');
  if (!input) return;

  auditSearchQuery = input.value.trim();
  if (btnClear) {
    btnClear.style.display = auditSearchQuery.length > 0 ? 'flex' : 'none';
  }

  clearTimeout(auditSearchTimer);
  auditSearchTimer = setTimeout(() => {
    loadAuditLogsList();
  }, 350);
}

function clearAuditSearch() {
  const input = document.getElementById('inputSearchAudit');
  const btnClear = document.getElementById('btnAuditClearSearch');
  if (input) input.value = '';
  if (btnClear) btnClear.style.display = 'none';
  auditSearchQuery = '';
  loadAuditLogsList();
}

function renderAuditLogsTable(logs) {
  const tbody = document.getElementById('tbodyAuditLogs');
  const showingInfo = document.getElementById('auditShowingInfo');
  if (!tbody) return;

  if (showingInfo) {
    showingInfo.textContent = `Menampilkan ${logs.length} catatan aktivitas terkini.`;
  }

  if (logs.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align: center; padding: 50px 20px; color: var(--text-muted);">
          <div style="font-size: 2.2rem; margin-bottom: 8px;">📋</div>
          <div style="font-weight: 700; color: var(--text-main); font-size: 0.95rem;">Tidak Ada Log Aktivitas Ditemukan</div>
          <div style="font-size: 0.8rem; margin-top: 4px;">
            ${auditSearchQuery ? `Tidak ada catatan yang cocok dengan kata kunci "${escapeHtml(auditSearchQuery)}".` : 'Belum ada rekaman aktivitas untuk kategori ini.'}
          </div>
        </td>
      </tr>
    `;
    return;
  }

  const rowsHtml = logs.map(log => {
    // 1. Format Waktu
    let dateStr = '-';
    let timeStr = '';
    if (log.waktu_dibuat) {
      try {
        const d = new Date(log.waktu_dibuat.replace(' ', 'T'));
        if (!isNaN(d.getTime())) {
          dateStr = d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
          timeStr = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' WITA';
        } else {
          dateStr = log.waktu_dibuat;
        }
      } catch (e) {
        dateStr = log.waktu_dibuat;
      }
    }

    // 2. Format Pelaku
    const actorName = log.user_nama || (log.user_id ? `Pengguna #${log.user_id}` : 'Sistem Otomatis');
    const actorRole = log.user_role ? log.user_role.replace(/_/g, ' ') : 'SISTEM';
    const actorEmail = log.user_email ? `<span style="font-size: 0.72rem; color: #64748b;">(${escapeHtml(log.user_email)})</span>` : '';

    // 3. Category Badge & Icon
    const cat = (log.tipe_aksi || 'SISTEM').toUpperCase();
    let catClass = 'sistem';
    let catLabel = 'SISTEM';
    let catIcon = 'ti-settings';

    if (cat === 'LOGIN' || cat === 'AUTH') {
      catClass = 'login';
      catLabel = 'SESI / LOGIN';
      catIcon = 'ti-login';
    } else if (cat === 'PAGU') {
      catClass = 'pagu';
      catLabel = 'PAGU RKAS';
      catIcon = 'ti-coin';
    } else if (cat === 'USULAN') {
      catClass = 'usulan';
      catLabel = 'USULAN KAS';
      catIcon = 'ti-file-text';
    } else if (cat === 'LPJ') {
      catClass = 'lpj';
      catLabel = 'LAPORAN LPJ';
      catIcon = 'ti-receipt';
    } else if (cat === 'AKUN') {
      catClass = 'akun';
      catLabel = 'AKUN PENGGUNA';
      catIcon = 'ti-user-cog';
    }

    // 4. Perangkat & IP
    const ip = log.ip_address || '127.0.0.1';
    let shortUa = 'Browser Web';
    const rawUa = log.user_agent || '';
    if (rawUa.includes('Chrome')) shortUa = 'Google Chrome';
    else if (rawUa.includes('Firefox')) shortUa = 'Mozilla Firefox';
    else if (rawUa.includes('Safari')) shortUa = 'Apple Safari';
    else if (rawUa.includes('Edge')) shortUa = 'Microsoft Edge';
    else if (rawUa.includes('node') || rawUa.includes('Postman')) shortUa = 'API Client';

    return `
      <tr>
        <td style="white-space: nowrap;">
          <div class="audit-time-main">${escapeHtml(dateStr)}</div>
          <div class="audit-time-sub"><i class="ti ti-clock" style="font-size: 0.85rem;"></i> ${escapeHtml(timeStr)}</div>
        </td>
        <td>
          <div class="audit-actor-name">${escapeHtml(actorName)}</div>
          <div class="audit-actor-sub">
            <span class="role-badge role-${(log.user_role || 'sistem').toLowerCase()}" style="font-size: 0.7rem; padding: 2px 7px;">
              ${escapeHtml(actorRole)}
            </span>
            ${actorEmail}
          </div>
        </td>
        <td style="text-align: center;">
          <span class="badge-audit-cat ${catClass}">
            <i class="ti ${catIcon}"></i> ${catLabel}
          </span>
        </td>
        <td>
          <div class="audit-text-desc">${escapeHtml(log.aktivitas)}</div>
          ${log.nama_kegiatan ? `<div style="font-size: 0.75rem; color: #2563eb; margin-top: 6px; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; background: #eff6ff; padding: 3px 8px; border-radius: 6px; border: 1px solid #dbeafe;">📌 Usulan: ${escapeHtml(log.nama_kegiatan)} ${log.nomor_surat_ajuan ? `(${escapeHtml(log.nomor_surat_ajuan)})` : ''}</div>` : ''}
        </td>
        <td style="white-space: nowrap;">
          <span class="audit-device-ip">🌐 ${escapeHtml(ip)}</span>
          <div class="audit-device-ua" title="${escapeHtml(rawUa)}"><i class="ti ti-device-laptop" style="font-size: 0.85rem;"></i> ${escapeHtml(shortUa)}</div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.innerHTML = rowsHtml;
}

window.loadAuditLogsList = loadAuditLogsList;
window.filterAuditCategory = filterAuditCategory;
window.handleSearchAuditInput = handleSearchAuditInput;
window.clearAuditSearch = clearAuditSearch;


// ==========================================================================
// FITUR: KOTAK SAMPAH & PEMULIHAN USULAN (SOFT-DELETE)
// ==========================================================================
async function openModalKotakSampah() {
  const modal = document.getElementById('modalKotakSampah');
  if (modal) modal.classList.add('active');
  await loadKotakSampah();
}
window.openModalKotakSampah = openModalKotakSampah;

function closeModalKotakSampah() {
  const modal = document.getElementById('modalKotakSampah');
  if (modal) modal.classList.remove('active');
}
window.closeModalKotakSampah = closeModalKotakSampah;

async function loadKotakSampah() {
  const box = document.getElementById('kotakSampahContainer');
  if (!box) return;
  box.innerHTML = '<div style="text-align:center; padding:25px; color:var(--text-muted);"><i class="ti ti-loader spin-icon"></i> Memuat daftar arsip terhapus...</div>';

  try {
    const res = await fetch('/api/pengajuan/arsip');
    const data = await res.json();
    if (!data.success) throw new Error(data.message);

    if (!data.data || data.data.length === 0) {
      box.innerHTML = '<div style="text-align:center; padding:35px; color:var(--text-muted);"><i class="ti ti-check" style="font-size:2rem; color:#059669;"></i><p style="margin-top:8px;">Kotak Sampah Kosong. Tidak ada usulan yang sedang diarsipkan.</p></div>';
      return;
    }

    box.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:8px;">
        ${data.data.map(p => `
          <div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:10px 14px; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
            <div style="flex:1; min-width:260px;">
              <div style="display:flex; align-items:center; gap:8px;">
                <span style="font-family:monospace; font-weight:700; color:var(--primary); font-size:0.78rem;">${escapeHtml(p.nomor_surat_ajuan)}</span>
                <span class="badge" style="background:#fee2e2; color:#b91c1c; font-size:0.7rem;">Diarsipkan</span>
              </div>
              <div style="font-weight:700; color:#0f172a; font-size:0.88rem; margin:2px 0;">${escapeHtml(p.nama_kegiatan)}</div>
              <div style="font-size:0.74rem; color:var(--text-muted);">
                Pemohon: <strong>${escapeHtml(p.pemohon_nama)}</strong> (${escapeHtml(p.pemohon_unit)}) • Pos: ${escapeHtml(p.nama_pos)}
              </div>
              <div style="font-size:0.72rem; color:#b91c1c; margin-top:3px; background:#fff1f2; padding:3px 8px; border-radius:4px; display:inline-block;">
                <i class="ti ti-info-circle"></i> Alasan: "${escapeHtml(p.alasan_hapus || 'Tidak ada keterangan')}" (oleh ${escapeHtml(p.dihapus_oleh_nama || 'Pimpinan')})
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-weight:800; color:#047857; font-size:0.9rem; margin-bottom:4px;">
                ${formatRupiah(p.total_dana_disetujui || p.total_dana_diajukan)}
              </div>
              <button type="button" class="btn btn-success btn-xs" onclick="handleRestoreProposal(${p.id}, '${escapeHtml(p.nama_kegiatan).replace(/'/g, "&#39;")}')">
                <i class="ti ti-rotate"></i> Pulihkan Usulan
              </button>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } catch (err) {
    box.innerHTML = `<div style="color:#b91c1c; padding:15px;">Gagal memuat arsip: ${escapeHtml(err.message)}</div>`;
  }
}

async function handleRestoreProposal(id, nama) {
  if (!confirm(`Pulihkan kembali usulan "${nama}" ke daftar aktif? Pagu anggaran pos terkait akan otomatis kembali dicadangkan.`)) return;

  try {
    const res = await fetch(`/api/pengajuan/${id}/restore`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      if (typeof showNotification === 'function') showNotification(data.message);
      else alert(data.message);
      await loadKotakSampah();
      await loadProposals();
      await loadPosAnggaran();
      await loadSummary();
    } else {
      alert(data.message || 'Gagal memulihkan usulan.');
    }
  } catch (err) {
    alert('Kesalahan jaringan: ' + err.message);
  }
}
window.handleRestoreProposal = handleRestoreProposal;

// ==========================================================================
// FITUR: PINDAH POS ANGGARAN RKAS
// ==========================================================================
let activePindahProposal = null;

function renderTargetPosOptions(filterText = '') {
  const sel = document.getElementById('selectTargetPosAnggaran');
  if (!sel || !activePindahProposal) return;
  const p = activePindahProposal;
  const prevVal = sel.value;
  const kw = (filterText || '').trim().toLowerCase();
  const terms = kw ? kw.split(/\s+/).filter(Boolean) : [];

  sel.innerHTML = '<option value="">-- Pilih Pos RKAS Tujuan --</option>';

  const nominalNeeded = Number(p.total_dana_disetujui) || Number(p.total_dana_diajukan) || 0;
  const sourceList = Array.isArray(currentPosList) ? currentPosList : [];
  sourceList
    .filter(pos => pos.id !== p.pos_anggaran_id)
    .filter(pos => {
      if (terms.length === 0) return true;
      const hay = [pos.nama_pos, pos.kode_rekening, pos.nama_kelompok, pos.program_induk].filter(Boolean).join(' ').toLowerCase();
      return terms.every(t => hay.includes(t));
    })
    .forEach(pos => {
      const sisa = Number(pos.sisa_pagu) || 0;
      const disabled = sisa < nominalNeeded ? 'disabled' : '';
      const note = sisa < nominalNeeded ? ' (Sisa Pagu Kurang)' : ` (Sisa: ${formatRupiah(sisa)})`;
      const kode = pos.kode_rekening ? `[${pos.kode_rekening}] ` : '';
      const opt = document.createElement('option');
      opt.value = pos.id;
      opt.disabled = !!disabled;
      opt.textContent = `${kode}${pos.nama_pos}${note}`;
      if (prevVal && String(pos.id) === String(prevVal)) opt.selected = true;
      sel.appendChild(opt);
    });
}
window.renderTargetPosOptions = renderTargetPosOptions;

async function openModalPindahPos(p) {
  activePindahProposal = p;
  const modal = document.getElementById('modalPindahPos');
  if (!modal) return;

  if (!Array.isArray(currentPosList) || currentPosList.length === 0) {
    try { await loadPosAnggaran(); } catch (_) {}
  }

  document.getElementById('pindahPosProposalId').value = p.id;
  document.getElementById('pindahPosNamaKegiatan').textContent = p.nama_kegiatan;
  document.getElementById('pindahPosNamaPosLama').textContent = p.nama_pos;
  document.getElementById('pindahPosNominalDisplay').textContent = formatRupiah(p.total_dana_disetujui || p.total_dana_diajukan);
  document.getElementById('inputAlasanPindahPos').value = '';
  const filterInput = document.getElementById('inputFilterTargetPos');
  if (filterInput) filterInput.value = '';

  renderTargetPosOptions('');
  modal.classList.add('active');
}
window.openModalPindahPos = openModalPindahPos;

function closeModalPindahPos() {
  const modal = document.getElementById('modalPindahPos');
  if (modal) modal.classList.remove('active');
  activePindahProposal = null;
}
window.closeModalPindahPos = closeModalPindahPos;

async function handlePindahPosSubmit(event) {
  event.preventDefault();
  const id = document.getElementById('pindahPosProposalId').value;
  const targetPosId = document.getElementById('selectTargetPosAnggaran').value;
  const alasan = document.getElementById('inputAlasanPindahPos').value.trim();

  if (!targetPosId) {
    alert('Pilih pos anggaran tujuan.');
    return;
  }

  const btn = document.getElementById('btnSubmitPindahPos');
  btn.disabled = true;
  btn.innerHTML = '<i class="ti ti-loader spin-icon"></i> Memindahkan...';

  try {
    const res = await fetch(`/api/pengajuan/${id}/pindah-pos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_pos_id: targetPosId, alasan })
    });
    const data = await res.json();
    if (data.success) {
      if (typeof showNotification === 'function') showNotification(data.message);
      else alert(data.message);
      closeModalPindahPos();
      closeDetailModal();
      await loadProposals();
      await loadPosAnggaran();
      await loadSummary();
    } else {
      alert(data.message || 'Gagal memindahkan pos anggaran.');
    }
  } catch (err) {
    alert('Kesalahan jaringan: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="ti ti-check"></i> Pindahkan Pos';
  }
}
window.handlePindahPosSubmit = handlePindahPosSubmit;

// Prompt Ubah Bidang Kegiatan
async function promptUbahBidang(p) {
  if (typeof Swal !== 'undefined') {
    const currentBidang = p.bidang_kegiatan || 'KESISWAAN';
    const { value: bidangBaru, isConfirmed } = await Swal.fire({
      title: '<span style="font-size:1.15rem; font-weight:800; color:#0f172a;">Ubah Bidang Penanggung Jawab</span>',
      html: `
        <div style="text-align:left; padding: 4px 2px;">
          <p style="font-size:0.84rem; color:#475569; margin-bottom:14px; line-height:1.45;">
            Pilih bidang untuk usulan <strong>"${escapeHtml(p.nama_kegiatan)}"</strong>. Pejabat Wakasek penandatangan pada Laporan Keuangan akan otomatis menyesuaikan.
          </p>
          <label for="swalSelectBidang" style="display:block; font-size:0.78rem; font-weight:700; color:#334155; margin-bottom:6px;">
            Bidang / Penanggung Jawab (Wakasek)
          </label>
          <select id="swalSelectBidang" class="form-select" style="width:100%; font-weight:600; font-size:0.9rem; padding:10px 12px; border:1.5px solid #cbd5e1; border-radius:8px; color:#0f172a; background:#ffffff;">
            <option value="KESISWAAN" ${currentBidang === 'KESISWAAN' ? 'selected' : ''}>🎓 Kesiswaan (Wakasek Kesiswaan)</option>
            <option value="KURIKULUM" ${currentBidang === 'KURIKULUM' ? 'selected' : ''}>📚 Kurikulum (Wakasek Kurikulum)</option>
            <option value="SARPRAS" ${currentBidang === 'SARPRAS' ? 'selected' : ''}>🏢 Sarana &amp; Prasarana (Wakasek Sarpras)</option>
            <option value="HUMAS" ${currentBidang === 'HUMAS' ? 'selected' : ''}>🤝 Hubungan Masyarakat (Wakasek Humas)</option>
          </select>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: '<i class="ti ti-check"></i> Simpan Bidang',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#059669',
      cancelButtonColor: '#64748b',
      focusConfirm: false,
      preConfirm: () => {
        const el = document.getElementById('swalSelectBidang');
        return el ? el.value : null;
      }
    });

    if (!isConfirmed || !bidangBaru || bidangBaru === p.bidang_kegiatan) return;

    try {
      const res = await fetch(`/api/pengajuan/${p.id}/bidang`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bidang_kegiatan: bidangBaru })
      });
      const data = await res.json();
      if (data.success) {
        showNotification(data.message);
        closeDetailModal();
        await loadProposals();
      } else {
        alert(data.message || 'Gagal mengubah bidang.');
      }
    } catch (err) {
      alert('Kesalahan jaringan: ' + err.message);
    }
  }
}
window.promptUbahBidang = promptUbahBidang;

// ==========================================================================
// FITUR: PENGATURAN IDENTITAS SEKOLAH & TEKS KUITANSI RESMI
// ==========================================================================
async function openModalPengaturanSekolah() {
  const modal = document.getElementById('modalPengaturanSekolah');
  if (modal) modal.classList.add('active');
  const box = document.getElementById('pengaturanSekolahContainer');
  if (!box) return;
  box.innerHTML = '<div style="text-align:center; padding:20px; color:var(--text-muted);"><i class="ti ti-loader spin-icon"></i> Memuat data pengaturan...</div>';

  try {
    const res = await fetch('/api/pengaturan-sekolah');
    const data = await res.json();
    if (!data.success) throw new Error(data.message);

    box.innerHTML = data.data.map(item => `
      <div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:10px 12px;">
        <label class="form-label" style="font-size:0.75rem; font-weight:700; margin-bottom:2px; display:flex; justify-content:space-between;">
          <span>${escapeHtml(item.keterangan || item.kunci)}</span>
          <span style="font-family:monospace; color:var(--text-muted); font-size:0.7rem;">${escapeHtml(item.kunci)}</span>
        </label>
        <div style="display:flex; gap:8px; align-items:center; margin-top:4px;">
          <input type="text" class="form-input" id="inputSch_${item.kunci}" value="${escapeHtml(item.nilai || '')}" style="font-size:0.84rem;">
          <button type="button" class="btn btn-success btn-sm" onclick="simpanPengaturanSekolah('${item.kunci}', this)" style="white-space:nowrap;">
            <i class="ti ti-device-floppy"></i> Simpan
          </button>
        </div>
      </div>
    `).join('');
  } catch (err) {
    box.innerHTML = `<div style="color:#b91c1c; padding:15px;">Gagal memuat: ${escapeHtml(err.message)}</div>`;
  }
}
window.openModalPengaturanSekolah = openModalPengaturanSekolah;

function closeModalPengaturanSekolah() {
  const modal = document.getElementById('modalPengaturanSekolah');
  if (modal) modal.classList.remove('active');
}
window.closeModalPengaturanSekolah = closeModalPengaturanSekolah;

async function simpanPengaturanSekolah(kunci, btn) {
  const input = document.getElementById('inputSch_' + kunci);
  if (!input) return;
  const nilai = input.value.trim();

  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/pengaturan-sekolah/' + encodeURIComponent(kunci), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nilai })
    });
    const data = await res.json();
    if (data.success) {
      if (typeof showNotification === 'function') showNotification('Pengaturan sekolah berhasil diperbarui.');
      else alert('Tersimpan.');
    } else {
      alert(data.message || 'Gagal menyimpan pengaturan.');
    }
  } catch (err) {
    alert('Kesalahan: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}
window.simpanPengaturanSekolah = simpanPengaturanSekolah;

// ==========================================================================
// PAJAK BELANJA, BUKU KAS UMUM (BKU), BACKUP DB & MULTI-TAHUN ANGGARAN
// ==========================================================================
let selectedEditorPajakFile = null;
let existingEditorPajakFileUrl = null;

function recalculateEditorPajakTotal() {
  const ppn = parseRupiahInput(document.getElementById('editorPajakPpn')?.value || '0');
  const pph21 = parseRupiahInput(document.getElementById('editorPajakPph21')?.value || '0');
  const pph22 = parseRupiahInput(document.getElementById('editorPajakPph22')?.value || '0');
  const pph23 = parseRupiahInput(document.getElementById('editorPajakPph23')?.value || '0');
  const daerah = parseRupiahInput(document.getElementById('editorPajakDaerah')?.value || '0');
  const total = ppn + pph21 + pph22 + pph23 + daerah;
  const disp = document.getElementById('editorPajakTotalDisplay');
  if (disp) disp.textContent = 'Total Pajak: ' + formatRupiah(total);
  return total;
}
window.recalculateEditorPajakTotal = recalculateEditorPajakTotal;

function collectEditorPajakMeta() {
  const ppn_nominal = parseRupiahInput(document.getElementById('editorPajakPpn')?.value || '0');
  const pph21_nominal = parseRupiahInput(document.getElementById('editorPajakPph21')?.value || '0');
  const pph22_nominal = parseRupiahInput(document.getElementById('editorPajakPph22')?.value || '0');
  const pph23_nominal = parseRupiahInput(document.getElementById('editorPajakPph23')?.value || '0');
  const pajak_daerah_nominal = parseRupiahInput(document.getElementById('editorPajakDaerah')?.value || '0');
  return {
    ppn_nominal,
    pph21_nominal,
    pph22_nominal,
    pph23_nominal,
    pajak_daerah_nominal,
    total_pajak: ppn_nominal + pph21_nominal + pph22_nominal + pph23_nominal + pajak_daerah_nominal,
    ntpn_kode_billing: (document.getElementById('editorPajakNtpn')?.value || '').trim(),
    status_setor: document.getElementById('editorPajakStatus')?.value || 'BELUM_SETOR',
    file_bukti_pajak_url: existingEditorPajakFileUrl || null
  };
}

function handleEditorPajakFileSelect(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!validateUploadedFile(file, true)) {
    event.target.value = '';
    return;
  }
  selectedEditorPajakFile = file;
  const btnPrev = document.getElementById('btnPreviewEditorPajakFile');
  const nameEl = document.getElementById('editorPajakFileName');
  if (btnPrev) btnPrev.style.display = 'inline-flex';
  if (nameEl) nameEl.textContent = `${file.name} (${Math.round(file.size / 1024)} KB)`;
}
window.handleEditorPajakFileSelect = handleEditorPajakFileSelect;

function previewEditorPajakFile() {
  if (selectedEditorPajakFile) {
    if (activePreviewObjectUrl) URL.revokeObjectURL(activePreviewObjectUrl);
    activePreviewObjectUrl = URL.createObjectURL(selectedEditorPajakFile);
    openFilePreviewModal(activePreviewObjectUrl, 'Bukti Setor Pajak: ' + selectedEditorPajakFile.name);
  } else if (existingEditorPajakFileUrl) {
    openFilePreviewModal(existingEditorPajakFileUrl, 'Bukti Setor Pajak: ' + existingEditorPajakFileUrl.split('/').pop());
  }
}
window.previewEditorPajakFile = previewEditorPajakFile;

async function openModalBku() {
  const modal = document.getElementById('modalBku');
  if (modal) modal.classList.add('active');
  await loadTahunAjaranOptions();
  await loadModalBkuData();
}
window.openModalBku = openModalBku;

function closeModalBku() {
  const modal = document.getElementById('modalBku');
  if (modal) modal.classList.remove('active');
}
window.closeModalBku = closeModalBku;

async function loadModalBkuData() {
  const bulan = document.getElementById('bkuFilterBulan')?.value || '';
  const tahun = document.getElementById('bkuFilterTahun')?.value || 'ALL';
  const btnCetak = document.getElementById('btnCetakBkuResmi');
  if (btnCetak) {
    btnCetak.href = `/cetak-bku?bulan=${encodeURIComponent(bulan)}&tahun_ajaran=${encodeURIComponent(tahun)}`;
  }
  const tbody = document.getElementById('bkuTableBody');
  const sumGrid = document.getElementById('bkuSummaryGrid');
  if (tbody) tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:24px;">Memuat Buku Kas Umum...</td></tr>';

  try {
    const res = await fetch(`/api/bku?bulan=${encodeURIComponent(bulan)}&tahun_ajaran=${encodeURIComponent(tahun)}`);
    const data = await res.json();
    if (!data.success || !data.data) throw new Error(data.message || 'Gagal memuat BKU');
    const { entries, summary } = data.data;

    if (sumGrid) {
      sumGrid.innerHTML = `
        <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:10px 12px;">
          <div style="font-size:0.72rem; color:#64748b; font-weight:700;">SALDO AWAL</div>
          <div style="font-weight:800; font-size:0.98rem;">${formatRupiah(summary.saldo_awal)}</div>
        </div>
        <div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:8px; padding:10px 12px;">
          <div style="font-size:0.72rem; color:#047857; font-weight:700;">MASUK (KEMBALI KAS)</div>
          <div style="font-weight:800; font-size:0.98rem; color:#047857;">${formatRupiah(summary.total_penerimaan)}</div>
        </div>
        <div style="background:#fffbeb; border:1px solid #fcd34d; border-radius:8px; padding:10px 12px;">
          <div style="font-size:0.72rem; color:#b45309; font-weight:700;">KELUAR (PENCAIRAN)</div>
          <div style="font-weight:800; font-size:0.98rem; color:#b45309;">${formatRupiah(summary.total_pengeluaran)}</div>
        </div>
        <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:10px 12px;">
          <div style="font-size:0.72rem; color:#1d4ed8; font-weight:700;">SALDO AKHIR / PAJAK</div>
          <div style="font-weight:800; font-size:0.98rem; color:#1d4ed8;">${formatRupiah(summary.saldo_akhir)}</div>
          <div style="font-size:0.7rem; color:#6d28d9; font-weight:700;">Pajak: ${formatRupiah(summary.total_pajak)}</div>
        </div>
      `;
    }

    if (tbody) {
      if (!entries || entries.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:24px; color:#64748b;">Belum ada mutasi kas pada periode ini.</td></tr>';
      } else {
        tbody.innerHTML = entries.map(e => `
          <tr>
            <td style="text-align:center;">${e.no}</td>
            <td style="white-space:nowrap;">${escapeHtml(e.tanggal)}</td>
            <td style="font-size:0.78rem;">${escapeHtml(e.no_bukti)}</td>
            <td>${escapeHtml(e.uraian)}</td>
            <td style="text-align:right; color:#047857; font-weight:600;">${e.penerimaan > 0 ? formatRupiah(e.penerimaan) : '-'}</td>
            <td style="text-align:right; color:#b45309; font-weight:600;">${e.pengeluaran > 0 ? formatRupiah(e.pengeluaran) : '-'}</td>
            <td style="text-align:right; color:#6d28d9; font-weight:600;">${e.pajak > 0 ? formatRupiah(e.pajak) : '-'}</td>
            <td style="text-align:right; font-weight:700;">${formatRupiah(e.saldo)}</td>
          </tr>
        `).join('');
      }
    }
  } catch (err) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:#dc2626; padding:20px;">${escapeHtml(err.message)}</td></tr>`;
  }
}
window.loadModalBkuData = loadModalBkuData;

async function openModalTahunAjaran() {
  await loadTahunAjaranOptions();
  const modal = document.getElementById('modalTahunAjaran');
  if (modal) modal.classList.add('active');
}
window.openModalTahunAjaran = openModalTahunAjaran;

function closeModalTahunAjaran() {
  const modal = document.getElementById('modalTahunAjaran');
  if (modal) modal.classList.remove('active');
}
window.closeModalTahunAjaran = closeModalTahunAjaran;

async function aktifkanTahunAnggaranTerpilih() {
  const tahun = document.getElementById('selectTahunAktifkan')?.value || '';
  if (!tahun) return;
  try {
    const res = await fetch('/api/admin/tahun-ajaran/aktifkan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tahun })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.message || 'Gagal mengaktifkan tahun anggaran.');
    activeGlobalTahunAjaran = data.tahun_ajaran_aktif;
    try { sessionStorage.setItem('sidd_selected_year', activeGlobalTahunAjaran); } catch (_) {}
    closeModalTahunAjaran();
    await loadTahunAjaranOptions();
    await Promise.all([loadSummaryStats(), loadPosAnggaran(), loadProposalsList()]);
    if (typeof showNotification === 'function') {
      showNotification(`✓ Tahun anggaran berjalan diubah menjadi ${data.tahun_ajaran_aktif}.`);
    }
  } catch (err) {
    alert(err.message);
  }
}
window.aktifkanTahunAnggaranTerpilih = aktifkanTahunAnggaranTerpilih;

async function submitTutupBukuTahunBaru(event) {
  event.preventDefault();
  const from_tahun = document.getElementById('selectTahunAsal')?.value || '';
  const to_tahun = (document.getElementById('inputTahunTujuan')?.value || '').trim();
  const btn = document.getElementById('btnSubmitTahunBaru');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/admin/tahun-ajaran/tutup-buku', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from_tahun, to_tahun })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.message || 'Gagal membuka tahun anggaran baru.');
    if (typeof showNotification === 'function') {
      showNotification(`✓ Tahun anggaran ${data.tahun_ajaran_aktif} berhasil dibuka (${data.count} pos RKAS).`);
    }
    activeGlobalTahunAjaran = data.tahun_ajaran_aktif;
    try { sessionStorage.setItem('sidd_selected_year', activeGlobalTahunAjaran); } catch (_) {}
    closeModalTahunAjaran();
    await loadTahunAjaranOptions();
    await Promise.all([loadSummaryStats(), loadPosAnggaran(), loadProposalsList()]);
  } catch (err) {
    alert(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}
window.submitTutupBukuTahunBaru = submitTutupBukuTahunBaru;

function downloadAdminBackupDb() {
  window.location.href = '/api/admin/backup-db';
}
window.downloadAdminBackupDb = downloadAdminBackupDb;

function openModalImportPaguExcel() {
  const inpTahun = document.getElementById('inputImportPaguTahun');
  if (inpTahun) {
    inpTahun.value = (activeGlobalTahunAjaran && activeGlobalTahunAjaran !== 'ALL')
      ? activeGlobalTahunAjaran
      : (serverActiveTahunAjaran || '2026');
  }
  const inpFile = document.getElementById('inputImportPaguFile');
  if (inpFile) inpFile.value = '';
  const modal = document.getElementById('modalImportPaguExcel');
  if (modal) modal.classList.add('active');
}
window.openModalImportPaguExcel = openModalImportPaguExcel;

function closeModalImportPaguExcel() {
  const modal = document.getElementById('modalImportPaguExcel');
  if (modal) modal.classList.remove('active');
}
window.closeModalImportPaguExcel = closeModalImportPaguExcel;

async function submitImportPaguExcel(event) {
  event.preventDefault();
  const fileInput = document.getElementById('inputImportPaguFile');
  const tahunVal = (document.getElementById('inputImportPaguTahun')?.value || serverActiveTahunAjaran || '2026').trim();
  const file = fileInput?.files?.[0];
  if (!file) {
    alert('Harap pilih file Excel (.xlsx / .xls) terlebih dahulu.');
    return;
  }

  const btn = document.getElementById('btnSubmitImportPagu');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader spin-icon"></i> Mengimpor...';
  }

  try {
    const fd = new FormData();
    fd.append('file_excel', file);
    fd.append('tahun_ajaran', tahunVal);
    const res = await fetch('/api/pos-anggaran/import-excel', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.message || 'Gagal mengimpor Excel.');
    if (typeof showNotification === 'function') {
      showNotification(`✓ ${data.message}`);
    } else {
      alert(data.message);
    }
    closeModalImportPaguExcel();
    await loadTahunAjaranOptions();
    await Promise.all([loadSummaryStats(), loadPosAnggaran()]);
  } catch (err) {
    alert(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="ti ti-upload"></i> Proses &amp; Impor Pagu';
    }
  }
}
window.submitImportPaguExcel = submitImportPaguExcel;

// ==========================================================================
// HEADER DROPDOWNS & COMMAND PALETTE (CTRL+K)
// ==========================================================================
function closeAllHeaderDropdowns() {
  document.querySelectorAll('.header-dropdown-menu.is-open').forEach(m => m.classList.remove('is-open'));
}
window.closeAllHeaderDropdowns = closeAllHeaderDropdowns;

function toggleHeaderDropdown(menuId, event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById(menuId);
  if (!menu) return;
  const wasOpen = menu.classList.contains('is-open');
  closeAllHeaderDropdowns();
  if (!wasOpen) menu.classList.add('is-open');
}
window.toggleHeaderDropdown = toggleHeaderDropdown;

document.addEventListener('click', (e) => {
  if (!e.target.closest('.header-dropdown-wrap')) {
    closeAllHeaderDropdowns();
  }
});

let cmdActiveIdx = -1;

function getCommandPaletteActions() {
  const isOfficial = currentUser && ['ANALISIS_SDM', 'KEPALA_SEKOLAH', 'BENDAHARA', 'ADMIN'].includes(currentUser.role);
  const canAdmin = currentUser && ['ANALISIS_SDM', 'KEPALA_SEKOLAH', 'ADMIN'].includes(currentUser.role);
  const actions = [
    { group: 'Navigasi Cepat', icon: 'ti-home', label: 'Beranda & Ringkasan Eksekutif', hint: 'Halaman Utama', run: () => switchView('home') },
    { group: 'Navigasi Cepat', icon: 'ti-chart-pie', label: 'Tabel Plafon Anggaran & RKAS', hint: '102 Pos', run: () => switchView('dashboard') },
    { group: 'Navigasi Cepat', icon: 'ti-plus', label: 'Ajukan Usulan RAB Baru', hint: 'Form Pengajuan', run: () => switchView('ajukan') },
    { group: 'Navigasi Cepat', icon: 'ti-checklist', label: 'Pantau Usulan & Persetujuan', hint: 'Antrean', run: () => switchView('verifikasi') },
    { group: 'Navigasi Cepat', icon: 'ti-file-analytics', label: 'Laporan Realisasi & LPJ', hint: 'Rekap LPJ', run: () => switchView('laporan') },
    { group: 'Keuangan & Cetak', icon: 'ti-book', label: 'Buka Buku Kas Umum (BKU)', hint: 'Mutasi & Saldo', run: () => openModalBku() },
    { group: 'Keuangan & Cetak', icon: 'ti-printer', label: 'Cetak Rekap Pagu RKAS (A4)', hint: 'PDF / Print', run: () => window.open('/cetak-rkas', '_blank') }
  ];
  if (isOfficial) {
    actions.push(
      { group: 'Administrasi', icon: 'ti-building', label: 'Identitas Sekolah & Format Kuitansi', hint: 'Pengaturan', run: () => openModalPengaturanSekolah() },
      { group: 'Administrasi', icon: 'ti-file-upload', label: 'Upload Pagu dari Excel', hint: 'Impor RKAS', run: () => openModalImportPaguExcel() },
      { group: 'Administrasi', icon: 'ti-database-export', label: 'Unduh Backup Database (.db)', hint: 'Snapshot SQLite', run: () => downloadAdminBackupDb() }
    );
  }
  if (canAdmin) {
    actions.push(
      { group: 'Administrasi', icon: 'ti-signature', label: 'Kelola Pejabat Penandatangan', hint: 'Kepsek, Waka, Bendahara', run: () => openModalPenandatangan() },
      { group: 'Administrasi', icon: 'ti-users', label: 'Kelola & Reset Sandi Guru', hint: 'Akun', run: () => openModalDaftarGuru() },
      { group: 'Administrasi', icon: 'ti-calendar-plus', label: 'Tahun Anggaran & Tutup Buku', hint: 'Multi-Tahun', run: () => openModalTahunAjaran() },
      { group: 'Administrasi', icon: 'ti-shield-lock', label: 'Pantau Log Aktivitas Sistem', hint: 'Audit Trail', run: () => switchView('auditlog') }
    );
  }
  return actions;
}

function openCommandPalette() {
  const modal = document.getElementById('modalCommandPalette');
  const inp = document.getElementById('inputCommandPaletteSearch');
  if (!modal) return;
  modal.classList.add('active');
  if (inp) {
    inp.value = '';
    setTimeout(() => inp.focus(), 40);
  }
  renderCommandPaletteResults('');
}
window.openCommandPalette = openCommandPalette;

function closeCommandPalette() {
  const modal = document.getElementById('modalCommandPalette');
  if (modal) modal.classList.remove('active');
}
window.closeCommandPalette = closeCommandPalette;

let currentCmdMatches = [];

function renderCommandPaletteResults(query = '') {
  const body = document.getElementById('commandPaletteResults');
  if (!body) return;
  const kw = (query || '').trim().toLowerCase();
  const actions = getCommandPaletteActions();

  const matchedActions = kw
    ? actions.filter(a => a.label.toLowerCase().includes(kw) || a.group.toLowerCase().includes(kw) || a.hint.toLowerCase().includes(kw))
    : actions;

  const matchedPos = (kw && Array.isArray(currentPosList))
    ? currentPosList.filter(p => (p.nama_pos || '').toLowerCase().includes(kw) || (p.kode_rekening || '').toLowerCase().includes(kw)).slice(0, 6)
    : [];

  currentCmdMatches = [];
  let html = '';

  if (matchedActions.length > 0) {
    html += `<div class="cmd-group-title">Pintasan &amp; Menu</div>`;
    matchedActions.forEach(a => {
      const idx = currentCmdMatches.length;
      currentCmdMatches.push(a.run);
      html += `
        <button type="button" class="cmd-item" data-cmd-idx="${idx}" onclick="executeCommandPaletteItem(${idx})">
          <span class="cmd-item-left"><i class="ti ${a.icon}"></i> ${escapeHtml(a.label)}</span>
          <span class="cmd-item-hint">${escapeHtml(a.hint)}</span>
        </button>
      `;
    });
  }

  if (matchedPos.length > 0) {
    html += `<div class="cmd-group-title">Ajukan Langsung Pos RKAS</div>`;
    matchedPos.forEach(pos => {
      const idx = currentCmdMatches.length;
      currentCmdMatches.push(() => ajukanPosSpesifik(pos.id));
      html += `
        <button type="button" class="cmd-item" data-cmd-idx="${idx}" onclick="executeCommandPaletteItem(${idx})">
          <span class="cmd-item-left"><i class="ti ti-wallet"></i> ${escapeHtml(pos.nama_pos)}</span>
          <span class="cmd-item-hint">Sisa: ${formatRupiah(pos.sisa_pagu)}</span>
        </button>
      `;
    });
  }

  if (!html) {
    html = `<div style="padding:24px; text-align:center; color:#64748b; font-size:0.86rem;">Tidak ada pintasan atau pos RKAS yang cocok.</div>`;
  }
  cmdActiveIdx = currentCmdMatches.length > 0 ? 0 : -1;
  body.innerHTML = html;
  if (cmdActiveIdx === 0) {
    const first = body.querySelector('.cmd-item');
    if (first) first.classList.add('is-active');
  }
}
window.renderCommandPaletteResults = renderCommandPaletteResults;

function executeCommandPaletteItem(idx) {
  const fn = currentCmdMatches[idx];
  closeCommandPalette();
  if (typeof fn === 'function') fn();
}
window.executeCommandPaletteItem = executeCommandPaletteItem;

function handleCommandPaletteKeydown(e) {
  const body = document.getElementById('commandPaletteResults');
  if (!body) return;
  const items = Array.from(body.querySelectorAll('.cmd-item'));
  if (e.key === 'Escape') {
    closeCommandPalette();
    return;
  }
  if (items.length === 0) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    cmdActiveIdx = (cmdActiveIdx + 1) % items.length;
    items.forEach((el, i) => el.classList.toggle('is-active', i === cmdActiveIdx));
    items[cmdActiveIdx].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    cmdActiveIdx = cmdActiveIdx <= 0 ? items.length - 1 : cmdActiveIdx - 1;
    items.forEach((el, i) => el.classList.toggle('is-active', i === cmdActiveIdx));
    items[cmdActiveIdx].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const targetIdx = cmdActiveIdx >= 0 ? cmdActiveIdx : 0;
    executeCommandPaletteItem(targetIdx);
  }
}
window.handleCommandPaletteKeydown = handleCommandPaletteKeydown;

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    const shell = document.getElementById('appAuthenticatedShell');
    if (shell && shell.style.display !== 'none') {
      e.preventDefault();
      openCommandPalette();
    }
  }
});
