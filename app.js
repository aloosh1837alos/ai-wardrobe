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
    return { apiKey: '', model: 'google/gemini-2.5-flash', ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { apiKey: '', model: 'google/gemini-2.5-flash' };
  }
})();

let wardrobe = [];
let favorites = [];
let currentFilter = 'الكل';
let rateImageDataUrl = '';
let lastGeneratedOutfits = [];

function esc(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function uid() {
  return 'w_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

// ===== IMAGE COMPRESSION =====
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

// ===== DUAL API CALL (OPENROUTER & DIRECT GEMINI) =====
async function callAI({ system, text, images = [], jsonMode = false }) {
  const apiKey = (settings.apiKey || '').trim();
  if (!apiKey) {
    openSettings();
    throw new Error('يرجى إدخال مفتاح API من الإعدادات أولاً.');
  }

  const rawModel = (settings.model || 'google/gemini-2.5-flash').trim();

  // 1) Direct Gemini API
  if (!apiKey.startsWith('sk-or-')) {
    let geminiModel = rawModel.replace(/^models\//i, '').replace(/^google\//i, '').replace(/\s+/g, '-').toLowerCase();
    if (geminiModel.includes('/')) geminiModel = 'gemini-2.5-flash';

    const parts = [{ text }];
    images.forEach(dataUrl => {
      const m = dataUrl.match(/^data:(.*?);base64,(.*)$/);
      if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    });

    const payload = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }]
    };
    if (jsonMode) payload.generationConfig = { responseMimeType: 'application/json' };

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || 'خطأ من Gemini API');
    return data?.candidates?.[0]?.content?.parts?.map(p => p.text).join('').trim() || '';
  }

  // 2) OpenRouter API
  const content = [{ type: 'text', text }];
  images.forEach(dataUrl => content.push({ type: 'image_url', image_url: { url: dataUrl } }));

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: rawModel,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content }
      ]
    })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || 'خطأ من OpenRouter');
  return data?.choices?.[0]?.message?.content?.trim() || '';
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

// ===== SETTINGS MODAL & BACKUP =====
const settingsModal = document.getElementById('settings-modal');
function openSettings() {
  document.getElementById('set-apikey').value = settings.apiKey || '';
  document.getElementById('set-model').value = settings.model || 'google/gemini-2.5-flash';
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
  settings.model = document.getElementById('set-model').value.trim() || 'google/gemini-2.5-flash';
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
  "name": "اسم قصير وواضح بالعربية (مثلاً: تيشيرت أبيض أوفرسايز، كنزة سوداء برقبة عالية، بنطلون جينز أسود، حذاء رياضي أبيض)",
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
        <div class="flex gap-1.5">
          <button data-laundry="${item.id}" class="flex-1 ${item.inLaundry ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-300'} hover:opacity-90 py-1 rounded-lg text-[10px] font-bold">
            ${item.inLaundry ? '✅ متوفر' : '🧺 غسيل'}
          </button>
          <button data-edit="${item.id}" class="bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1 rounded-lg text-[10px] font-bold">✏️</button>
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
  sel.innerHTML = '<option value="">-- بدون تحديد (اختار لي الأجمل من كل الخزانة) --</option>' +
    available.map(x => `<option value="${x.id}">[${esc(x.category)}] ${esc(x.name)} (${esc(x.color)})</option>`).join('');
  if (available.some(x => x.id === prev)) sel.value = prev;
}

// ===== STRICT OUTFIT SANITIZER (NEVER ALLOW 2 TOPS / 2 SWEATERS / 2 PANTS / 2 SHOES) =====
function isPulloverTop(item) {
  const txt = `${item.name || ''} ${item.details || ''}`.toLowerCase();
  const isOpenOuter = /(جاكيت|معطف|كوت|بليزر|كارديغان|سحاب|مفتوح|jacket|coat|blazer|cardigan|zip)/i.test(txt);
  if (isOpenOuter) return false;
  return item.category === 'علوي' || /(كنزة|كنزه|بلوفر|سويتر|هودي|تيشيرت|قميص|بولو|رقبة عالية|ياقة عالية|sweater|hoodie|turtleneck|shirt|tee)/i.test(txt);
}

function sanitizeOutfitItemIds(ids, anchorId = '') {
  const uniqueIds = [...new Set(ids || [])];
  // Put anchor first so it is never dropped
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
      if (hasTop) continue; // Strictly max 1 top/sweater/hoodie!
      hasTop = true;
      kept.push(id);
    } else if (item.category === 'جاكيت') {
      if (hasOuter) continue; // Strictly max 1 open jacket/coat
      hasOuter = true;
      kept.push(id);
    } else {
      // إكسسوار
      kept.push(id);
    }
  }
  return kept;
}

// ===== AI OUTFIT GENERATOR (TOP 3 OUTFITS) =====
document.getElementById('btn-generate-outfits').onclick = async () => {
  const available = wardrobe.filter(x => !x.inLaundry);
  if (available.length < 2) {
    alert('أضف قطعتين على الأقل (متوفرة وليست بالغسيل) في تبويب "خزانتي" أولاً!');
    switchTab('wardrobe');
    return;
  }

  const occasion = document.getElementById('sty-occasion').value;
  const weather = document.getElementById('sty-weather').value;
  const anchorId = document.getElementById('sty-anchor').value;
  const note = document.getElementById('sty-note').value.trim();

  const statusEl = document.getElementById('stylist-status');
  const resultsEl = document.getElementById('outfits-results');
  statusEl.classList.remove('hidden');
  statusEl.textContent = '🪄 جاري تحليل الألوان والقصّات لاختيار أجمل 3 أطقم لك...';
  resultsEl.innerHTML = '';

  const inventoryText = available.map(x => ({
    id: x.id,
    name: x.name,
    category: isPulloverTop(x) ? 'علوي (قطعة واحدة فقط بالطقم)' : x.category,
    color: x.color,
    style: x.style,
    season: x.season,
    details: x.details
  }));

  try {
    const raw = await callAI({
      system: `أنت منسق أزياء رجالية محترف (Personal Stylist).
مهمتك: اختيار أفضل 3 تنسيقات (أطقم) واقعية ومختلفة من قائمة الملابس المتوفرة لدى المستخدم فقط.
أعد JSON فقط بهذا الشكل الدقيق:
{
  "outfits": [
    {
      "title": "عنوان جذاب للطقم بالعربية",
      "score": 9.5,
      "itemIds": ["id1", "id2"],
      "reason": "شرح مختصر ومفيد ليش هذه القطع المختارة فقط تليق مع بعضها",
      "tip": "نصيحة سريعة لطريقة اللبس"
    }
  ]
}

قواعد منطقية صارمة جداً (ممنوع كسرها أبداً):
1. في كل طقم: اختر قطعة علوية واحدة فقط (تيشيرت واحد أو كنزة واحدة أو هودي واحد أو قميص واحد). يمنع منعاً باتاً وضع كنزتين أو تيشيرتين أو كنزة مع هودي في نفس الطقم!
2. لا تضف طبقة خارجية (جاكيت/معطف/بليزر) إلا إذا كانت قطعة مفتوحة من الأمام وموجودة فعلاً في القائمة، وبحد أقصى جاكيت واحد.
3. اختر بنطلون/شورت واحد فقط (سفلي)، وحذاء واحد فقط (إن وجد في القائمة).
4. في خانة "reason" (ليش يليق؟) تحدث فقط عن القطع الموجودة داخل "itemIds" لهذا الطقم ولا تذكر أبداً حذاءً أو جاكيتاً أو قطعة غير موجودة في "itemIds"!
5. استخدم فقط الـ id الموجودة في القائمة المعطاة، ورتب الأطقم من الأجمل إلى الأقل.`,
      text: `المناسبة: ${occasion}
الجو: ${weather}
${anchorId ? `قطعة إلزامية يجب أن تكون في كل طقم: ${anchorId}` : ''}
${note ? `ملاحظة المستخدم: ${note}` : ''}
قائمة الملابس المتوفرة:\n${JSON.stringify(inventoryText)}`,
      jsonMode: true
    });

    const data = parseJSONSafe(raw);
    const outfits = (Array.isArray(data.outfits) ? data.outfits : [])
      .map(o => ({ ...o, itemIds: sanitizeOutfitItemIds(o.itemIds, anchorId) }))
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
        ${o.tip ? `<p class="text-cyan-300"><strong>💡 نصيحة:</strong> ${esc(o.tip)}</p>` : ''}
      </div>

      <div class="flex justify-end">
        ${isFav
          ? `<button data-remove-fav="${o.id}" class="bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 px-3 py-1.5 rounded-xl text-[11px] font-bold">🗑️ إزالة من المفضلة</button>`
          : `<button data-save-fav="${idx}" class="bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 px-3 py-1.5 rounded-xl text-[11px] font-extrabold">⭐ حفظ بالمفضلة</button>`
        }
      </div>
    </article>
  `;
}

function bindOutfitActions(container) {
  container.querySelectorAll('[data-save-fav]').forEach(btn => {
    btn.onclick = async () => {
      const o = lastGeneratedOutfits[Number(btn.dataset.saveFav)];
      if (!o) return;
      const fav = { ...o, id: uid(), savedAt: Date.now() };
      await dbPut('favorites', fav);
      favorites.unshift(fav);
      renderFavorites();
      btn.textContent = '✅ تم الحفظ بالمفضلة';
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

// ===== WARDROBE GAP ANALYSIS (WHAT'S MISSING?) =====
document.getElementById('btn-gap-analysis').onclick = async () => {
  if (wardrobe.length < 3) {
    alert('أضف 3 قطع على الأقل في خزانتك أولاً حتى يقدر يحلل النواقص بدقة.');
    return;
  }
  const box = document.getElementById('gap-result');
  box.classList.remove('hidden');
  box.innerHTML = '<div class="text-xs font-bold text-amber-300 animate-pulse">🛒 جاري فحص خزانتك واقتراح أهم القطع الناقصة...</div>';

  const summary = wardrobe.map(x => `${x.category}: ${x.name} (${x.color}، ${x.style}، ${x.season})`).join('\n');
  try {
    const reply = await callAI({
      system: 'أنت خبير أزياء رجالية. حلل قائمة ملابس المستخدم واقترح عليه بالضبط 4 قطع أساسية ناقصة في خزانته (مع اللون المقترح) لو اشتراها راح تفتح له أكبر عدد من التنسيقات الجديدة مع ملابسه الحالية. اكتب الرد بنقاط عربية واضحة ومختصرة.',
      text: `هذه ملابسي الحالية:\n${summary}`,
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

// ===== RATE MY FIT (MIRROR PHOTO) =====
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
  statusEl.textContent = '🪞 جاري فحص تناسق الألوان والقصة وتقييم الطقم...';
  resEl.classList.add('hidden');

  try {
    const raw = await callAI({
      system: `أنت خبير أزياء رجالية صريح ومشجع. قيّم طقم الملابس في الصورة بالنسبة للمناسبة المحددة وأعد JSON فقط:
{
  "score": 8.5,
  "verdict": "حكم سريع بجملة واحدة",
  "pros": ["نقطة قوة 1", "نقطة قوة 2"],
  "improvements": ["اقتراح تحسين عملي 1", "اقتراح تحسين عملي 2"]
}`,
      text: `قيّم هذا اللبس لمناسبة: ${occasion}`,
      images: [rateImageDataUrl],
      jsonMode: true
    });
    const d = parseJSONSafe(raw);
    statusEl.classList.add('hidden');
    resEl.classList.remove('hidden');
    resEl.innerHTML = `
      <div class="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <div class="text-[11px] text-slate-400 font-bold">التقييم النهائي</div>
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
        <div class="font-extrabold text-amber-400">💡 كيف تخليه أجمل؟</div>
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
