/*
 * menu-import-pdf.js - reads the restaurant's weekly menu from a PDF file.
 *
 * window.parseMenuPdf(arrayBuffer) -> Promise<{days, start, footer, count}>   (same shape as parseMenuDocx)
 *
 * Works on PDFs that hold real text (not a scan). pdf.js gives every piece of text with its position, so
 * the page is rebuilt like this:
 *   1. pieces on the same height become a line; pieces close together become one chunk;
 *   2. the line holding the day names (ראשון..חמישי) gives the five columns;
 *   3. a chunk like "תבשילים:" switches the section (mains / stews / sides / salads);
 *   4. every other chunk goes to the nearest column. Inside a column, a new dish starts when the vertical
 *      gap to the previous line is bigger than a normal wrapped line (GAP below), otherwise the text
 *      continues the previous dish.
 * pdf.js is loaded on first use from cdnjs (pinned version).
 */
(function (root) {
  'use strict';
  var PDFJS_VER = '3.11.174';
  var PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/' + PDFJS_VER + '/pdf.min.js';
  var WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/' + PDFJS_VER + '/pdf.worker.min.js';
  var GAP = 1.45;        // gap between lines, in "normal line pitches", above which a new dish starts
  var DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי'];
  var SECS = [[/גריל|עיקרי/, 'mains'], [/תבשיל|מבושל/, 'stews'], [/תוספ/, 'sides'], [/סלט/, 'salads']];
  var HEADS = ['על הגריל', 'עיקריות', 'מנות עיקריות', 'תבשילים', 'תבשילים משתנים', 'מבושלים', 'תוספות', 'תוספות משתנות', 'סלטים'];

  function fail(msg) { var e = new Error(msg); e.userMsg = msg; return e; }
  function squash(s) { return String(s).replace(/[\s\u00a0\u200e\u200f]+/g, ' ').trim(); }
  function rev(s) { return Array.from(s).reverse().join(''); }
  function dayOf(text) {
    var w = squash(text.replace(/[.:,*]/g, ' ')).replace(/^יום /, '').split(' ')[0];
    return DAYS.indexOf(w);
  }
  function secOf(text) {
    var clean = text.replace(/^[\s.*]+|[\s.:*]+$/g, '');
    if (!/:\s*$/.test(text) && HEADS.indexOf(clean) < 0) return null;
    for (var i = 0; i < SECS.length; i++) if (SECS[i][0].test(clean)) return SECS[i][1];
    return null;
  }
  function dishOf(text) { return text.replace(/^[\s.*]+|[\s.*]+$/g, ''); }
  function findStart(text) {
    var m = /(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\s*[-–]\s*(\d{1,2})[./](\d{1,2})[./](\d{2,4})/.exec(text);
    var d, mo, y;
    if (m) {
      d = +m[1]; mo = +m[2];
      y = m[3] ? +m[3] : +m[6];
      if (!m[3] && mo > +m[5]) y -= 1;
    } else {
      m = /(\d{1,2})[./](\d{1,2})[./](\d{2,4})/.exec(text);
      if (!m) return null;
      d = +m[1]; mo = +m[2]; y = +m[3];
    }
    if (y < 100) y += 2000;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  function loadScript(src) {
    return new Promise(function (ok, bad) {
      var s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = function () { bad(new Error('load')); };
      document.head.appendChild(s);
    });
  }
  async function getPdfjs() {
    if (!root.pdfjsLib) {
      try { await loadScript(PDFJS_URL); } catch (e) { throw fail('רכיב קריאת קובצי PDF לא נטען. בדקו חיבור לאינטרנט ונסו שוב.'); }
    }
    var lib = root.pdfjsLib;
    if (!lib) throw fail('רכיב קריאת קובצי PDF לא נטען. רעננו את הדף ונסו שוב.');
    if (lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) lib.GlobalWorkerOptions.workerSrc = WORKER_URL;
    return lib;
  }

  // All text pieces of the document: {s, x, y, w, h}; y grows downwards over all pages.
  async function readPieces(lib, buf) {
    var pdf;
    try { pdf = await lib.getDocument({ data: new Uint8Array(buf) }).promise; }
    catch (e) { throw fail('זה לא נראה כמו קובץ PDF תקין.'); }
    var out = [], off = 0;
    for (var p = 1; p <= pdf.numPages; p++) {
      var page = await pdf.getPage(p), vp = page.getViewport({ scale: 1 });
      var tc = await page.getTextContent();
      tc.items.forEach(function (it) {
        if (!it.str || !squash(it.str)) return;
        out.push({ s: it.str, x: it.transform[4], y: off + vp.height - it.transform[5], w: it.width, h: it.height || Math.abs(it.transform[3]) || 10 });
      });
      off += vp.height + 50;
    }
    return out;
  }

  // Pieces -> lines (top to bottom) of chunks (left to right).
  function toLines(pieces) {
    var sorted = pieces.slice().sort(function (a, b) { return a.y - b.y || a.x - b.x; });
    var lines = [];
    sorted.forEach(function (it) {
      var ln = lines[lines.length - 1];
      if (ln && Math.abs(ln.y - it.y) <= Math.max(2.5, it.h * 0.35)) { ln.items.push(it); }
      else lines.push({ y: it.y, h: it.h, items: [it] });
    });
    lines.forEach(function (ln) {
      ln.items.sort(function (a, b) { return a.x - b.x; });
      var chunks = [];
      ln.items.forEach(function (it) {
        var c = chunks[chunks.length - 1];
        if (c && it.x - c.x1 <= Math.max(it.h, c.h) * 1.2) { c.parts.push(it.s); c.x1 = Math.max(c.x1, it.x + it.w); }
        else chunks.push({ parts: [it.s], x0: it.x, x1: it.x + it.w, h: it.h });
      });
      ln.chunks = chunks;
    });
    return lines;
  }
  // Text of a chunk. Pieces of one chunk are stored left to right on the page; for Hebrew that is
  // right to left in reading order, so a chunk made of several pieces is joined from the right when `visual`.
  function chunkText(c, visual) {
    var parts = visual ? c.parts.slice().reverse().map(rev) : c.parts;
    return squash(parts.join(' ').replace(/\s+/g, ' '));
  }

  async function parseMenuPdf(buf) {
    var lib = await getPdfjs();
    var pieces = await readPieces(lib, buf);
    if (!pieces.length) throw fail('לא מצאתי טקסט בקובץ. כנראה זו תמונה סרוקה בתוך PDF. שלחו קובץ PDF שנוצר ממסמך (לא צילום).');
    var lines = toLines(pieces);

    // Header line with the day names. Some PDFs store Hebrew in visual order (letters reversed): detect it.
    var visual = false, hdr = -1, cols = null;
    for (var pass = 0; pass < 2 && hdr < 0; pass++) {
      var vis = pass === 1;
      for (var i = 0; i < lines.length && hdr < 0; i++) {
        var found = {}, n = 0;
        lines[i].chunks.forEach(function (c) {
          var d = dayOf(chunkText(c, vis));
          if (d >= 0 && !(d in found)) { found[d] = (c.x0 + c.x1) / 2; n++; }
        });
        if (n >= 3) { hdr = i; cols = found; visual = vis; }
      }
    }
    if (hdr < 0) throw fail('לא מצאתי בקובץ שורה עם שמות הימים (ראשון עד חמישי).');
    var centers = Object.keys(cols).map(function (d) { return { d: +d, x: cols[d] }; }).sort(function (a, b) { return a.x - b.x; });
    var pitch = centers.length > 1 ? (centers[centers.length - 1].x - centers[0].x) / (centers.length - 1) : 100;

    var days = [];
    for (var k = 0; k < 5; k++) days.push({ mains: [], stews: [], sides: [], salads: [] });
    // last open dish per day column
    var cur = {}, sec = null, secsFound = 0, count = 0, footer = null, allText = [];
    // normal line pitch inside the table: the smallest common distance between lines
    var gaps = [];
    for (var g = hdr + 2; g < lines.length; g++) { var dd = lines[g].y - lines[g - 1].y; if (dd > 3) gaps.push(dd); }
    gaps.sort(function (a, b) { return a - b; });
    var base = gaps.length ? gaps[Math.floor(gaps.length * 0.25)] : 14;   // wrapped lines are the tight ones

    var prevY = {};
    for (var li = 0; li < lines.length; li++) {
      var ln = lines[li], texts = ln.chunks.map(function (c) { return chunkText(c, visual); });
      allText.push(texts.join(' '));
      if (li <= hdr) continue;
      var whole = squash(texts.join(' '));
      if (!footer && whole.charAt(0) === '*' && ln.chunks.length === 1) { footer = squash(whole.slice(1)); continue; }
      // a section label sits on a line of its own (or at the edge of the row)
      var head = null;
      for (var ci = 0; ci < texts.length && !head; ci++) head = secOf(texts[ci]);
      if (head && texts.every(function (t, idx) { return secOf(t) || ln.chunks.length === 1 || idx < 0; })) { sec = head; secsFound++; cur = {}; continue; }
      if (!sec) continue;
      ln.chunks.forEach(function (c, idx) {
        var t = dishOf(texts[idx]); if (!t) return;
        var mid = (c.x0 + c.x1) / 2, best = null;
        centers.forEach(function (ce) { var dist = Math.abs(ce.x - mid); if (!best || dist < best.dist) best = { d: ce.d, dist: dist }; });
        if (!best || best.dist > pitch * 0.6) return;
        var d = best.d, list = days[d][sec], open = cur[d];
        if (open && ln.y - prevY[d] <= base * GAP) {
          list[list.length - 1] = squash(list[list.length - 1] + ' ' + t);
        } else if (list.indexOf(t) < 0) { list.push(t); count++; }
        cur[d] = true; prevY[d] = ln.y;
      });
    }
    if (!secsFound) throw fail('מצאתי את שמות הימים, אבל לא את שורות הכותרת (על הגריל / תבשילים / תוספות / סלטים).');
    if (!count) throw fail('לא מצאתי מנות בטבלה.');
    return { days: days, start: findStart(allText.join('\n')), footer: footer, count: count };
  }

  root.parseMenuPdf = parseMenuPdf;
})(typeof window !== 'undefined' ? window : globalThis);
