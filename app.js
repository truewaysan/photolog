/* app.js — 自己探求フォトログ 画面ロジック
 * 役割: 取り込み → 1枚ずつコメント付け → 一覧 → エクスポート の画面制御。
 * データの読み書きはすべて Store(store.js / IndexedDB)経由。
 */
(function () {
  'use strict';

  // ---- ショートカット ----
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const pad = (n) => String(n).padStart(2, '0');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function todayKey() { return Store.dateKey(Date.now()); }
  function yesterdayKey() { return Store.dateKey(Date.now() - 86400000); }
  function dateLabel(dk) {
    if (dk === todayKey()) return '今日';
    if (dk === yesterdayKey()) return '昨日';
    const [y, m, d] = dk.split('-').map(Number);
    const wd = ['日', '月', '火', '水', '木', '金', '土'][new Date(y, m - 1, d).getDay()];
    return `${y}/${m}/${d}(${wd})`;
  }
  function timeLabel(iso) {
    const d = new Date(iso);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  // 表示用に作った objectURL を覚えておき、画面を離れるとき revoke する
  const liveURLs = new Set();
  function makeURL(blob) { const u = Store.objectURL(blob); liveURLs.add(u); return u; }
  function releaseURLs() { liveURLs.forEach((u) => Store.revokeURL(u)); liveURLs.clear(); }

  // ===================================================================
  // ナビゲーション
  // ===================================================================
  function nav(name) {
    // きろく画面を離れるときはサムネイルURLを解放
    if ($('.view.active') && $('.view.active').id === 'view-records' && name !== 'records') {
      releaseURLs();
    }
    $$('.view').forEach((v) => v.classList.remove('active'));
    $('#view-' + name).classList.add('active');
    $$('.nav button').forEach((b) => b.classList.toggle('on', b.dataset.nav === name));
    window.scrollTo(0, 0);
    if (name === 'records') renderRecords();
    if (name === 'import') updateImportStatus();
    if (name === 'memo') resetMemoForm();
  }

  // ===================================================================
  // 取り込み
  // ===================================================================
  async function updateImportStatus() {
    try {
      const n = await Store.count();
      $('#importStatus').textContent = n ? `これまでに ${n} 件を記録しています。` : '';
    } catch (e) { /* ignore */ }
  }

  // コメント付け対象の作業キュー（今回取り込んだレコードの並び）
  let queue = [];      // [{ id, url }]
  let qIndex = 0;

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    showToast(`${files.length}枚を取り込み中…`);
    const added = [];
    for (const f of files) {
      try {
        const rec = await Store.addPhoto(f);
        added.push(rec);
      } catch (e) {
        console.warn('取り込み失敗', e);
      }
    }
    if (!added.length) { showToast('取り込めませんでした'); return; }
    // 撮影/選択順（古い順）にコメントを付けたいので created_at 昇順
    added.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    queue = added.map((r) => ({ id: r.id, blob: r.photo }));
    qIndex = 0;
    startComment();
  }

  // ===================================================================
  // コメント付け（コア体験）
  // ===================================================================
  function startComment() {
    if (!queue.length) { nav('import'); return; }
    qIndex = 0;
    nav('comment');
    showCurrent();
  }

  function showCurrent() {
    const item = queue[qIndex];
    if (!item) { finishComment(); return; }
    const img = $('#commentPhoto');
    // 直前のURLを解放
    if (img.dataset.url) Store.revokeURL(img.dataset.url);
    const url = Store.objectURL(item.blob);
    img.dataset.url = url;
    img.src = url;
    $('#commentProgress').textContent = `${qIndex + 1}/${queue.length}`;
    $('#commentPrev').disabled = qIndex === 0;
    // 保存済みのコメントがあれば復元
    $('#commentInput').value = item.comment || '';
    // 最終枚は「保存して次へ」→「保存して完了」に
    $('#commentNext').textContent = qIndex === queue.length - 1 ? '保存して完了 ✓' : '保存して次へ →';
  }

  async function saveCurrentComment() {
    const item = queue[qIndex];
    if (!item) return;
    const text = $('#commentInput').value.trim();
    item.comment = text;
    try { await Store.updateComment(item.id, text); }
    catch (e) { console.warn('コメント保存失敗', e); }
  }

  async function commentNext() {
    await saveCurrentComment();
    if (qIndex < queue.length - 1) { qIndex++; showCurrent(); }
    else finishComment();
  }
  function commentPrev() {
    // 現在の入力は保存してから戻る（テンポ重視・取りこぼし防止）
    saveCurrentComment();
    if (qIndex > 0) { qIndex--; showCurrent(); }
  }
  function commentSkip() {
    // コメントを保存せず次へ（写真自体は取り込み済み）
    if (qIndex < queue.length - 1) { qIndex++; showCurrent(); }
    else finishComment();
  }

  function finishComment() {
    const img = $('#commentPhoto');
    if (img.dataset.url) { Store.revokeURL(img.dataset.url); img.dataset.url = ''; }
    const n = queue.length;
    const withComment = queue.filter((q) => (q.comment || '').length).length;
    $('#doneSummary').textContent = `${n}枚を記録しました（コメントあり ${withComment}枚）。`;
    queue = [];
    nav('done');
  }

  function quitComment() {
    // 途中でやめる：現在の入力だけ保存して取り込み画面へ
    saveCurrentComment();
    const img = $('#commentPhoto');
    if (img.dataset.url) { Store.revokeURL(img.dataset.url); img.dataset.url = ''; }
    queue = [];
    nav('import');
  }

  // ===================================================================
  // 気づきメモ（写真なしエントリ）
  // ===================================================================
  let memoLocation = null;   // { lat, lng } | null

  function resetMemoForm() {
    $('#memoInput').value = '';
    $('#memoSituationFree').value = '';
    $('#memoPlace').value = '';
    $('#memoGeoStatus').textContent = '';
    memoLocation = null;
    $$('#memoSituation .chip').forEach((c) => c.classList.remove('on'));
    setTimeout(() => $('#memoInput').focus(), 60);
  }

  function pickSituationChip(btn) {
    const wasOn = btn.classList.contains('on');
    $$('#memoSituation .chip').forEach((c) => c.classList.remove('on'));
    if (!wasOn) btn.classList.add('on');
  }

  function currentSituation() {
    const free = $('#memoSituationFree').value.trim();
    if (free) return free;
    const on = $('#memoSituation .chip.on');
    return on ? on.dataset.sit : '';
  }

  function fetchLocation() {
    if (!('geolocation' in navigator)) {
      $('#memoGeoStatus').textContent = 'この端末は位置情報に対応していません。';
      return;
    }
    $('#memoGeoStatus').textContent = '現在地を取得中…';
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        memoLocation = {
          lat: +pos.coords.latitude.toFixed(6),
          lng: +pos.coords.longitude.toFixed(6),
        };
        $('#memoGeoStatus').textContent = `📍 位置を添付：${memoLocation.lat}, ${memoLocation.lng}`;
      },
      (err) => {
        // 失敗してもエラーにせずスキップ（任意機能）
        memoLocation = null;
        $('#memoGeoStatus').textContent = '位置情報は取得できませんでした（なしで記録できます）。';
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  }

  async function saveMemo() {
    const comment = $('#memoInput').value.trim();
    if (!comment) { showToast('メモを入力してください'); $('#memoInput').focus(); return; }
    try {
      await Store.addMemo({
        comment,
        situation: currentSituation(),
        place: $('#memoPlace').value.trim(),
        location: memoLocation,
      });
      showToast('気づきメモを記録しました');
      updateImportStatus();
      nav('records');
    } catch (e) {
      console.warn('メモ保存失敗', e);
      showToast('保存に失敗しました');
    }
  }

  // ===================================================================
  // 読書ノート（type: 'book'）
  // ===================================================================
  // 表紙は「同じ本にもう1件」で引き継ぐため、縮小済みBlobをフォーム状態に保持
  let bookCoverBlob = null;
  let bookCoverURL = null;

  function resetBookForm(keep) {
    // keep=true のとき タイトル/著者/表紙 を維持（同じ本にもう1件）
    if (!keep) {
      $('#bookTitle').value = '';
      $('#bookAuthor').value = '';
      clearBookCover();
    }
    $('#bookPage').value = '';
    $('#bookQuote').value = '';
    $('#bookComment').value = '';
    $$('#bookReaction .chip').forEach((c) => c.classList.remove('on'));
  }

  function clearBookCover() {
    bookCoverBlob = null;
    if (bookCoverURL) { Store.revokeURL(bookCoverURL); bookCoverURL = null; }
    $('#bookCoverThumb').innerHTML = '<span class="book-cover-ph">📷</span>';
    $('#bookCoverStatus').textContent = '表紙写真は任意です。';
  }

  async function setBookCover(file) {
    if (!file || !file.type.startsWith('image/')) return;
    $('#bookCoverStatus').textContent = '表紙を処理中…';
    try {
      // store.js の縮小処理を通す（addPhotoは保存までするので、ここは shrink 相当のためBlob化して持つ）
      const blob = await Store.shrinkImage(file);
      bookCoverBlob = blob;
      if (bookCoverURL) Store.revokeURL(bookCoverURL);
      bookCoverURL = Store.objectURL(blob);
      $('#bookCoverThumb').innerHTML = `<img src="${bookCoverURL}" alt="表紙" />`;
      $('#bookCoverStatus').textContent = '表紙を添付しました。';
    } catch (e) {
      console.warn('表紙処理失敗', e);
      $('#bookCoverStatus').textContent = '表紙を読み込めませんでした。';
    }
  }

  function currentReaction() {
    const on = $('#bookReaction .chip.on');
    return on ? on.dataset.rec : '';
  }

  async function saveBook(keepForNext) {
    const title = $('#bookTitle').value.trim();
    const quote = $('#bookQuote').value.trim();
    const comment = $('#bookComment').value.trim();
    // タイトルも引用もコメントも表紙も無いなら空記録を防ぐ
    if (!title && !quote && !comment && !bookCoverBlob) {
      showToast('タイトルか引用・コメント、または表紙を入れてください');
      return;
    }
    try {
      await Store.addBook({
        comment,
        coverBlob: bookCoverBlob,
        book: {
          title,
          author: $('#bookAuthor').value.trim(),
          page: $('#bookPage').value.trim(),
          quote,
          reaction: currentReaction(),
        },
      });
      updateImportStatus();
      if (keepForNext) {
        // タイトル・著者・表紙は残して、引用/反応/コメントだけクリア
        resetBookForm(true);
        showToast('記録しました。同じ本の続きをどうぞ');
        setTimeout(() => $('#bookQuote').focus(), 60);
      } else {
        resetBookForm(false);
        showToast('読書ノートを記録しました');
        nav('records');
      }
    } catch (e) {
      console.warn('読書ノート保存失敗', e);
      showToast('保存に失敗しました');
    }
  }

  function quitBook() {
    resetBookForm(false);
    nav('import');
  }

  // ===================================================================
  // きろく（一覧・日付ごと）
  // ===================================================================
  async function renderRecords() {
    releaseURLs();
    const all = await Store.getAll();
    $('#recordsCount').textContent = all.length ? `${all.length}件` : '';
    const box = $('#recordsList');
    if (!all.length) {
      box.innerHTML = `<div class="empty">まだ記録がありません。<br>「取り込み」から写真を追加してください 📷</div>`;
      return;
    }
    // 日付ごとにグループ化（新しい日付が上）
    const groups = new Map();
    all.forEach((r) => {
      if (!groups.has(r.date)) groups.set(r.date, []);
      groups.get(r.date).push(r);
    });
    let html = '';
    for (const [dk, recs] of groups) {
      html += `<div class="day-head">${esc(dateLabel(dk))} <span class="day-count">${recs.length}件</span></div>`;
      html += '<div class="rec-grid">';
      recs.forEach((r) => {
        const type = r.type || (r.photo ? 'photo' : 'memo');
        // サムネイル
        let thumb;
        if (r.photo) {
          thumb = `<div class="rec-thumb"><img src="${makeURL(r.photo)}" alt="記録写真" loading="lazy" /></div>`;
        } else if (type === 'book') {
          thumb = `<div class="rec-thumb book"><span class="memo-ico">📖</span></div>`;
        } else {
          thumb = `<div class="rec-thumb memo"><span class="memo-ico">✏️</span></div>`;
        }
        // 本文（bookは タイトル→引用冒頭、それ以外は comment）
        let bodyMain, sub;
        if (type === 'book') {
          const b = r.book || {};
          const titleLine = b.title || (r.photo ? '（表紙のみ・タイトル未入力）' : '（タイトル未入力）');
          bodyMain = `<div class="rec-title-line">📖 ${esc(titleLine)}</div>` +
            (b.quote ? `<div class="rec-quote">「${esc(b.quote)}」</div>` : '') +
            (r.comment ? `<div class="rec-comment">${esc(r.comment)}</div>` : '');
          const subBits = [];
          if (b.author) subBits.push(esc(b.author));
          if (b.page) subBits.push(esc(b.page));
          if (b.reaction) subBits.push(`<span class="rec-chip">${esc(b.reaction)}</span>`);
          sub = subBits.join(' ・ ');
        } else {
          bodyMain = `<div class="rec-comment">${r.comment ? esc(r.comment) : '<span class="no-comment">（コメントなし）</span>'}</div>`;
          const meta = [r.situation, r.place].filter(Boolean).map(esc).join(' ・ ');
          sub = meta + (r.location ? (meta ? ' 📍' : '📍') : '');
        }
        html += `<div class="rec-card" data-id="${esc(r.id)}">
          ${thumb}
          <div class="rec-body">
            ${bodyMain}
            ${sub ? `<div class="rec-sub">${sub}</div>` : ''}
          </div>
          <div class="rec-time">${esc(timeLabel(r.created_at))}</div>
        </div>`;
      });
      html += '</div>';
    }
    box.innerHTML = html;
  }

  // ===================================================================
  // 拡大表示 / 編集 / 削除
  // ===================================================================
  let viewerId = null;
  let viewerURL = null;

  async function openViewer(id) {
    const rec = await Store.get(id);
    if (!rec) return;
    viewerId = id;
    if (viewerURL) { Store.revokeURL(viewerURL); viewerURL = null; }
    const img = $('#viewerPhoto');
    if (rec.photo) {
      viewerURL = Store.objectURL(rec.photo);
      img.src = viewerURL;
      img.hidden = false;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
    }
    $('#viewerComment').value = rec.comment || '';
    const type = rec.type || (rec.photo ? 'photo' : 'memo');
    const bits = [];
    if (type === 'book') {
      const b = rec.book || {};
      bits.push('📖 読書ノート');
      if (b.title) bits.push(b.title);
      if (b.author) bits.push(b.author);
      if (b.page) bits.push(b.page);
      if (b.reaction) bits.push(b.reaction);
      bits.push(`${dateLabel(rec.date)} ${timeLabel(rec.created_at)}`);
      // 引用を編集欄の上に併記（quoteはbook専用フィールドなのでメタに出す）
      if (b.quote) bits.unshift(`「${b.quote}」`);
    } else {
      bits.push(`${dateLabel(rec.date)} ${timeLabel(rec.created_at)}`);
      if (type === 'memo' || !rec.photo) bits.unshift('✏️ 気づきメモ');
      if (rec.situation) bits.push(rec.situation);
      if (rec.place) bits.push(rec.place);
      if (rec.location) bits.push(`📍 ${rec.location.lat}, ${rec.location.lng}`);
    }
    $('#viewerMeta').textContent = bits.join(' ・ ');
    $('#viewer').classList.add('open');
  }
  function closeViewer() {
    $('#viewer').classList.remove('open');
    if (viewerURL) { Store.revokeURL(viewerURL); viewerURL = null; }
    viewerId = null;
  }
  async function saveViewer() {
    if (!viewerId) return;
    await Store.updateComment(viewerId, $('#viewerComment').value.trim());
    closeViewer();
    renderRecords();
    showToast('保存しました');
  }
  async function deleteViewer() {
    if (!viewerId) return;
    if (!confirm('この記録を削除します。よろしいですか？')) return;
    await Store.remove(viewerId);
    closeViewer();
    renderRecords();
    updateImportStatus();
    showToast('削除しました');
  }

  // ===================================================================
  // エクスポート / インポート / リセット
  // ===================================================================
  async function exportData() {
    showToast('書き出し中…');
    try {
      const data = await Store.exportAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `photolog-${todayKey()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`${data.length}件を書き出しました`);
    } catch (e) {
      console.warn('export失敗', e);
      showToast('書き出しに失敗しました');
    }
  }

  function importData(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const arr = JSON.parse(reader.result);
        const res = await Store.importAll(arr);
        showToast(`読み込み ${res.added}件（重複スキップ ${res.skipped}）`);
        updateImportStatus();
        nav('records');
      } catch (e) {
        console.warn('import失敗', e);
        showToast('読み込みに失敗しました');
      }
    };
    reader.readAsText(file);
  }

  // ===================================================================
  // トースト
  // ===================================================================
  let toastTimer = null;
  function showToast(msg) {
    const t = $('#toast');
    $('#toastMsg').textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  // ===================================================================
  // 初期化 / イベント結線
  // ===================================================================
  function init() {
    // ナビ
    $$('.nav button').forEach((b) => (b.onclick = () => nav(b.dataset.nav)));

    // 取り込み
    $('#pickLibrary').onclick = () => $('#fileLibrary').click();
    $('#pickCamera').onclick = () => $('#fileCamera').click();
    $('#fileLibrary').onchange = (e) => { handleFiles(e.target.files); e.target.value = ''; };
    $('#fileCamera').onchange = (e) => { handleFiles(e.target.files); e.target.value = ''; };

    // 気づきメモ
    $('#openMemo').onclick = () => nav('memo');
    $('#memoQuit').onclick = () => nav('import');
    $('#memoSave').onclick = saveMemo;
    $('#memoGeo').onclick = fetchLocation;
    $('#memoSituation').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (chip) pickSituationChip(chip);
    });

    // 読書ノート
    $('#openBook').onclick = () => { resetBookForm(false); nav('book'); };
    $('#bookQuit').onclick = quitBook;
    $('#bookPickCover').onclick = () => $('#bookCoverFile').click();
    $('#bookShootCover').onclick = () => $('#bookCoverCamera').click();
    $('#bookCoverFile').onchange = (e) => { if (e.target.files[0]) setBookCover(e.target.files[0]); e.target.value = ''; };
    $('#bookCoverCamera').onchange = (e) => { if (e.target.files[0]) setBookCover(e.target.files[0]); e.target.value = ''; };
    $('#bookSave').onclick = () => saveBook(false);
    $('#bookSaveMore').onclick = () => saveBook(true);
    $('#bookReaction').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const wasOn = chip.classList.contains('on');
      $$('#bookReaction .chip').forEach((c) => c.classList.remove('on'));
      if (!wasOn) chip.classList.add('on');
    });

    // コメント付け
    $('#commentNext').onclick = commentNext;
    $('#commentPrev').onclick = commentPrev;
    $('#commentSkip').onclick = commentSkip;
    $('#commentQuit').onclick = quitComment;

    // 完了
    $('#doneToList').onclick = () => nav('records');
    $('#doneToImport').onclick = () => nav('import');

    // きろくのタップ（イベント委譲）
    $('#recordsList').addEventListener('click', (e) => {
      const card = e.target.closest('.rec-card');
      if (card) openViewer(card.dataset.id);
    });

    // 拡大モーダル
    $('#viewerMask').onclick = closeViewer;
    $('#viewerClose').onclick = closeViewer;
    $('#viewerSave').onclick = saveViewer;
    $('#viewerDelete').onclick = deleteViewer;

    // データ
    $('#exportData').onclick = exportData;
    $('#importData').onclick = () => $('#importFile').click();
    $('#importFile').onchange = (e) => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ''; };
    $('#resetData').onclick = async () => {
      if (!confirm('すべての写真・記録を消します。よろしいですか？')) return;
      await Store.clearAll();
      showToast('消去しました');
      updateImportStatus();
      nav('import');
    };

    // Service Worker 登録（オフライン対応）
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW登録失敗', e));
    }

    // 初期画面
    nav('import');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
