// ===== INDEXEDDB STORAGE (SUPPORTS HUNDREDS OF PHOTOS ON IPHONE) =====
const DB_NAME = 'wardrobe_ai_pro_db';
const DB_VER = 1;
let dbPromise = null;

function getDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('favorites')) db.createObjectStore('favorites', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function dbGetAll(store) {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(store, val) {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(val);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDelete(store, key) {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ===== SETTINGS & STATE =====
const SETTINGS_KEY = 'wardrobe_ai_settings_v1';
let settings = (() => {
  try {
    return {
      apiKey: '',
      model: 'anthropic/claude-sonnet-4.5',
      skinTone: 'حنطاوية (دافئة / متوسطة)',
      ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
    };
  } catch {
    return { apiKey: '', model: 'anthropic/claude-sonnet-4.5', skinTone: 'حنطاوية (دافئة / متوسطة)' };
  }
})();

let wardrobe = [];
let favorites = [];
let currentFilter = 'الكل';
let rateImageDataUrl = '';
let inspoImageDataUrl = '';
let lastGeneratedOutfits = [];

function esc(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function uid() {
  return 'w_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function skinToneRulesPrompt() {
  const tone = (settings.skinTone || 'حنطاوية (دافئة / متوسطة)').trim();
  return `معلومة المستخدم الثابتة — لون البشرة: ${tone}.
قواعد الألوان للبشرة الحنطاوية (مهمة جداً للقطع العلوية القريبة من الوجه):
- الألوان التي تنوّر الوجه وتبرز البشرة الحنطاوية: الأبيض والأوف وايت، الأسود، الكحلي، الرمادي الفحمي، الزيتوني (Olive)، البني الغامق، العنابي (Burgundy)، الأزرق السماوي، الأخضر الزمردي.
- تجنّب أو حذّر من الألوان الباهتة القريبة جداً من لون البشرة (مثل البيج المصفر الباهت أو الرمادي الفاتح الباهت) وألوان النيون الفاقعة قرب الوجه.`;
}

// ===== IMAGE HELPERS & VISUAL COLLAGE BUILDER =====
function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function compressImageFile(file, maxSide = 720, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = e => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

async function buildWardrobeCollages(items) {
  const PER_SHEET = 16;
  const TILE = 260;
  const sheets = [];

  for (let start = 0; start < items.length; start += PER_SHEET) {
    const batch = items.slice(start, start + PER_SHEET);
    const cols = Math.min(4, batch.length);
    const rows = Math.ceil(batch.length / cols);

    const canvas = document.createElement('canvas');
    canvas.width = cols * TILE;
    canvas.height = rows * TILE;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      const num = start + i + 1;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * TILE;
      const y = row * TILE;

      try {
        const img = await loadImg(item.image);
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, x + 4, y + 4, TILE - 8, TILE - 8);
      } catch {}

      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 4, y + 4, TILE - 8, TILE - 8);

      ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
      ctx.fillRect(x + 8, y + 8, 66, 36);
      ctx.fillStyle = '#34d399';
      ctx.font = 'bold 24px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`#${num}`, x + 41, y + 27);
    }

    sheets.push(canvas.toDataURL('image/jpeg', 0.8));
  }
  return sheets;
}

// ===== DUAL API CALL WITH LIVE WEB SEARCH (:online / Google Search) & AUTO-FALLBACK =====
async function callAI({ system, text, images = [], jsonMode = false, useSearch = false }) {
  const apiKey = (settings.apiKey || '').trim();
  if (!apiKey) {
    openSettings();
    throw new Error('يرجى إدخال مفتاح API من الإعدادات أولاً.');
  }

  const rawModel = (settings.model || 'anthropic/claude-sonnet-4.5').trim();

  // 1) Direct Gemini API
  if (!apiKey.startsWith('sk-or-')) {
    let geminiModel = rawModel.replace(/^models\//i, '').replace(/^google\//i, '').replace(/\s+/g, '-').toLowerCase();
    if (geminiModel.includes('/')) geminiModel = 'gemini-2.5-flash';

    const parts = [{ text }];
    images.forEach(dataUrl => {
      const m = dataUrl.match(/^data:(.*?);base64,(.*)$/);
      if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    });

    const runGemini = async withSearch => {
      const payload = {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts }]
      };
      if (withSearch) {
        payload.tools = [{ google_search: {} }];
      } else if (jsonMode) {
        payload.generationConfig = { responseMimeType: 'application/json' };
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || 'خطأ من Gemini API');
      return data?.candidates?.[0]?.content?.parts?.map(p => p.text).join('').trim() || '';
    };

    try {
      return await runGemini(useSearch);
    } catch (err) {
      if (useSearch) return await runGemini(false);
      throw err;
    }
  }

  // 2) OpenRouter API
  const content = [{ type: 'text', text }];
  images.forEach(dataUrl => content.push({ type: 'image_url', image_url: { url: dataUrl } }));

  const runOpenRouter = async withSearch => {
    const modelId = withSearch && !rawModel.endsWith(':online') ? `${rawModel}:online` : rawModel;
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: modelId,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content }
        ]
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'خطأ من OpenRouter');
    return data?.choices?.[0]?.message?.content?.trim() || '';
  };

  try {
    return await runOpenRouter(useSearch);
  } catch (err) {
    if (useSearch) return await runOpenRouter(false);
    throw err;
  }
}

function parseJSONSafe(raw) {
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const match = cleaned.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  if (match) {
    try { return JSON.parse(match[0]); } catch {}
  }
  throw new Error('تعذر قراءة رد الذكاء الاصطناعي، حاول مرة ثانية.');
}

// ===== PINTEREST INSTANT INSPIRATION HELPER =====
function openPinterestSearch(query) {
  const q = encodeURIComponent(query || 'men modern aesthetic outfit 2026');
  window.open(`https://www.pinterest.com/search/pins/?q=${q}`, '_blank', 'noopener,noreferrer');
}

function buildItemPinterestQuery(item) {
  return `${item.name} ${item.color} men outfit aesthetic 2026`;
}

// ===== NAVIGATION TABS =====
document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.onclick = () => switchTab(btn.dataset.tab);
});

function switchTab(name) {
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
  document.getElementById(`tab-${name}`)?.classList.remove('hidden');

  document.querySelectorAll('.nav-btn').forEach(b => {
    const active = b.dataset.tab === name;
    b.className = active
      ? 'nav-btn text-emerald-400 bg-emerald-500/10 rounded-xl py-1.5 flex flex-col items-center gap-0.5 text-[11px] font-extrabold'
      : 'nav-btn text-slate-400 rounded-xl py-1.5 flex flex-col items-center gap-0.5 text-[11px] font-bold';
  });
}

// ===== COPY-THIS-STYLE INSPIRATION UPLOAD =====
document.getElementById('sty-inspo-input').onchange = async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  inspoImageDataUrl = await compressImageFile(file, 850, 0.8);
  document.getElementById('sty-inspo-img').src = inspoImageDataUrl;
  document.getElementById('sty-inspo-preview-wrap').classList.remove('hidden');
  document.getElementById('btn-clear-inspo').classList.remove('hidden');
};

document.getElementById('btn-clear-inspo').onclick = () => {
  inspoImageDataUrl = '';
  document.getElementById('sty-inspo-input').value = '';
  document.getElementById('sty-inspo-preview-wrap').classList.add('hidden');
  document.getElementById('btn-clear-inspo').classList.add('hidden');
};

// ===== SETTINGS MODAL & BACKUP =====
const settingsModal = document.getElementById('settings-modal');
function openSettings() {
  document.getElementById('set-apikey').value = settings.apiKey || '';
  document.getElementById('set-model').value = settings.model || 'anthropic/claude-sonnet-4.5';
  document.getElementById('set-skintone').value = settings.skinTone || 'حنطاوية (دافئة / متوسطة)';
  settingsModal.classList.remove('hidden');
  settingsModal.classList.add('flex');
}
function closeSettings() {
  settingsModal.classList.add('hidden');
  settingsModal.classList.remove('flex');
}
document.getElementById('btn-settings').onclick = openSettings;
document.getElementById('close-settings').onclick = closeSettings;
document.getElementById('save-settings').onclick = () => {
  settings.apiKey = document.getElementById('set-apikey').value.trim();
  settings.model = document.getElementById('set-model').value.trim() || 'anthropic/claude-sonnet-4.5';
  settings.skinTone = document.getElementById('set-skintone').value.trim() || 'حنطاوية (دافئة / متوسطة)';
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  closeSettings();
};

document.getElementById('btn-export-backup').onclick = () => {
  const payload = { version: 1, exportedAt: new Date().toISOString(), wardrobe, favorites };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `wardrobe-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
};

document.getElementById('import-backup-input').onchange = async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (Array.isArray(parsed.wardrobe)) {
      for (const item of parsed.wardrobe) await dbPut('items', item);
    }
    if (Array.isArray(parsed.favorites)) {
      for (const fav of parsed.favorites) await dbPut('favorites', fav);
    }
    await reloadAllData();
    closeSettings();
    alert('✅ تم استيراد خزانتك بنجاح!');
  } catch (err) {
    alert(`تعذر الاستيراد: ${err.message}`);
  }
  e.target.value = '';
};

// ===== WARDROBE UPLOAD & AI AUTO-TAGGING =====
document.getElementById('wardrobe-upload').onchange = async e => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  if (!settings.apiKey) {
    openSettings();
    alert('أدخل مفتاح API أولاً حتى يتعرف التطبيق على صور ملابسك تلقائياً.');
    e.target.value = '';
    return;
  }

  const statusEl = document.getElementById('upload-status');
  statusEl.classList.remove('hidden');

  for (let i = 0; i < files.length; i++) {
    statusEl.textContent = `🤖 جاري تحليل وحفظ القطعة ${i + 1} من ${files.length}...`;
    try {
      const dataUrl = await compressImageFile(files[i]);
      const raw = await callAI({
        system: `أنت خبير أزياء رجالية. حلل صورة قطعة الملابس المرفقة وأعد JSON فقط بهذا الشكل الدقيق بدون أي نص إضافي:
{
  "name": "اسم قصير وواضح بالعربية (مثلاً: تيشيرت أبيض أوفرسايز، كنزة سوداء برقبة عالية، بنطلون جينز أسود)",
  "enQuery": "Short English name for Pinterest search (e.g. grey turtleneck sweater men)",
  "category": "واحدة فقط من: علوي | جاكيت | سفلي | حذاء | إكسسوار",
  "color": "اللون الأساسي بالعربية (مثلاً: أسود، كحلي، بيج، أبيض)",
  "style": "كاجوال | سمارت كاجوال | رسمي | رياضي",
  "season": "صيفي | شتوي | ربيعي/خريفي | كل الفصول",
  "details": "وصف قصير جداً للقصة والخامة"
}
قواعد التصنيف المهمة:
- أي تيشيرت أو قميص أو بولو أو كنزة مغلقة أو بلوفر أو سويتر أو هودي مغلق بدون سحاب أمامي يُصنّف: "علوي".
- تصنيف "جاكيت" مخصص فقط للقطع المفتوحة من الأمام التي تُلبس فوق قطعة أخرى (جاكيت، معطف، بليزر، هودي بسحاب أمامي، كارديغان مفتوح).`,
        text: 'حلل قطعة الملابس في هذه الصورة وأعد JSON فقط.',
        images: [dataUrl],
        jsonMode: true
      });
      const info = parseJSONSafe(raw);
      const validCats = ['علوي', 'جاكيت', 'سفلي', 'حذاء', 'إكسسوار'];
      const item = {
        id: uid(),
        image: dataUrl,
        name: info.name || 'قطعة ملابس',
        enQuery: info.enQuery || '',
        category: validCats.includes(info.category) ? info.category : 'علوي',
        color: info.color || 'غير محدد',
        style: info.style || 'كاجوال',
        season: info.season || 'كل الفصول',
        details: info.details || '',
        inLaundry: false,
        createdAt: Date.now()
      };
      await dbPut('items', item);
      wardrobe.unshift(item);
      renderWardrobe();
      populateAnchorSelect();
    } catch (err) {
      alert(`خطأ في القطعة ${i + 1}: ${err.message}`);
    }
  }

  statusEl.textContent = `✅ تمت إضافة ${files.length} قطعة إلى خزانتك بنجاح!`;
  setTimeout(() => statusEl.classList.add('hidden'), 3500);
  e.target.value = '';
};

// ===== RENDER WARDROBE & FILTERS =====
document.querySelectorAll('.cat-btn').forEach(btn => {
  btn.onclick = () => {
    currentFilter = btn.dataset.cat;
    document.querySelectorAll('.cat-btn').forEach(b => {
      const active = b.dataset.cat === currentFilter;
      b.className = active
        ? 'cat-btn bg-emerald-500 text-slate-950 px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0'
        : 'cat-btn bg-slate-900 border border-slate-800 text-slate-300 px-3 py-1.5 rounded-xl text-xs font-bold shrink-0';
    });
    renderWardrobe();
  };
});

function renderWardrobe() {
  document.getElementById('wardrobe-count').textContent = wardrobe.length;
  const grid = document.getElementById('wardrobe-grid');

  const filtered = wardrobe.filter(item => {
    if (currentFilter === 'الكل') return true;
    if (currentFilter === 'غسيل') return item.inLaundry;
    return item.category === currentFilter;
  });

  if (!filtered.length) {
    grid.innerHTML = `<div class="col-span-full text-center py-10 text-xs text-slate-500 bg-slate-900/50 border border-slate-800 rounded-2xl">
      ${wardrobe.length ? 'لا توجد قطع في هذا التصنيف.' : 'خزانتك فارغة حالياً — اضغط بالأعلى لإضافة صور ملابسك!'}
    </div>`;
    return;
  }

  grid.innerHTML = filtered.map(item => `
    <div class="bg-slate-900 border ${item.inLaundry ? 'border-rose-500/40 opacity-75' : 'border-slate-800'} rounded-2xl overflow-hidden flex flex-col">
      <div class="relative aspect-square bg-black overflow-hidden">
        <img src="${item.image}" class="w-full h-full object-cover" loading="lazy" />
        <span class="absolute top-1.5 right-1.5 bg-slate-950/85 text-emerald-300 text-[10px] font-bold px-2 py-0.5 rounded-lg">${esc(item.category)}</span>
        ${item.inLaundry ? '<span class="absolute inset-0 bg-slate-950/55 flex items-center justify-center text-xs font-extrabold text-rose-300">🧺 في الغسيل</span>' : ''}
      </div>
      <div class="p-2.5 flex-1 flex flex-col justify-between gap-2">
        <div>
          <div class="text-xs font-extrabold text-white line-clamp-1">${esc(item.name)}</div>
          <div class="text-[10px] text-slate-400 mt-0.5">${esc(item.color)} • ${esc(item.style)} • ${esc(item.season)}</div>
        </div>
        <div class="flex gap-1">
          <button data-laundry="${item.id}" class="flex-1 ${item.inLaundry ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-300'} hover:opacity-90 py-1 rounded-lg text-[10px] font-bold">
            ${item.inLaundry ? '✅ متوفر' : '🧺 غسيل'}
          </button>
          <button data-pin="${item.id}" title="إلهام بنترست لهذه القطعة" class="bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 px-2 py-1 rounded-lg text-[10px] font-bold">📌</button>
          <button data-edit="${item.id}" class="bg-slate-800 hover:bg-slate-700 text-slate-200 px-2 py-1 rounded-lg text-[10px] font-bold">✏️</button>
        </div>
      </div>
    </div>
  `).join('');

  grid.querySelectorAll('[data-laundry]').forEach(btn => {
    btn.onclick = async () => {
      const item = wardrobe.find(x => x.id === btn.dataset.laundry);
      if (!item) return;
      item.inLaundry = !item.inLaundry;
      await dbPut('items', item);
      renderWardrobe();
      populateAnchorSelect();
    };
  });

  grid.querySelectorAll('[data-pin]').forEach(btn => {
    btn.onclick = () => {
      const item = wardrobe.find(x => x.id === btn.dataset.pin);
      if (!item) return;
      const q = item.enQuery ? `${item.enQuery} outfit aesthetic 2026` : buildItemPinterestQuery(item);
      openPinterestSearch(q);
    };
  });

  grid.querySelectorAll('[data-edit]').forEach(btn => {
    btn.onclick = () => openEditModal(btn.dataset.edit);
  });
}

// ===== EDIT / DELETE ITEM MODAL =====
const editModal = document.getElementById('edit-modal');
function openEditModal(id) {
  const item = wardrobe.find(x => x.id === id);
  if (!item) return;
  document.getElementById('edit-id').value = item.id;
  document.getElementById('edit-name').value = item.name;
  document.getElementById('edit-category').value = item.category;
  document.getElementById('edit-color').value = item.color;
  document.getElementById('edit-style').value = item.style;
  document.getElementById('edit-season').value = item.season;
  editModal.classList.remove('hidden');
  editModal.classList.add('flex');
}
function closeEditModal() {
  editModal.classList.add('hidden');
  editModal.classList.remove('flex');
}
document.getElementById('close-edit').onclick = closeEditModal;
document.getElementById('save-edit').onclick = async () => {
  const id = document.getElementById('edit-id').value;
  const item = wardrobe.find(x => x.id === id);
  if (!item) return;
  item.name = document.getElementById('edit-name').value.trim() || item.name;
  item.category = document.getElementById('edit-category').value;
  item.color = document.getElementById('edit-color').value.trim();
  item.style = document.getElementById('edit-style').value.trim();
  item.season = document.getElementById('edit-season').value;
  await dbPut('items', item);
  renderWardrobe();
  populateAnchorSelect();
  closeEditModal();
};
document.getElementById('delete-item-btn').onclick = async () => {
  const id = document.getElementById('edit-id').value;
  if (!confirm('هل تريد حذف هذه القطعة من خزانتك؟')) return;
  await dbDelete('items', id);
  wardrobe = wardrobe.filter(x => x.id !== id);
  renderWardrobe();
  populateAnchorSelect();
  closeEditModal();
};

function populateAnchorSelect() {
  const sel = document.getElementById('sty-anchor');
  const prev = sel.value;
  const available = wardrobe.filter(x => !x.inLaundry);
  sel.innerHTML = '<option value="">-- بدون تحديد (اختار لي الأجمل) --</option>' +
    available.map(x => `<option value="${x.id}">[${esc(x.category)}] ${esc(x.name)} (${esc(x.color)})</option>`).join('');
  if (available.some(x => x.id === prev)) sel.value = prev;
}

// ===== STRICT OUTFIT SANITIZER =====
function isPulloverTop(item) {
  const txt = `${item.name || ''} ${item.details || ''}`.toLowerCase();
  const isOpenOuter = /(جاكيت|معطف|كوت|بليزر|كارديغان|سحاب|مفتوح|jacket|coat|blazer|cardigan|zip)/i.test(txt);
  if (isOpenOuter) return false;
  return item.category === 'علوي' || /(كنزة|كنزه|بلوفر|سويتر|هودي|تيشيرت|قميص|بولو|رقبة عالية|ياقة عالية|sweater|hoodie|turtleneck|shirt|tee)/i.test(txt);
}

function resolveIdsFromOutfit(o, numToId) {
  const rawList = [];
  if (Array.isArray(o.itemIds)) rawList.push(...o.itemIds);
  if (Array.isArray(o.itemNumbers)) rawList.push(...o.itemNumbers);

  return rawList.map(val => {
    const s = String(val).trim();
    if (wardrobe.some(x => x.id === s)) return s;
    const numMatch = s.match(/\d+/);
    if (numMatch && numToId[Number(numMatch[0])]) return numToId[Number(numMatch[0])];
    return null;
  }).filter(Boolean);
}

function sanitizeOutfitItemIds(ids, anchorId = '') {
  const uniqueIds = [...new Set(ids || [])];
  if (anchorId && uniqueIds.includes(anchorId)) {
    uniqueIds.sort((a, b) => (a === anchorId ? -1 : b === anchorId ? 1 : 0));
  }

  const kept = [];
  let hasTop = false;
  let hasOuter = false;
  let hasBottom = false;
  let hasShoe = false;

  for (const id of uniqueIds) {
    const item = wardrobe.find(x => x.id === id && !x.inLaundry);
    if (!item) continue;

    if (item.category === 'سفلي') {
      if (hasBottom) continue;
      hasBottom = true;
      kept.push(id);
    } else if (item.category === 'حذاء') {
      if (hasShoe) continue;
      hasShoe = true;
      kept.push(id);
    } else if (isPulloverTop(item)) {
      if (hasTop) continue;
      hasTop = true;
      kept.push(id);
    } else if (item.category === 'جاكيت') {
      if (hasOuter) continue;
      hasOuter = true;
      kept.push(id);
    } else {
      kept.push(id);
    }
  }
  return kept;
}

// ===== AI MODERN VISUAL STYLIST (LIVE TRENDS + COPY-STYLE + PINTEREST QUERIES) =====
document.getElementById('btn-generate-outfits').onclick = async () => {
  const available = wardrobe.filter(x => !x.inLaundry);
  if (available.length < 2) {
    alert('أضف قطعتين على الأقل (متوفرة وليست بالغسيل) في تبويب "خزانتي" أولاً!');
    switchTab('wardrobe');
    return;
  }

  const occasion = document.getElementById('sty-occasion').value;
  const weather = document.getElementById('sty-weather').value;
  const vibe = document.getElementById('sty-vibe').value;
  const anchorId = document.getElementById('sty-anchor').value;
  const note = document.getElementById('sty-note').value.trim();
  const useSearch = document.getElementById('sty-live-trends').checked;

  const statusEl = document.getElementById('stylist-status');
  const resultsEl = document.getElementById('outfits-results');
  statusEl.classList.remove('hidden');
  statusEl.textContent = useSearch
    ? '🌐 جاري البحث عن أحدث ترندات 2026 وفحص صور خزانتك...'
    : '👁️ جاري فحص صور خزانتك وتنسيق أجمل 3 أطقم عصرية...';
  resultsEl.innerHTML = '';

  const numToId = {};
  const legend = available.map((x, idx) => {
    const num = idx + 1;
    numToId[num] = x.id;
    const catLabel = isPulloverTop(x) ? 'علوي (قطعة واحدة فقط بالطقم)' : x.category;
    return `#${num} [id: ${x.id}] — ${x.name} | التصنيف: ${catLabel} | اللون: ${x.color} | الستايل: ${x.style} | الموسم: ${x.season}`;
  }).join('\n');

  const anchorNum = anchorId ? available.findIndex(x => x.id === anchorId) + 1 : 0;

  try {
    const collageSheets = await buildWardrobeCollages(available);
    const imagesToSend = inspoImageDataUrl ? [inspoImageDataUrl, ...collageSheets] : collageSheets;

    const inspoInstruction = inspoImageDataUrl
      ? `\nملاحظة هامة جداً حول الصور المرفقة:
- الصورة الأولى هي "صورة الإلهام المستهدفة" من بنترست/إنستغرام التي أعجبت المستخدم.
- الصور التي تليها هي لوحات خزانة المستخدم المرقّمة (#1، #2، #3...).
- مهمتك الأساسية: تقليد روح وألوان وتناسق صورة الإلهام بأقرب وأجمل شكل ممكن باستخدام قطع المستخدم الحقيقية فقط!`
      : '';

    const raw = await callAI({
      system: `أنت منسق أزياء رجالية عصري لعام 2026 (Modern Menswear Creative Director) متخصص في ستايلات Pinterest وInstagram الراقية (Old Money, Korean Minimalist, Clean Streetwear, Dark Aesthetic).

${skinToneRulesPrompt()}${inspoInstruction}

قواعد الموضة الحديثة الإلزامية (لا تعطِ تنسيقات أو نصائح قديمة أبداً):
1. اعتمد على أسرار التنسيق الحديثة: قاعدة الساندويتش بالألوان (Color Sandwiching)، تباين الخامات (صوف مع جينز أو قماش)، وتناسق القصّات والنسب (Proportions).
2. ممنوع منعاً باتاً النصائح القديمة والمستهلكة مثل "أدخل طرف الكنزة لإبراز الحزام" أو النصائح الإنشائية المملة! بدلاً منها، أعطِ لمسات عصرية حقيقية (مثل: إظهار طرف تيشيرت أبيض بسيط أسفل الكنزة أو عند الرقبة، ترك الجاكيت مفتوحاً، اختيار ساعة معدنية/جلدية، أو نوع ولون الحذاء المثالي الذي يكمل هذا الطقم).
3. كن صريحاً تماماً بالتقييم (لا تجامل وتعطي كل طقم 9/10). إذا كان الطقم بسيطاً جداً أعطه تقييمه الحقيقي (مثلاً 7.5 أو 8) واذكر في "elevation" لمسة واحدة صغيرة تحوّله إلى 9.5/10.
4. قواعد منطقية صارمة:
   - في كل طقم: قطعة علوية واحدة فقط (كنزة واحدة أو تيشيرت واحد أو هودي واحد أو قميص واحد). ممنوع جمع كنزتين أو تيشيرتين أو كنزة مع هودي أبداً!
   - جاكيت واحد مفتوح بحد أقصى (فقط إن وجد فعلاً بالقائمة)، وبنطلون واحد فقط، وحذاء واحد فقط (إن وجد).
   - في "reason" تحدث فقط عن القطع الموجودة فعلياً في "itemIds" ولا تدّعِ وجود حذاء أو جاكيت غير موجود فيها.
5. لكل طقم، اكتب "pinterestQuery": عبارة بحث إنكليزية احترافية قصيرة (5-8 كلمات) تناسب قطع هذا الطقم بالضبط حتى يرى المستخدم صوراً حقيقية له على Pinterest (مثال: "grey turtleneck dark blue jeans men aesthetic 2026").

أعد JSON فقط بهذا الشكل الدقيق بدون أي نص خارجه:
{
  "outfits": [
    {
      "title": "عنوان عصري جذاب للطقم بالعربية",
      "score": 8.8,
      "itemNumbers": [1, 4],
      "itemIds": ["id1", "id4"],
      "reason": "شرح بصري ذكي لتناسق الألوان والخامات مع البشرة الحنطاوية",
      "tip": "لمسة ستايل عصرية 2026 لطريقة اللبس والتنسيق",
      "elevation": "إضافة صغيرة (ساعة/حذاء/تيشيرت داخلي) ترفع الطقم لـ 10/10",
      "pinterestQuery": "english pinterest search query 2026"
    }
  ]
}`,
      text: `المناسبة: ${occasion}
الجو: ${weather}
الستايل المطلوب (Vibe): ${vibe}
${anchorNum ? `قطعة إلزامية في كل طقم: #${anchorNum} (id: ${anchorId})` : ''}
${note ? `ملاحظة المستخدم: ${note}` : ''}
${useSearch ? 'استعن بأحدث صيحات تنسيق الملابس الرجالية 2026 قبل اختيار الأطقم.' : ''}

دليل أرقام صور خزانة المستخدم:\n${legend}`,
      images: imagesToSend,
      jsonMode: true,
      useSearch
    });

    const data = parseJSONSafe(raw);
    const outfits = (Array.isArray(data.outfits) ? data.outfits : [])
      .map(o => {
        const resolved = resolveIdsFromOutfit(o, numToId);
        return { ...o, itemIds: sanitizeOutfitItemIds(resolved, anchorId) };
      })
      .filter(o => o.itemIds.length >= 2);

    lastGeneratedOutfits = outfits;
    statusEl.classList.add('hidden');

    if (!outfits.length) {
      resultsEl.innerHTML = '<div class="text-center text-xs text-slate-400 py-6">لم أتمكن من تكوين طقم متكامل، تأكد إن خزانتك تحتوي على قطعة علوية + بنطلون على الأقل.</div>';
      return;
    }

    resultsEl.innerHTML = outfits.map((o, idx) => renderOutfitCard(o, idx, false)).join('');
    bindOutfitActions(resultsEl);
  } catch (err) {
    statusEl.classList.add('hidden');
    resultsEl.innerHTML = `<div class="bg-rose-500/15 border border-rose-500/40 text-rose-300 rounded-2xl p-3 text-xs">⚠️ ${esc(err.message)}</div>`;
  }
};

function renderOutfitCard(o, idx, isFav) {
  const items = (o.itemIds || []).map(id => wardrobe.find(x => x.id === id)).filter(Boolean);
  const rankBadge = idx === 0 && !isFav ? '🥇 الخيار الأجمل' : (idx === 1 && !isFav ? '🥈 خيار ممتاز' : (idx === 2 && !isFav ? '🥉 خيار بديل' : '⭐ طقم محفوظ'));
  const pinQuery = o.pinterestQuery || items.map(it => it.enQuery || it.name).join(' ') + ' men outfit 2026';

  return `
    <article class="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
      <div class="flex items-start justify-between gap-2">
        <div>
          <span class="text-[10px] font-extrabold text-emerald-400 bg-emerald-500/15 px-2 py-0.5 rounded-lg">${rankBadge}</span>
          <h3 class="text-sm font-extrabold text-white mt-1">${esc(o.title)}</h3>
        </div>
        <div class="bg-amber-500/15 border border-amber-500/30 text-amber-300 font-black text-xs px-2.5 py-1 rounded-xl shrink-0">
          ${esc(o.score)} / 10
        </div>
      </div>

      <div class="grid grid-cols-3 sm:grid-cols-4 gap-2">
        ${items.map(it => `
          <div class="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden">
            <img src="${it.image}" class="w-full aspect-square object-cover" />
            <div class="p-1.5 text-[10px] font-bold text-slate-300 text-center truncate">${esc(it.name)}</div>
          </div>
        `).join('')}
      </div>

      <div class="bg-slate-950/70 border border-slate-800 rounded-xl p-3 space-y-1.5 text-xs leading-relaxed">
        <p class="text-slate-200"><strong class="text-emerald-400">ليش يليق؟</strong> ${esc(o.reason)}</p>
        ${o.tip ? `<p class="text-cyan-300"><strong>🔥 لمسة 2026:</strong> ${esc(o.tip)}</p>` : ''}
        ${o.elevation ? `<p class="text-amber-300"><strong>⚡ كيف ترفعه لـ 10/10؟</strong> ${esc(o.elevation)}</p>` : ''}
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <button data-pin-query="${esc(pinQuery)}" class="bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 px-3 py-1.5 rounded-xl text-[11px] font-extrabold">
          📌 شوفها على بنترست
        </button>
        ${isFav
          ? `<button data-remove-fav="${o.id}" class="bg-slate-800 hover:bg-slate-700 text-rose-300 px-3 py-1.5 rounded-xl text-[11px] font-bold">🗑️ إزالة</button>`
          : `<button data-save-fav="${idx}" class="bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 px-3 py-1.5 rounded-xl text-[11px] font-extrabold">⭐ حفظ بالمفضلة</button>`
        }
      </div>
    </article>
  `;
}

function bindOutfitActions(container) {
  container.querySelectorAll('[data-pin-query]').forEach(btn => {
    btn.onclick = () => openPinterestSearch(btn.dataset.pinQuery);
  });

  container.querySelectorAll('[data-save-fav]').forEach(btn => {
    btn.onclick = async () => {
      const o = lastGeneratedOutfits[Number(btn.dataset.saveFav)];
      if (!o) return;
      const fav = { ...o, id: uid(), savedAt: Date.now() };
      await dbPut('favorites', fav);
      favorites.unshift(fav);
      renderFavorites();
      btn.textContent = '✅ تم الحفظ';
      btn.disabled = true;
    };
  });

  container.querySelectorAll('[data-remove-fav]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.removeFav;
      await dbDelete('favorites', id);
      favorites = favorites.filter(x => x.id !== id);
      renderFavorites();
    };
  });
}

function renderFavorites() {
  document.getElementById('fav-count').textContent = `${favorites.length} طقم`;
  const list = document.getElementById('favorites-list');
  if (!favorites.length) {
    list.innerHTML = '<div class="text-center py-10 text-xs text-slate-500 bg-slate-900/50 border border-slate-800 rounded-2xl">لم تحفظ أي طقم في المفضلة بعد.</div>';
    return;
  }
  list.innerHTML = favorites.map((f, i) => renderOutfitCard(f, i, true)).join('');
  bindOutfitActions(list);
}

// ===== WARDROBE GAP ANALYSIS (WITH SKIN TONE & 2026 TRENDS) =====
document.getElementById('btn-gap-analysis').onclick = async () => {
  if (wardrobe.length < 3) {
    alert('أضف 3 قطع على الأقل في خزانتك أولاً حتى يقدر يحلل النواقص بدقة.');
    return;
  }
  const box = document.getElementById('gap-result');
  box.classList.remove('hidden');
  box.innerHTML = '<div class="text-xs font-bold text-amber-300 animate-pulse">🛒 جاري فحص صور خزانتك واقتراح أهم القطع الناقصة لبشرتك الحنطاوية...</div>';

  const summary = wardrobe.map((x, i) => `#${i + 1} ${x.category}: ${x.name} (${x.color}، ${x.style}، ${x.season})`).join('\n');
  try {
    const collageSheets = await buildWardrobeCollages(wardrobe);
    const reply = await callAI({
      system: `أنت خبير أزياء رجالية عصرية 2026.
${skinToneRulesPrompt()}
انظر لصور ملابس المستخدم وقائمتها واقترح عليه بالضبط 4 قطع أساسية عصرية ناقصة في خزانته (بألوان تليق بالبشرة الحنطاوية) لو اشتراها راح ترفع مستوى أطقم خزانته بشكل ضخم وتفتح له تنسيقات حديثة. اكتب الرد بنقاط عربية واضحة ومختصرة.`,
      text: `هذه ملابسي الحالية:\n${summary}`,
      images: collageSheets,
      jsonMode: false
    });
    box.innerHTML = `
      <div class="flex items-center justify-between">
        <h3 class="text-xs font-extrabold text-amber-400">🛒 أهم القطع الناقصة في خزانتك:</h3>
        <button onclick="document.getElementById('gap-result').classList.add('hidden')" class="text-slate-400 text-sm font-bold">✕</button>
      </div>
      <div class="text-xs leading-relaxed whitespace-pre-wrap text-slate-200">${esc(reply)}</div>
    `;
  } catch (err) {
    box.innerHTML = `<div class="text-xs text-rose-300">⚠️ ${esc(err.message)}</div>`;
  }
};

// ===== RATE MY FIT (HONEST + SKIN TONE AWARE) =====
document.getElementById('rate-upload').onchange = async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  rateImageDataUrl = await compressImageFile(file, 900, 0.82);
  document.getElementById('rate-preview-img').src = rateImageDataUrl;
  document.getElementById('rate-preview-wrap').classList.remove('hidden');
  document.getElementById('btn-rate-fit').disabled = false;
  document.getElementById('rate-result').classList.add('hidden');
};

document.getElementById('btn-rate-fit').onclick = async () => {
  if (!rateImageDataUrl) return;
  const occasion = document.getElementById('rate-occasion').value;
  const statusEl = document.getElementById('rate-status');
  const resEl = document.getElementById('rate-result');

  statusEl.classList.remove('hidden');
  statusEl.textContent = '🪞 جاري فحص تناسق الألوان مع بشرتك الحنطاوية وتقييم الطقم بصراحة...';
  resEl.classList.add('hidden');

  try {
    const raw = await callAI({
      system: `أنت خبير أزياء رجالية عصري (2026) صريح جداً ولا تجامل.
${skinToneRulesPrompt()}
قيّم طقم الملابس في الصورة بالنسبة للمناسبة المحددة وتناسقه مع البشرة الحنطاوية، وتجنّب النصائح القديمة. أعد JSON فقط:
{
  "score": 8.0,
  "verdict": "حكم صريح ومختصر بجملة واحدة",
  "pros": ["نقطة قوة 1", "نقطة قوة 2"],
  "improvements": ["تعديل عصري عملي 1", "تعديل عصري عملي 2"]
}`,
      text: `قيّم هذا اللبس بصراحة لمناسبة: ${occasion}`,
      images: [rateImageDataUrl],
      jsonMode: true
    });
    const d = parseJSONSafe(raw);
    statusEl.classList.add('hidden');
    resEl.classList.remove('hidden');
    resEl.innerHTML = `
      <div class="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <div class="text-[11px] text-slate-400 font-bold">التقييم الصريح</div>
          <div class="text-sm font-extrabold text-white mt-0.5">${esc(d.verdict)}</div>
        </div>
        <div class="bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 font-black text-lg px-3.5 py-1.5 rounded-2xl shrink-0">
          ${esc(d.score)}/10
        </div>
      </div>
      <div class="space-y-1.5 text-xs">
        <div class="font-extrabold text-emerald-400">✅ نقاط القوة:</div>
        <ul class="list-disc pr-5 space-y-1 text-slate-200">${(d.pros || []).map(p => `<li>${esc(p)}</li>`).join('')}</ul>
      </div>
      <div class="space-y-1.5 text-xs">
        <div class="font-extrabold text-amber-400">⚡ كيف تخليه أجمل وأكثر عصرية؟</div>
        <ul class="list-disc pr-5 space-y-1 text-slate-200">${(d.improvements || []).map(p => `<li>${esc(p)}</li>`).join('')}</ul>
      </div>
    `;
  } catch (err) {
    statusEl.classList.add('hidden');
    resEl.classList.remove('hidden');
    resEl.innerHTML = `<div class="text-xs text-rose-300">⚠️ ${esc(err.message)}</div>`;
  }
};

// ===== INIT =====
async function reloadAllData() {
  wardrobe = (await dbGetAll('items')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  favorites = (await dbGetAll('favorites')).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  renderWardrobe();
  populateAnchorSelect();
  renderFavorites();
}

reloadAllData();
