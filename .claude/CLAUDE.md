# Weekly lunch order site

A Hebrew (RTL) page for ordering lunch every week. Employees pick dishes for each day, and the manager (admin tab "מנהל") edits the menu, follows the orders and makes the PDF for the restaurant. It started as a claude.ai artifact and now runs as a static site.

- Live site: https://kofyam.github.io/lunch/ (GitHub Pages, served straight from the root of `main`, no build step). The repo was renamed from `Test1` on 2026-11-04, so the old `/Test1/` link no longer works.
- This file is under `.claude/` because GitHub Pages (Jekyll) doesn't publish dot-folders. Don't move it to the repo root: it would be published on the site.

## Files
- `index.html`: the whole app (markup, CSS and one inline script). Lines are long and the logo is a ~100 KB inline base64 PNG on one line, so search with grep or awk instead of reading the whole file.
- `firebase-adapter.js`: gives the page the `window.claude.use('db'|'user'|'downloads'|'admin')` services it had on claude.ai. They're backed by Cloud Firestore (compat SDK 10.14.1) and Firebase Auth (admin signs in with email and password).
- `firebase-config.js`: Firebase web config and `ADMIN_EMAIL`. These values are public by design. The data is protected by the rules.
- `firestore.rules`: a copy of the published rules. Changing this file does nothing on its own. The owner has to paste it into Firebase console → Firestore → Rules and publish. Test rule changes on the emulator first.
- `restaurant.html`: the restaurant's own page (`/restaurant.html`, not linked from the order page). It asks only for a password and has no account: it signs in anonymously (Firebase Auth, Anonymous provider must be enabled) and writes the typed password to `sessions/{uid}`; `firestore.rules` accept that only if it equals the password the manager set in the manager tab (`secret/restaurant`), and re-check it on every restaurant write. The restaurant opens the next week (Sunday to Thursday, after the latest existing one) with one button, or any other week from a calendar; a new week starts with nothing marked except the locked salads and Tuesday's stews. The table fits a phone (five narrow columns like the order page), and extra dishes are typed once per section with day chips, marks the day's dishes yellow from the permanent lists, adds extra dishes, and "שמירה ופרסום" copies the week to `menus/{weekId}` and moves `config/current` forward. Past weeks are read-only. The manager (admin account, same sign-in form via "כניסת מנהלת האתר") also sees the permanent-lists editor. The page uses `firebase.auth()` / `firebase.firestore()` directly instead of `window.claude.use`.
- `menu-import.js`: `window.parseMenuDocx(arrayBuffer)` reads the restaurant's weekly menu from a Word file (.docx, unzipped with JSZip). The admin menu editor calls it from the "טעינת התפריט מקובץ Word" button.
- `menu-import-pdf.js`: `window.parseMenuPdf(arrayBuffer)` does the same for a text-based PDF (not a scan). Uses pdf.js 3.11.174 from cdnjs, loaded on first click of "טעינת התפריט מקובץ PDF": finds the day-name row for the columns, section labels, and starts a new dish when the vertical gap is larger than a wrapped line (`GAP`). Tune `GAP` if dishes get merged or split.
- `menu-import-image.js`: `window.parseMenuImage(arrayBuffer, {dict, mime})` reads the weekly menu from a JPG/PNG by text recognition (tesseract.js 5.1.1, Hebrew), run in the browser. The Hebrew data is not on cdnjs, so tesseract.js, its worker, the core and `heb.traineddata.gz` (best_int) are vendored in `vendor/tesseract/` (~8 MB, loaded only on the first click of "טעינת התפריט מקובץ תמונה"). The five columns come from the "גריל" labels, the sections from גריל / מבושלים / תוספות, and everything above the first label is ignored. Dishes close to a dish the site already knows (`dict`: the editor's menu, the active menu and the last 60 menus) are replaced by the known spelling (`SNAP`). The manager must still check the table before saving.

## Data (Firestore)
- `config/current` → `{weekId}`: the active week. `weekId` is the Sunday as `YYYY-MM-DD`.
- `menus/{weekId}` → `{start, company, footer, rules, days[5]}`, where each day is `{closed, closedText, mains[], salads[], stews[], sides[]}` (Sunday..Thursday).
- `config/catalog` → `{mains[], fixedMains[], stews[], sides[], salads[], tueStews[]}` (`fixedMains` = the sandwiches and baguette: always on, locked and last in every open day's mains; dishes the restaurant adds go above them): the permanent dishes (admin writes; restaurant.html reads). Salads and Tuesday's stews are fixed: locked and always yellow on the restaurant page, with an unlock button.
- Extra sections: the manager can add sections to the table (editor in the manager tab, "הוספת חלק לטבלה"). Each one is a title plus one dish cell per day, and employees pick from it like the mains (`kind` = the section key, `x1`, `x2`, ...). The definitions `[{id,title,after}]` are stored in `days[i].xsecs` (the same in every day; `after` is `top` or the key of the section it follows) and the dishes in `days[i][id]`. They live in `days[]` on purpose: `firestore.rules` lets the restaurant write only the known menu keys, so a new top-level key would break its publishing. A section can also have `when` (a section key): then it is an extra choice that opens on a day only after the employee picked a dish from that section (any dish; `sides` = any side). That choice is stored beside the main pick as `picks[i].ext = {x2: 'dish'}` and is cleared when the trigger is no longer picked; rows of a section that no day has opened are hidden on the order page. `restaurant.html` does not show them; when it publishes a week it copies them over from the week's existing menu (or the active week's).
- `restaurant/{weekId}` → `{start, days[5], published, savedAt}`: the restaurant's draft of a week. Employees only ever read `menus/{weekId}`, which holds just the dishes the restaurant marked.
- `secret/restaurant` → `{pw}`: the restaurant page's password (admin read/write only). `sessions/{uid}` → `{pw, at}`: the restaurant's sign-in proof, write-only for clients.
- `orders/o_{weekId}_{hex(name)}` → `{weekId, name, picks[5], updatedAt}`, where each pick is `{kind:'main'|'salad'|'stew'|'x1'..|'', item, sides[], note, ext{}}`.
- Firebase project `feedmesimor-b4ac9`, on the free Spark plan.

## Behaviour worth knowing
- On Tuesday (day index 2), picking a stew blocks the sides (`NO_SIDES_DAY`).
- "פתיחת שבוע חדש" copies last week's mains and salads and empties the stews and sides. Old weeks are never deleted automatically (the owner decided this).
- The Word import only fills the editor. Nothing is saved until the manager clicks "שמירת התפריט", and it asks first if the date in the file's header isn't the active week. The menu format it expects is one table with a day-name row, section rows ("על הגריל:", "תבשילים:", "תוספות:", "סלטים:") and one dish per cell. A sample file is `תפריט אלירז 2026.docx`, which is kept outside the repo. PDF import was tried and dropped: in the PDF the line breaks inside a cell look the same as the gaps between dishes.

- The order page lets the signed-in manager browse earlier weeks (read-only) with the week arrows under the title; employees don't see the arrows. Ordering is only for the active week.

## Working on it
- All UI text is Hebrew. Keep new UI strings in Hebrew and in the same plain tone.
- External scripts load from cdnjs or gstatic with pinned versions.
- Pushes to `kofyam/lunch` need the owner's `kofyam` credentials. The machine's default GitHub login has no access to this repo.
