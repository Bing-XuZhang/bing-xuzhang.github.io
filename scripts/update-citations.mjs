// Fetches the Google Scholar profile and updates the citation count and
// h-index in content/publications.md. Only the digits inside "cited **N**
// times" and "h-index of **N**" are touched; every other part of the file is
// left byte-for-byte identical.
//
// Behavior:
//  - Uses SerpAPI when SERPAPI_KEY is set (reliable), otherwise scrapes the
//    profile page directly (may be blocked by Google from datacenter IPs).
//  - Both stats come from the same single request/fetch.
//  - On success with a new number: rewrites the file and sets output
//    "changed=true" so the workflow commits the update.
//  - On success with the same numbers: no change, exit 0.
//  - On fetch/parse failure: emits a warning annotation and exits 0 without
//    touching anything, so a blocked run never breaks or alters the site.

import { readFile, writeFile } from 'node:fs/promises';

const SCHOLAR_USER = process.env.SCHOLAR_USER || '5VqeNC4AAAAJ';
const FILE = 'content/publications.md';
const CITED_RE = /cited \*\*\d+\*\* times/;
const HINDEX_RE = /h-index of \*\*\d+\*\*/;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(url, attempts = 3) {
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en' },
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) return await res.text();
      console.log(`attempt ${i}: HTTP ${res.status}`);
    } catch (e) {
      console.log(`attempt ${i}: ${e.message}`);
    }
    if (i < attempts) await sleep(15000);
  }
  throw new Error('all fetch attempts failed');
}

async function statsFromSerpApi(key) {
  const json = await fetchWithRetry(
    `https://serpapi.com/search.json?engine=google_scholar_author&author_id=${SCHOLAR_USER}&hl=en&no_cache=true&api_key=${key}`
  );
  const data = JSON.parse(json);
  const table = data?.cited_by?.table;
  const citations = table?.[0]?.citations?.all;
  const hindex = table?.[1]?.h_index?.all;
  if (!citations || !hindex) throw new Error('stats not found in SerpAPI response');
  return { citations: String(citations), hindex: String(hindex) };
}

async function statsFromScholar() {
  const html = await fetchWithRetry(
    `https://scholar.google.com/citations?hl=en&user=${SCHOLAR_USER}`
  );
  if (html.includes('CAPTCHA') || html.includes('not a robot')) {
    throw new Error('blocked by CAPTCHA');
  }
  const c = html.match(/Citations<\/a><\/td>\s*<td class="gsc_rsb_std">([\d,]+)</);
  const h = html.match(/h-index<\/a><\/td>\s*<td class="gsc_rsb_std">(\d+)</);
  if (!c || !h) throw new Error('stat patterns not found in profile page');
  return { citations: c[1].replace(/,/g, ''), hindex: h[1] };
}

try {
  const source = process.env.SERPAPI_KEY ? 'serpapi' : 'direct';
  const { citations, hindex } = process.env.SERPAPI_KEY
    ? await statsFromSerpApi(process.env.SERPAPI_KEY)
    : await statsFromScholar();
  console.log(`source=${source} citations=${citations} h-index=${hindex}`);

  let md = await readFile(FILE, 'utf8');
  if (!CITED_RE.test(md)) throw new Error('"cited **N** times" not found in publications.md');
  if (!HINDEX_RE.test(md)) throw new Error('"h-index of **N**" not found in publications.md');
  const curCited = (md.match(/\*\*(\d+)\*\* times/) || [])[1];
  const curH = (md.match(/h-index of \*\*(\d+)\*\*/) || [])[1];
  const notes = [];
  if (curCited !== citations) {
    md = md.replace(CITED_RE, `cited **${citations}** times`);
    notes.push(`citations ${curCited} -> ${citations}`);
  }
  if (curH !== hindex) {
    md = md.replace(HINDEX_RE, `h-index of **${hindex}**`);
    notes.push(`h-index ${curH} -> ${hindex}`);
  }
  if (notes.length === 0) {
    console.log(`unchanged (citations=${citations}, h-index=${hindex}); nothing to do`);
  } else {
    await writeFile(FILE, md);
    console.log(`updated ${notes.join('; ')}`);
    if (process.env.GITHUB_OUTPUT) {
      const { appendFile } = await import('node:fs/promises');
      await appendFile(process.env.GITHUB_OUTPUT, 'changed=true\n');
    }
  }
} catch (e) {
  console.warn(`::warning::Stat update skipped: ${e.message}. The site is left unchanged.`);
}
