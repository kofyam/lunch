/*
 * menu-import.js - reads the restaurant's weekly menu from a Word file (.docx).
 *
 * window.parseMenuDocx(arrayBuffer) -> Promise<{days, start, footer}>
 *   days   : 5 objects (Sunday..Thursday) with mains / stews / sides / salads arrays
 *   start  : 'YYYY-MM-DD' of the first date found in the file (page header or body), or null
 *   footer : text of a body paragraph that starts with '*', or null
 *
 * The file is expected to hold one table: a row with the day names (ראשון..חמישי), then
 * section rows ("על הגריל:", "תבשילים:", "תוספות:", "סלטים:") each followed by one dish per row.
 * Every cell is one dish; extra paragraphs inside a cell are joined with a space.
 * Needs JSZip (window.JSZip) and DOMParser.
 */
(function (root) {
  'use strict';
  var W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  var DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי'];
  var SECS = [[/גריל|עיקרי/, 'mains'], [/תבשיל|מבושל/, 'stews'], [/תוספ/, 'sides'], [/סלט/, 'salads']];
  var HEADS = ['על הגריל', 'עיקריות', 'מנות עיקריות', 'תבשילים', 'תבשילים משתנים', 'מבושלים', 'תוספות', 'תוספות משתנות', 'סלטים', 'מנת סלט', 'מנות סלט'];

  function fail(msg) { var e = new Error(msg); e.userMsg = msg; return e; }
  function kids(el, name) {
    var out = [];
    for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && n.namespaceURI === W && n.localName === name) out.push(n);
    return out;
  }
  function squash(s) { return String(s).replace(/[\s ‎‏]+/g, ' ').trim(); }

  // Text of one paragraph; tabs and line breaks become spaces.
  function paraText(p) {
    var s = '', all = p.getElementsByTagNameNS(W, '*');
    for (var i = 0; i < all.length; i++) {
      var n = all[i].localName;
      if (n === 't') s += all[i].textContent;
      else if (n === 'tab' || n === 'br' || n === 'cr') s += ' ';
    }
    return s;
  }
  function cellText(tc) {
    var ps = tc.getElementsByTagNameNS(W, 'p'), parts = [];
    for (var i = 0; i < ps.length; i++) parts.push(paraText(ps[i]));
    return squash(parts.join(' '));
  }
  // Cells of a row as [{col, text}], honouring merged columns (gridSpan).
  function rowCells(tr) {
    var col = 0;
    return kids(tr, 'tc').map(function (tc) {
      var span = 1, pr = kids(tc, 'tcPr')[0], gs = pr && kids(pr, 'gridSpan')[0];
      if (gs) span = parseInt(gs.getAttributeNS(W, 'val') || gs.getAttribute('w:val'), 10) || 1;
      var c = { col: col, text: cellText(tc) };
      col += span;
      return c;
    });
  }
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

  // First date range ("29.11-03.12.2026") or single date ("29/11/2026") in the text.
  function findStart(text) {
    var m = /(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\s*[-–]\s*(\d{1,2})[./](\d{1,2})[./](\d{2,4})/.exec(text);
    var d, mo, y;
    if (m) {
      d = +m[1]; mo = +m[2];
      y = m[3] ? +m[3] : +m[6];
      if (!m[3] && mo > +m[5]) y -= 1;            // range runs over New Year
    } else {
      m = /(\d{1,2})[./](\d{1,2})[./](\d{2,4})/.exec(text);
      if (!m) return null;
      d = +m[1]; mo = +m[2]; y = +m[3];
    }
    if (y < 100) y += 2000;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  async function parseMenuDocx(buf) {
    if (!root.JSZip) throw fail('רכיב קריאת קובצי Word לא נטען. רעננו את הדף ונסו שוב.');
    var zip;
    try { zip = await root.JSZip.loadAsync(buf); } catch (e) { throw fail('זה לא נראה כמו קובץ Word (‎.docx).'); }
    var main = zip.file('word/document.xml');
    if (!main) throw fail('זה לא נראה כמו קובץ Word (‎.docx).');
    var parse = function (xml) { return new root.DOMParser().parseFromString(xml, 'application/xml'); };
    var doc = parse(await main.async('string'));

    // Find the table with the day-name row and map its columns to days.
    var tables = doc.getElementsByTagNameNS(W, 'tbl'), rows = null, map = null, hdr = -1;
    for (var t = 0; t < tables.length && !map; t++) {
      var trs = kids(tables[t], 'tr');
      for (var r = 0; r < trs.length && !map; r++) {
        var cm = {}, n = 0;
        rowCells(trs[r]).forEach(function (c) { var d = dayOf(c.text); if (d >= 0 && !(d in cm)) { cm[c.col] = d; n++; } });
        if (n >= 3) { map = cm; rows = trs; hdr = r; }
      }
    }
    if (!map) throw fail('לא מצאתי בקובץ טבלה עם שמות הימים (ראשון עד חמישי).');

    var days = [];
    for (var i = 0; i < 5; i++) days.push({ mains: [], stews: [], sides: [], salads: [] });
    var sec = null, found = 0, count = 0;
    for (var k = hdr + 1; k < rows.length; k++) {
      var cells = rowCells(rows[k]);
      var head = null;
      cells.forEach(function (c) { if (!head && c.col in map) head = secOf(c.text); });
      if (head) { sec = head; found++; continue; }
      if (!sec) continue;
      cells.forEach(function (c) {
        if (!(c.col in map)) return;
        var dish = dishOf(c.text), list = days[map[c.col]][sec];
        if (dish && list.indexOf(dish) < 0) { list.push(dish); count++; }
      });
    }
    if (!found) throw fail('מצאתי את הטבלה, אבל לא את שורות הכותרת (על הגריל / תבשילים / תוספות / סלטים).');
    if (!count) throw fail('הטבלה בקובץ ריקה.');

    // Body paragraphs outside the table: date and the '*' note.
    var body = doc.getElementsByTagNameNS(W, 'body')[0], texts = [], footer = null;
    kids(body, 'p').forEach(function (p) {
      var s = squash(paraText(p));
      if (!s) return;
      texts.push(s);
      if (!footer && s.charAt(0) === '*') footer = squash(s.slice(1));
    });
    // Page headers/footers come first: that is where the date usually is.
    var top = [], hf = Object.keys(zip.files).filter(function (f) { return /^word\/(header|footer)\d*\.xml$/.test(f); }).sort();
    for (var h = 0; h < hf.length; h++) {
      var hd = parse(await zip.file(hf[h]).async('string')), ps = hd.getElementsByTagNameNS(W, 'p');
      for (var j = 0; j < ps.length; j++) top.push(squash(paraText(ps[j])));
    }

    return { days: days, start: findStart(top.concat(texts).join('\n')), footer: footer, count: count };
  }

  root.parseMenuDocx = parseMenuDocx;
})(typeof window !== 'undefined' ? window : globalThis);
