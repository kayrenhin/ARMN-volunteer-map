/* convert.js: turns the VMN volunteer export into the small, name-free table the map uses.
   Runs in the browser when someone loads a new export; nothing is uploaded by this file. */

// Only field-service hours go on the map. Continuing education and chapter admin are left out.
const GROUPS = {
  'VMN Stewardship': 'Stewardship',
  'VMN Education and Outreach': 'Education',
  'VMN Citizen Science': 'Citizen science'
};
const REMOTE = '~Home, online or remote';
const NO_SITE = '~No specific site recorded';

// "Ft. C. F. Smith Park" -> "fort c f smith park", so spelling variants compare equal
function norm(text) {
  return String(text ?? '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/\bft\b/g, 'fort');
}

// Small CSV reader for sites.csv (no quoted commas allowed in that file)
function readCsv(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/).map(line => line.split(','));
  return lines.map(cells => Object.fromEntries(head.map((h, i) => [h, (cells[i] ?? '').trim()])));
}

// One entry -> the name of a site in sites.csv, or REMOTE, or NO_SITE
function findSite(row, aliases) {
  const match = text => aliases.find(a => (' ' + text + ' ').includes(' ' + a.text + ' ')
                                       || (a.text.length > 7 && text.includes(a.text)))?.site;
  // 1. Drop-down fields first: they are the most reliable
  for (const field of ['Park - Arlington', 'Park - Alexandria', 'Park - Fairfax', 'Park - Falls Church',
    'Park - National Park Service (NPS)', 'Park - NOVA Park', 'Nature Center', 'Native Plant Nursery',
    'Nature Conservancy Property', 'School', 'Ecologically Significant Private Property']) {
    const value = row['FF - ' + field];
    if (!value || /other \(enter/i.test(value)) continue;
    const site = match(norm(field.replace('Park - ', '') + ' ' + value));
    if (site) return site;
  }
  // 2. Then the free-text location, unless it says the work was done from home or online
  const typed = norm((row['FF - Location'] ?? '') + ' ' + (row['FF - Other Location'] ?? ''));
  if (/\b(home|computer|backyard|back yard|zoom|virtual|online|on line|phone|email)\b/.test(typed)) return REMOTE;
  if (typed) {
    const site = match(norm(row['FF - Jurisdiction']).split(' ')[0] + ' ' + typed);
    if (site) return site;
  }
  // 3. Finally the activity itself, when its name contains a place ("Pollutant Monitoring Gulf Branch")
  return match(norm(row.ActivityName)) ?? NO_SITE;
}

function convert(rows, sites, sourceName) {
  // Longest alias first, so "lubber run community" is tried before "lubber run"
  const aliases = sites.flatMap(s => s.aliases.split('|').map(a => ({ text: norm(a), site: s.name })))
    .sort((a, b) => b.text.length - a.text.length);

  const kept = rows.filter(r => GROUPS[r.ActivityReportGroupName] && r.HoursWorked > 0 && r.DateVolunteered);
  if (!kept.length) throw new Error('No volunteer entries found. The file needs the columns DateVolunteered, HoursWorked, ActivityName and ActivityReportGroupName.');

  // Names become numbers in random order. The name list is discarded when this function ends.
  const people = [...new Set(kept.map(r => norm(r.FirstName + ' ' + r.LastName)))];
  for (let i = people.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [people[i], people[j]] = [people[j], people[i]];
  }
  const personNo = new Map(people.map((p, i) => [p, i]));

  const places = [], activities = [], totals = new Map(), unmatched = new Map();
  const index = (list, value) => { let i = list.indexOf(value); if (i < 0) i = list.push(value) - 1; return i; };
  let first = '9999', last = '0';

  for (const r of kept) {
    const day = isoDay(r.DateVolunteered);
    if (day < first) first = day;
    if (day > last) last = day;
    const site = findSite(r, aliases);
    if (site === NO_SITE && r['FF - Location']) {
      const t = String(r['FF - Location']).trim();
      unmatched.set(t, (unmatched.get(t) ?? 0) + r.HoursWorked);
    }
    // Add up hours per month + place + activity + person
    const key = [day.slice(0, 7), index(places, site),
      index(activities, r.ActivityName.trim() + '|' + GROUPS[r.ActivityReportGroupName]),
      personNo.get(norm(r.FirstName + ' ' + r.LastName))].join(',');
    const t = totals.get(key) ?? [0, 0];
    t[0] += r.HoursWorked; t[1] += 1;
    totals.set(key, t);
  }

  return {
    data: {
      source: sourceName, first, last, entries: kept.length, places,
      activities: activities.map(a => { const [name, group] = a.split('|'); return { name, group }; }),
      columns: ['month', 'place', 'activity', 'volunteer', 'hours', 'entries'],
      rows: [...totals].map(([k, [h, n]]) => {
        const [m, p, a, v] = k.split(',');
        return [m, +p, +a, +v, Math.round(h * 100) / 100, n];
      })
    },
    skipped: rows.length - kept.length,
    unmatched: [...unmatched].sort((a, b) => b[1] - a[1])   // shown to the person updating, never saved
  };
}

function isoDay(d) {
  if (!(d instanceof Date)) d = new Date(d);
  d = new Date(d.getTime() + 12 * 3600e3);   // noon, so no time zone can move the date
  return d.toISOString().slice(0, 10);
}

// Pick the worksheet with the most detail: the one with the most of the expected columns
function readWorkbook(XLSX, bytes) {
  const book = XLSX.read(bytes, { cellDates: true, UTC: true });
  let best = [], score = -1;
  for (const name of book.SheetNames) {
    const head = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, range: 0 })[0] ?? [];
    const s = head.includes('DateVolunteered') ? head.length : -1;
    if (s > score) { score = s; best = XLSX.utils.sheet_to_json(book.Sheets[name], { UTC: true }); }
  }
  return best;
}

if (typeof module !== 'undefined') module.exports = { convert, readCsv, readWorkbook };
