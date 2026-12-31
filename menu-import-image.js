/*
 * menu-import-image.js - reads the restaurant's weekly menu from a picture (JPG / PNG).
 *
 * window.parseMenuImage(arrayBuffer, {dict, mime}) -> Promise<{days, start, footer, count}>   (same shape as parseMenuPdf)
 *
 * The text is read in the browser with tesseract.js 5.1.1 (Hebrew), served from vendor/tesseract/ on this site
 * (the Hebrew data is not on cdnjs). The files are loaded only on the first click of "טעינת התפריט מקובץ תמונה".
 * Tesseract gives every word with its box, and the page is rebuilt like the PDF import does:
 *   1. the section labels of the day columns ("גריל", "מבושלים", "תוספות") give the five columns (right = ראשון);
 *      everything above the first label (title, the fixed salads / vegetarian / spreads blocks) is ignored;
 *   2. inside a column the words become lines; a line starting with a bullet, or after a normal line gap, is a new
 *      dish, otherwise it continues the previous dish (a wrapped name);
 *   3. a dish that is nearly the same as a dish the site already knows ({dict}) is replaced by the known spelling,
 *      which fixes most reading mistakes. The manager still checks the table before saving.
 */
(function (root) {
  'use strict';
  var BASE = 'vendor/tesseract/';
  var SECS = [
    [/^(גריל|עיקריות|עיקרי)$/, 'mains'],
    [/^(מבושלים|תבשילים|תבשיל)$/, 'stews'],
    [/^(תוספות|תוספת)$/, 'sides']
  ];
  var ORDER = ['mains', 'stews', 'sides'];
  var SNAP = 0.72;      // similarity above which a dish is replaced by the known spelling
  var BULLET = /^[•*·●○»«°.\-–—"'`´,;:|!\[\]()eo¢]{1,2}$/i;

  function fail(msg) { var e = new Error(msg); e.userMsg = msg; return e; }
  function squash(s) { return String(s).replace(/[\s\u00a0\u200e\u200f]+/g, ' ').trim(); }
  function plain(s) { return squash(String(s).replace(/[^\u0590-\u05ffA-Za-z0-9 ]/g, ' ')); }
  function lev(a, b) {
    var m = a.length, n = b.length, i, j, prev = [], cur;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur = [i];
      for (j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  function sim(a, b) { var mx = Math.max(a.length, b.length); return mx ? 1 - lev(a, b) / mx : 1; }
  function secOf(text) {
    var t = plain(text);
    if (!t || t.split(' ').length > 2) return null;
    for (var i = 0; i < SECS.length; i++) if (SECS[i][0].test(t)) return SECS[i][1];
    // one wrong letter in the label
    var labels = { mains: ['גריל'], stews: ['מבושלים', 'תבשילים'], sides: ['תוספות'] };
    for (var k in labels) for (var j = 0; j < labels[k].length; j++) {
      if (t.length >= 4 && lev(t, labels[k][j]) <= 1) return k;
    }
    return null;
  }
  function median(a) { var s = a.slice().sort(function (x, y) { return x - y; }); return s.length ? s[s.length >> 1] : 0; }
  function findStart(text) {
    var m = /(\d{1,2})\s*[-–]\s*(\d{1,2})\s*[./]\s*(\d{1,2})\s*[./]\s*(\d{2,4})/.exec(text);
    var d, mo, y;
    if (m) { d = +m[1]; mo = +m[3]; y = +m[4]; }
    else {
      m = /(\d{1,2})\s*[./]\s*(\d{1,2})\s*[./]\s*(\d{2,4})/.exec(text);
      if (!m) return null;
      d = +m[1]; mo = +m[2]; y = +m[3];
    }
    if (y < 100) y += 2000;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  /* ---- layout: words with boxes -> days ---- */
  // words: [{t, x0, y0, x1, y1}]
  function layoutToMenu(words, dict) {
    words = words.map(function (w) {
      return { t: squash(w.t), x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1, cx: (w.x0 + w.x1) / 2, cy: (w.y0 + w.y1) / 2, h: w.y1 - w.y0 };
    }).filter(function (w) { return w.t; });
    if (!words.length) throw fail('לא זוהה טקסט בתמונה. נסו תמונה חדה וגדולה יותר.');
    var start = findStart(words.map(function (w) { return w.t; }).join(' '));
    var lineH = median(words.map(function (w) { return w.h; })) || 10;

    // the first section label of the columns ("גריל") gives the column positions
    var heads = words.filter(function (w) { return secOf(w.t) === 'mains'; });
    if (heads.length < 3) throw fail('לא הצלחתי לזהות את עמודות הימים בתמונה. נסו תמונה חדה יותר של כל הטבלה, או טענו קובץ Word.');
    // keep the row of labels that has the most labels on one height
    var best = [];
    heads.forEach(function (a) {
      var row = heads.filter(function (b) { return Math.abs(b.cy - a.cy) < lineH * 1.5; });
      if (row.length > best.length) best = row;
    });
    best.sort(function (a, b) { return b.x1 - a.x1; });               // right to left
    if (best.length > 5) best = best.slice(0, 5);
    var gaps = [];
    for (var i = 1; i < best.length; i++) gaps.push(best[i - 1].x1 - best[i].x1);
    var W = gaps.length ? median(gaps) : 0;
    if (!W) throw fail('לא הצלחתי לזהות את עמודות הימים בתמונה.');
    // when a label was not read, fill the column from the spacing
    var cols = [];                                                    // right edge of each of the 5 columns
    var right = best[0].x1;
    for (var c = 0; c < 5; c++) cols.push(right - c * W);
    var top = Math.min.apply(null, best.map(function (b) { return b.y0; })) - lineH * 0.5;

    var days = [0, 1, 2, 3, 4].map(function () { return { closed: false, closedText: '', mains: [], salads: [], stews: [], sides: [] }; });
    var body = words.filter(function (w) { return w.y0 >= top; });
    var perCol = [[], [], [], [], []];
    body.forEach(function (w) {
      var bi = 0, bd = 1e9;
      for (var c2 = 0; c2 < 5; c2++) {
        var d = Math.abs(w.cx - (cols[c2] - W / 2));
        if (d < bd) { bd = d; bi = c2; }
      }
      if (bd <= W * 0.75) perCol[bi].push(w);
    });
    var known = (dict || []).map(function (s) { return [s, plain(s)]; }).filter(function (p) { return p[1]; });
    var count = 0;

    perCol.forEach(function (ws, ci) {
      // words -> lines
      ws.sort(function (a, b) { return a.cy - b.cy; });
      var lines = [];
      ws.forEach(function (w) {
        var ln = lines[lines.length - 1];
        if (ln && Math.abs(w.cy - ln.cy) < lineH * 0.6) { ln.w.push(w); ln.cy = (ln.cy * (ln.w.length - 1) + w.cy) / ln.w.length; }
        else lines.push({ cy: w.cy, w: [w] });
      });
      lines.forEach(function (ln) {
        ln.w.sort(function (a, b) { return b.cx - a.cx; });           // right to left
        var toks = ln.w.map(function (w) { return w.t; });
        var bullet = false;
        while (toks.length && BULLET.test(toks[0])) { bullet = true; toks.shift(); }
        while (toks.length > 1 && /^[0-9a-zA-Z]$/.test(toks[0])) toks.shift();   // a stray digit or letter before the dish
        if (toks.length && /^[•*·●]/.test(toks[0])) { bullet = true; toks[0] = toks[0].replace(/^[•*·●]+/, ''); }
        ln.bullet = bullet;
        ln.toks = toks.filter(Boolean);
        ln.text = ln.toks.join(' ');
      });
      lines = lines.filter(function (ln) { return ln.text; });
      var pitches = [];
      for (var li = 1; li < lines.length; li++) pitches.push(lines[li].cy - lines[li - 1].cy);
      var pitch = median(pitches) || lineH * 1.6;

      var sec = 'mains', secIx = 0, cur = null;
      var out = { mains: [], stews: [], sides: [] };
      var ended = false;
      lines.forEach(function (ln, li2) {
        if (ended) return;
        var gap = li2 ? ln.cy - lines[li2 - 1].cy : 1e9;
        if (li2 && gap > pitch * 3) { ended = true; return; }   // far below the table (a screenshot's buttons, a footer)
        var s = !ln.bullet && secOf(ln.text);
        if (!s && !ln.bullet && li2 && ln.toks.length <= 2 && ln.text.length <= 9 && gap > pitch * 1.2 && secIx < ORDER.length - 1) {
          s = ORDER[secIx + 1];                                        // a label that was read wrongly
        }
        if (s) { sec = s; secIx = ORDER.indexOf(s); cur = null; return; }
        if (cur && !ln.bullet && gap <= pitch * 0.93) { cur.push(ln.text); return; }
        cur = [ln.text]; out[sec].push(cur);
      });
      ORDER.forEach(function (k) {
        out[k].forEach(function (parts) {
          var dish = squash(parts.join(' '));
          var p = plain(dish);
          if (p.length < 2) return;
          var bestS = 0, bestD = null;
          known.forEach(function (kn) { var sc = sim(p, kn[1]); if (sc > bestS) { bestS = sc; bestD = kn[0]; } });
          if (bestD && bestS >= SNAP) dish = bestD;
          if (days[ci][k].indexOf(dish) < 0) { days[ci][k].push(dish); count++; }
        });
      });
    });
    if (!count) throw fail('לא זוהו מנות בתמונה. נסו תמונה חדה וגדולה יותר.');
    return { days: days, start: start, footer: '', count: count };
  }

  /* ---- loading tesseract and reading the picture ---- */
  function abs(p) { return new URL(p, document.baseURI).href; }
  function loadScript(src) {
    return new Promise(function (ok, bad) {
      var s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = function () { bad(new Error('load')); };
      document.head.appendChild(s);
    });
  }
  async function getTesseract() {
    if (!root.Tesseract) {
      try { await loadScript(abs(BASE + 'tesseract.min.js')); }
      catch (e) { throw fail('רכיב קריאת התמונות לא נטען. בדקו חיבור לאינטרנט ונסו שוב.'); }
    }
    if (!root.Tesseract) throw fail('רכיב קריאת התמונות לא נטען. רעננו את הדף ונסו שוב.');
    return root.Tesseract;
  }
  // a picture that is small is enlarged, so the small letters are read better
  function loadImage(buf, mime) {
    return new Promise(function (ok, bad) {
      var url = URL.createObjectURL(new Blob([buf], { type: mime || 'image/jpeg' }));
      var im = new Image();
      im.onload = function () { URL.revokeObjectURL(url); ok(im); };
      im.onerror = function () { URL.revokeObjectURL(url); bad(fail('זה לא נראה כמו קובץ תמונה תקין.')); };
      im.src = url;
    });
  }
  async function toCanvas(buf, mime) {
    var im = await loadImage(buf, mime);
    var k = Math.min(3, Math.max(1, 2600 / im.width));
    var c = document.createElement('canvas');
    c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    var g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.filter = 'grayscale(1) contrast(1.2)';
    g.drawImage(im, 0, 0, c.width, c.height);
    return c;
  }

  root.parseMenuImage = async function (buf, opts) {
    opts = opts || {};
    var T = await getTesseract();
    var canvas = await toCanvas(buf, opts.mime);
    var worker;
    try {
      worker = await T.createWorker('heb', 1, {
        workerPath: abs(BASE + 'worker.min.js'),
        corePath: abs(BASE),
        langPath: abs(BASE + 'lang'),
        gzip: true,
        cacheMethod: 'none'
      });
    } catch (e) { throw fail('רכיב קריאת התמונות לא נטען. בדקו חיבור לאינטרנט ונסו שוב.'); }
    var data;
    try {
      var r = await worker.recognize(canvas, {}, { blocks: true });
      data = r.data;
    } catch (e) { throw fail('לא הצלחתי לקרוא את התמונה.'); }
    finally { try { await worker.terminate(); } catch (e2) { } }
    var words = [];
    (data.blocks || []).forEach(function (b) { b.paragraphs.forEach(function (p) { p.lines.forEach(function (l) { l.words.forEach(function (w) {
      words.push({ t: w.text, x0: w.bbox.x0, x1: w.bbox.x1, y0: w.bbox.y0, y1: w.bbox.y1 });
    }); }); }); });
    return layoutToMenu(words, opts.dict);
  };
  root.parseMenuImage._layout = layoutToMenu;   // for tests
})(typeof window !== 'undefined' ? window : globalThis);
