/* store.js — 自己探求フォトログ データ層（v1: 端末ローカル / IndexedDB）
 *
 * 役割: 写真(縮小JPEG Blob)＋コメントの記録を保存・取得する。
 *
 * 設計のキモ（ハンナと同じ思想）:
 *  - 画面(app.js)は Store.* 経由でしかデータに触らない。
 *    将来クラウド化(Supabase 等)するときは、この store.js だけ差し替えれば
 *    画面コードはそのまま動くように API 境界を保つ。
 *  - 写真は容量が大きいので localStorage ではなく IndexedDB に Blob で保存する。
 *    表示時は URL.createObjectURL() で一時URLを作る（使い終わったら revoke）。
 *  - エクスポート時のみ Blob → base64(dataURL) に変換して JSON に入れる
 *    （Claude Code / ai-memory 側で写真ごと分析素材にできる形）。
 *
 * データモデル（1レコード = 写真1枚 / 気づきメモ1件 / 読書ノート1件）:
 *   {
 *     id, type('photo'|'memo'|'book'), date('YYYY-MM-DD'),
 *     comment, situation, place, location({lat,lng}|null),
 *     book({title,author,page,quote,reaction}|null),
 *     created_at(ISO8601), photo(Blob|null)
 *   }
 *   - type:'photo' → photo に縮小JPEG Blob。
 *   - type:'memo'  → photo は null（散歩中の気づきを写真なしで即記録）。
 *   - type:'book'  → book に読書ノート。表紙写真があれば photo に縮小JPEG Blob。
 */
(function (global) {
  'use strict';

  const DB_NAME = 'asobi-photolog';
  const DB_VERSION = 1;
  const STORE = 'entries';

  let dbPromise = null;

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function nowISO() { return new Date().toISOString(); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function dateKey(ts) {
    const d = new Date(ts == null ? Date.now() : ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  // ---- IndexedDB オープン ----
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const os = db.createObjectStore(STORE, { keyPath: 'id' });
          os.createIndex('by_date', 'date', { unique: false });
          os.createIndex('by_created', 'created_at', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function tx(mode) {
    return openDB().then((db) => db.transaction(STORE, mode).objectStore(STORE));
  }
  function reqToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // ---- 画像の縮小（長辺1600pxのJPEG Blobに変換）----
  const MAX_EDGE = 1600;
  const JPEG_QUALITY = 0.8;

  function fileToImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = (e) => { URL.revokeObjectURL(url); reject(new Error('画像を読み込めませんでした')); };
      img.src = url;
    });
  }

  function shrinkToJpeg(img) {
    return new Promise((resolve, reject) => {
      let { naturalWidth: w, naturalHeight: h } = img;
      if (!w || !h) { reject(new Error('画像サイズを取得できませんでした')); return; }
      const longEdge = Math.max(w, h);
      if (longEdge > MAX_EDGE) {
        const scale = MAX_EDGE / longEdge;
        w = Math.round(w * scale);
        h = Math.round(h * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob(
        (blob) => { blob ? resolve(blob) : reject(new Error('画像の変換に失敗しました')); },
        'image/jpeg', JPEG_QUALITY
      );
    });
  }

  // Blob(または File) → 縮小JPEG Blob
  async function toStoredBlob(file) {
    const img = await fileToImage(file);
    return shrinkToJpeg(img);
  }

  // Blob → dataURL(base64)
  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }
  // dataURL(base64) → Blob
  function dataURLToBlob(dataURL) {
    const [head, body] = String(dataURL).split(',');
    const mime = (head.match(/data:(.*?);base64/) || [])[1] || 'image/jpeg';
    const bin = atob(body);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  // ============================================================
  // 公開API
  // ============================================================
  const Store = {
    uid, dateKey,

    // 写真ファイルを縮小JPEGにして保存。1枚 = 1レコード。
    // 戻り値: 保存されたレコード（photo は Blob のまま）
    async addPhoto(file, opts) {
      opts = opts || {};
      const blob = await toStoredBlob(file);
      const ts = opts.ts || Date.now();
      const rec = {
        id: uid(),
        type: 'photo',
        date: opts.date || dateKey(ts),
        comment: opts.comment || '',
        situation: opts.situation || '',
        place: opts.place || '',
        location: opts.location || null,
        book: null,
        created_at: opts.created_at || nowISO(),
        photo: blob,
      };
      const os = await tx('readwrite');
      await reqToPromise(os.add(rec));
      return rec;
    },

    // 気づきメモ（写真なし）を1件保存。散歩中の思いつきを即記録する用。
    async addMemo(opts) {
      opts = opts || {};
      const ts = opts.ts || Date.now();
      const rec = {
        id: uid(),
        type: 'memo',
        date: opts.date || dateKey(ts),
        comment: opts.comment || '',
        situation: opts.situation || '',
        place: opts.place || '',
        location: opts.location || null,
        book: null,
        created_at: opts.created_at || nowISO(),
        photo: null,
      };
      const os = await tx('readwrite');
      await reqToPromise(os.add(rec));
      return rec;
    },

    // 読書ノートを1件保存。表紙写真(coverFile)は任意。あれば縮小JPEGにして保存。
    // opts.book = { title, author, page, quote, reaction }
    async addBook(opts) {
      opts = opts || {};
      const ts = opts.ts || Date.now();
      let blob = null;
      if (opts.coverFile) blob = await toStoredBlob(opts.coverFile);
      else if (opts.coverBlob instanceof Blob) blob = opts.coverBlob;
      const b = opts.book || {};
      const rec = {
        id: uid(),
        type: 'book',
        date: opts.date || dateKey(ts),
        comment: opts.comment || '',
        situation: '',
        place: '',
        location: null,
        book: {
          title: b.title || '',
          author: b.author || '',
          page: b.page || '',
          quote: b.quote || '',
          reaction: b.reaction || '',
        },
        created_at: opts.created_at || nowISO(),
        photo: blob,
      };
      const os = await tx('readwrite');
      await reqToPromise(os.add(rec));
      return rec;
    },

    // メモ/写真エントリのフィールドをまとめて更新（comment/situation/place）
    async updateFields(id, patch) {
      const os = await tx('readwrite');
      const rec = await reqToPromise(os.get(id));
      if (!rec) return null;
      if ('comment' in patch) rec.comment = patch.comment;
      if ('situation' in patch) rec.situation = patch.situation;
      if ('place' in patch) rec.place = patch.place;
      await reqToPromise(os.put(rec));
      return rec;
    },

    // 全レコードを取得（新しい順）。photo は Blob。
    async getAll() {
      const os = await tx('readonly');
      const all = await reqToPromise(os.getAll());
      return all.sort((a, b) =>
        (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0)
      );
    },

    async get(id) {
      const os = await tx('readonly');
      return reqToPromise(os.get(id));
    },

    // コメントの更新
    async updateComment(id, comment) {
      const os = await tx('readwrite');
      const rec = await reqToPromise(os.get(id));
      if (!rec) return null;
      rec.comment = comment;
      await reqToPromise(os.put(rec));
      return rec;
    },

    async remove(id) {
      const os = await tx('readwrite');
      await reqToPromise(os.delete(id));
    },

    async count() {
      const os = await tx('readonly');
      return reqToPromise(os.count());
    },

    async clearAll() {
      const os = await tx('readwrite');
      await reqToPromise(os.clear());
    },

    // 画像ファイルを長辺1600px・JPEG(0.8)のBlobに縮小して返す（保存はしない）。
    // 読書ノートの表紙プレビュー／「同じ本にもう1件」での引き継ぎに使う。
    async shrinkImage(file) { return toStoredBlob(file); },

    // 表示用の一時URL（呼び出し側で revoke する）
    objectURL(blob) { return URL.createObjectURL(blob); },
    revokeURL(url) { try { URL.revokeObjectURL(url); } catch (e) {} },

    // ---- エクスポート / インポート ----
    // 全記録を
    //   [{ id, type, date, comment, situation, place, location, created_at, photo(base64|null) }]
    // にして返す。memo は photo:null。
    async exportAll() {
      const all = await Store.getAll();
      const out = [];
      for (const r of all) {
        out.push({
          id: r.id,
          type: r.type || (r.photo ? 'photo' : 'memo'),
          date: r.date,
          comment: r.comment || '',
          situation: r.situation || '',
          place: r.place || '',
          location: r.location || null,
          book: r.book || null,
          created_at: r.created_at,
          photo: r.photo ? await blobToDataURL(r.photo) : null,
        });
      }
      return out;
    },

    // 同形式JSON(配列)を取り込む。既存IDはスキップして追加する。
    // 戻り値: { added, skipped }
    async importAll(arr) {
      if (!Array.isArray(arr)) throw new Error('フォトログのバックアップ形式ではありません');
      let added = 0, skipped = 0;
      for (const item of arr) {
        if (!item) { skipped++; continue; }
        const type = item.type || (item.photo ? 'photo' : 'memo');
        // photo型なのに画像が無いものは不正としてスキップ
        if (type === 'photo' && !item.photo) { skipped++; continue; }
        const id = item.id || uid();
        const os = await tx('readwrite');
        const existing = await reqToPromise(os.get(id));
        if (existing) { skipped++; continue; }
        const rec = {
          id,
          type,
          date: item.date || dateKey(item.created_at ? Date.parse(item.created_at) : Date.now()),
          comment: item.comment || '',
          situation: item.situation || '',
          place: item.place || '',
          location: item.location || null,
          book: item.book || null,
          created_at: item.created_at || nowISO(),
          photo: item.photo ? dataURLToBlob(item.photo) : null,
        };
        await reqToPromise((await tx('readwrite')).add(rec));
        added++;
      }
      return { added, skipped };
    },
  };

  global.Store = Store;
})(window);
