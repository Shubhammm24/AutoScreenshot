// ── State ──────────────────────────────────────────────────────
let captures = [];
let currentPage = 1;
let currentIndex = 0;

// ── DOM refs ──────────────────────────────────────────────────
const gallery = document.getElementById('gallery');
const pagination = document.getElementById('pagination');
const loadingState = document.getElementById('loadingState');
const emptyState = document.getElementById('emptyState');
const lightbox = document.getElementById('lightbox');
const lightboxImg = document.getElementById('lightboxImg');
const lightboxInfo = document.getElementById('lightboxInfo');
const dateFilter = document.getElementById('dateFilter');
const searchInput = document.getElementById('searchInput');

// ── API helpers ───────────────────────────────────────────────
async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ── Load stats ────────────────────────────────────────────────
async function loadStats() {
  try {
    const stats = await fetchJSON('/api/stats');
    document.getElementById('totalCaptures').textContent = stats.totalCaptures.toLocaleString();
    document.getElementById('totalStorage').textContent = stats.totalSizeMB + ' MB';
    document.getElementById('firstCapture').textContent = stats.firstCapture
      ? new Date(stats.firstCapture).toLocaleDateString() : 'N/A';
    document.getElementById('lastCapture').textContent = stats.lastCapture
      ? timeAgo(new Date(stats.lastCapture)) : 'N/A';
    renderActivityChart(stats.hourlyActivity);
  } catch (e) { console.error('Stats error:', e); }
}

// ── Activity chart ────────────────────────────────────────────
function renderActivityChart(data) {
  const chart = document.getElementById('activityChart');
  const max = Math.max(...data.map(d => d.count), 1);
  chart.innerHTML = '';
  for (let h = 0; h < 24; h++) {
    const item = data.find(d => d.hour === h);
    const count = item ? item.count : 0;
    const pct = (count / max) * 100;
    const wrap = document.createElement('div');
    wrap.className = 'activity-bar-wrap';
    wrap.innerHTML = `
      <div class="activity-bar" style="height:${Math.max(pct, 2)}%" title="${count} captures at ${h}:00"></div>
      <span class="activity-bar-label">${h}</span>`;
    chart.appendChild(wrap);
  }
}

// ── Load dates ────────────────────────────────────────────────
async function loadDates() {
  try {
    const dates = await fetchJSON('/api/dates');
    dateFilter.innerHTML = '<option value="">All Dates</option>';
    dates.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d.date;
      opt.textContent = `${d.date} (${d.count})`;
      dateFilter.appendChild(opt);
    });
  } catch (e) { console.error('Dates error:', e); }
}

// ── Load captures ─────────────────────────────────────────────
async function loadCaptures(page = 1) {
  gallery.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading...</p></div>';
  emptyState.style.display = 'none';
  pagination.innerHTML = '';

  try {
    let url = `/api/captures?page=${page}&limit=30`;
    const date = dateFilter.value;
    if (date) url += `&date=${date}`;
    const search = searchInput.value;
    if (search) url += `&search=${encodeURIComponent(search)}`;
    const sh = document.getElementById('startHour').value;
    const eh = document.getElementById('endHour').value;
    if (sh !== '' && eh !== '') url += `&startHour=${sh}&endHour=${eh}`;

    const data = await fetchJSON(url);
    captures = data.captures;
    currentPage = page;

    if (captures.length === 0) {
      gallery.innerHTML = '';
      emptyState.style.display = 'block';
      return;
    }

    gallery.innerHTML = '';
    captures.forEach((cap, i) => {
      const card = document.createElement('div');
      card.className = 'capture-card';
      const dt = new Date(cap.timestamp);
      card.innerHTML = `
        <img class="capture-thumb" src="/captures/${cap.thumbnail}" alt="Capture" loading="lazy">
        <div class="capture-meta">
          <div>
            <div class="capture-time">${dt.toLocaleTimeString()}</div>
            <div class="capture-date">${dt.toLocaleDateString()}</div>
          </div>
          <span class="capture-size">${(cap.file_size / 1024).toFixed(0)} KB</span>
        </div>`;
      card.addEventListener('click', () => openLightbox(i));
      gallery.appendChild(card);
    });

    renderPagination(data.pagination);
  } catch (e) {
    gallery.innerHTML = '';
    emptyState.style.display = 'block';
    console.error('Load error:', e);
  }
}

// ── Pagination ────────────────────────────────────────────────
function renderPagination(p) {
  pagination.innerHTML = '';
  if (p.totalPages <= 1) return;
  for (let i = 1; i <= Math.min(p.totalPages, 10); i++) {
    const btn = document.createElement('button');
    btn.className = 'page-btn' + (i === p.page ? ' active' : '');
    btn.textContent = i;
    btn.addEventListener('click', () => loadCaptures(i));
    pagination.appendChild(btn);
  }
}

// ── Lightbox ──────────────────────────────────────────────────
function openLightbox(index) {
  currentIndex = index;
  const cap = captures[index];
  lightboxImg.src = '/captures/' + cap.filename;
  const dt = new Date(cap.timestamp);
  
  const formattedText = cap.ocr_text ? cap.ocr_text.replace(/\\n/g, '<br>') : '<em style="color:#888">No text detected or extracted yet.</em>';
  
  lightboxInfo.innerHTML = `
    <div style="display:flex; justify-content: space-between; align-items:center; margin-bottom:10px;">
      <strong>${dt.toLocaleString()}</strong>
      <span style="color:#888">${cap.width}x${cap.height} &bull; ${(cap.file_size/1024).toFixed(0)} KB</span>
    </div>
    <div style="background:#1a1a26; padding:12px; border-radius:6px; border:1px solid #2a2a3a;">
      <div style="font-size:11px; text-transform:uppercase; color:#6c5ce7; font-weight:bold; margin-bottom:6px;">Extracted Text (OCR)</div>
      <div style="max-height:150px; overflow-y:auto; font-size:13px; color:#e8e8f0; line-height:1.5;">
        ${formattedText}
      </div>
    </div>
  `;
  lightbox.classList.add('active');
  document.body.style.overflow = 'hidden';
}

function closeLightbox() {
  lightbox.classList.remove('active');
  document.body.style.overflow = '';
}

function navLightbox(dir) {
  currentIndex = (currentIndex + dir + captures.length) % captures.length;
  openLightbox(currentIndex);
}

// ── Time ago ──────────────────────────────────────────────────
function timeAgo(date) {
  const s = Math.floor((Date.now() - date) / 1000);
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s/60) + 'm ago';
  if (s < 86400) return Math.floor(s/3600) + 'h ago';
  return Math.floor(s/86400) + 'd ago';
}

// ── Events ────────────────────────────────────────────────────
document.getElementById('lightboxClose').addEventListener('click', closeLightbox);
document.getElementById('lightboxOverlay').addEventListener('click', closeLightbox);
document.getElementById('lightboxPrev').addEventListener('click', () => navLightbox(-1));
document.getElementById('lightboxNext').addEventListener('click', () => navLightbox(1));
document.getElementById('applyFilter').addEventListener('click', () => loadCaptures(1));
document.getElementById('refreshBtn').addEventListener('click', () => { loadStats(); loadDates(); loadCaptures(1); });
document.addEventListener('keydown', e => {
  if (!lightbox.classList.contains('active')) return;
  if (e.key === 'Escape') closeLightbox();
  if (e.key === 'ArrowLeft') navLightbox(-1);
  if (e.key === 'ArrowRight') navLightbox(1);
});

// ── Init ──────────────────────────────────────────────────────
loadStats();
loadDates();
loadCaptures(1);

// Auto-refresh every 60s
setInterval(() => { loadStats(); loadCaptures(currentPage); }, 60000);
