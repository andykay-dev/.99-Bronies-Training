// parseCourseNarrative.js
//
// Turns a prose course description ("…climb to Aid Station 1, then downhill to
// Aid Station 2…") into an ordered checkpoint list.
//
// HONESTY NOTE: prose almost never states the distance BETWEEN stations, so
// this parser can recover the ORDER (including repeat visits on loops and
// out-and-backs), names, and services — but section km / climb are ESTIMATED by
// sharing the stated race total (e.g. "50kms in length", "2307m of elevation
// gain") evenly. Every returned leg carries `kmEstimated: true` so the UI can
// warn the user to check against the official aid-station table.

const STATION_RE = /\b(?:Aid Station|Checkpoint|CP)\s*(\d+)\b/gi;
const WATER_RE   = /\b([A-Z][A-Za-z0-9]*(?:\s+[A-Z0-9][A-Za-z0-9]*){0,2})\s+water\s+(?:station|point)\b/g;
const BACK_RE    = /\b(back|return|returning|loop|turnaround|out-and-back|again|once more)\b/i;

function windowAfter(text, from, to) {
  return text.slice(from, Math.min(to, from + 140)).toLowerCase();
}

export function parseCourseNarrative(rawText) {
  const errors = [];
  if (!rawText || !rawText.trim()) {
    return { legs: [], stations: null, errors: ["No text provided."], meta: null };
  }
  const text = rawText.replace(/\s+/g, " ");

  // Race totals
  const totalKmM = text.match(/(\d+(?:\.\d+)?)\s*km?s?\s+in\s+length/i)
                || text.match(/being\s+(\d+(?:\.\d+)?)\s*km/i);
  const gainM    = text.match(/(\d[\d,]*)\s*m\s+of\s+elevation\s+gain/i);
  const totalKm   = totalKmM ? parseFloat(totalKmM[1]) : null;
  const totalGain = gainM ? parseInt(gainM[1].replace(/,/g, ""), 10) : null;

  // Collect every mention in reading order
  const mentions = [];
  let m;
  STATION_RE.lastIndex = 0;
  while ((m = STATION_RE.exec(text))) {
    mentions.push({ idx: m.index, end: m.index + m[0].length, key: `AS${m[1]}`, name: `Aid Station ${m[1]}`, water: false });
  }
  WATER_RE.lastIndex = 0;
  while ((m = WATER_RE.exec(text))) {
    const nm = m[1].replace(/^(The|At|To)\s+/, "");
    mentions.push({ idx: m.index, end: m.index + m[0].length, key: `W:${nm}`, name: `${nm} water station`, water: true });
  }
  mentions.sort((a, b) => a.idx - b.idx);

  if (mentions.length === 0) {
    return { legs: [], stations: null, meta: null,
      errors: ["No aid stations found. This importer looks for phrases like “Aid Station 3” or “Channel 6 water station”."] };
  }

  // Collapse restated mentions ("From AS1, … to AS1") but keep genuine
  // out-and-back / loop returns.
  const visits = [];
  mentions.forEach((mn, i) => {
    const prev = visits[visits.length - 1];
    if (prev && prev.key === mn.key) {
      const between = text.slice(prev.end, mn.idx);
      if (!BACK_RE.test(between)) { prev.end = mn.end; return; }
    }
    const nextIdx = mentions[i + 1] ? mentions[i + 1].idx : text.length;
    visits.push({ ...mn, ctx: windowAfter(text, mn.end, nextIdx) });
  });

  const toilet   = c => /\b(loo|loos|toilet|toilets)\b/.test(c);
  const dropBags = c => /drop bags?/.test(c);
  const crew     = c => /support crew|crew/.test(c);

  // Even split of totals as a placeholder
  const n = visits.length + 1; // + finish
  const kmEach   = totalKm   ? Math.round((totalKm / n) * 10) / 10 : 0;
  const gainEach = totalGain ? Math.round(totalGain / n) : 0;

  const legs = visits.map((v, i) => {
    const seen = visits.slice(0, i).filter(x => x.key === v.key).length;
    return {
      name: seen ? `${v.name} (visit ${seen + 1})` : v.name,
      km: kmEach, gainM: gainEach,
      stock: v.water ? "Water" : "",
      cutoff: null,
      kmEstimated: true,
      services: { supportCrew: crew(v.ctx), pacers: false, dropBags: dropBags(v.ctx), toilet: toilet(v.ctx) },
    };
  });
  legs.push({ name: "Finish", km: kmEach, gainM: gainEach, stock: "", cutoff: null, kmEstimated: true,
    services: { supportCrew: false, pacers: false, dropBags: false, toilet: false } });

  if (!totalKm) errors.push("Couldn't find the total race distance, so section distances are 0 — enter them below.");
  else errors.push(`Order and names come from the text. The description doesn't give distances between stations, so ${totalKm}km${totalGain ? ` and ${totalGain}m` : ""} were shared evenly across ${legs.length} legs. Please correct them from the official aid-station table.`);

  return { legs, stations: null, errors, meta: { totalKm, totalGain, estimated: true } };
}
