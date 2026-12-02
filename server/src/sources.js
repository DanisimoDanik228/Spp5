const sourceDefinitions = {
  OPEN_LIBRARY: {
    label: 'Open Library',
    homepage: 'https://openlibrary.org',
    share: 0.4,
  },
  INTERNET_ARCHIVE: {
    label: 'Internet Archive',
    homepage: 'https://archive.org',
    share: 0.4,
  },
  GUTENDEX: {
    label: 'Project Gutenberg (Gutendex)',
    homepage: 'https://gutendex.com',
    share: 0.2,
  },
};

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function fetchJson(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < 2) await sleep(250 * (2 ** attempt));
    }
  }
  throw lastError;
}

function cleanArray(value) {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value])
    .map((item) => typeof item === 'string' ? item.trim() : '')
    .filter(Boolean)
    .slice(0, 12);
}

function normalize({
  id, source, title, authors, subjects, description, year, language, downloads,
  url, coverUrl, mediaType = 'BOOK',
}) {
  const parsedYear = Number.parseInt(year, 10);
  return {
    id: `${source}:${id}`,
    externalId: String(id),
    source,
    title: String(title || 'Untitled').trim().slice(0, 500),
    authors: cleanArray(authors),
    subjects: cleanArray(subjects),
    description: typeof description === 'string' ? description.slice(0, 1200) : '',
    year: Number.isFinite(parsedYear) && parsedYear > 0 ? parsedYear : null,
    language: cleanArray(language)[0] ?? null,
    downloads: Number(downloads) || 0,
    url: url ?? null,
    coverUrl: coverUrl ?? null,
    mediaType,
    collectedAt: new Date().toISOString(),
  };
}

async function* openLibraryRecords(target) {
  let offset = 0;
  while (offset < target) {
    const limit = Math.min(100, target - offset);
    const query = new URLSearchParams({
      q: 'type:edition',
      fields: 'key,title,author_name,first_publish_year,subject,language,cover_i,edition_count',
      limit: String(limit),
      offset: String(offset),
    });
    const data = await fetchJson(`https://openlibrary.org/search.json?${query}`);
    const docs = data.docs ?? [];
    if (!docs.length) break;
    for (const doc of docs) {
      const key = doc.key?.split('/').pop();
      if (!key) continue;
      yield normalize({
        id: key,
        source: 'OPEN_LIBRARY',
        title: doc.title,
        authors: doc.author_name,
        subjects: doc.subject,
        year: doc.first_publish_year,
        language: doc.language,
        url: `https://openlibrary.org${doc.key}`,
        coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null,
      });
    }
    offset += docs.length;
    if (docs.length < limit) break;
    await sleep(150);
  }
}

async function* archiveRecords(target) {
  let page = 1;
  let collected = 0;
  while (collected < target) {
    const rows = Math.min(500, target - collected);
    const params = new URLSearchParams();
    params.set('q', 'mediatype:texts AND collection:(opensource OR internetarchivebooks)');
    for (const field of ['identifier', 'title', 'creator', 'year', 'subject', 'description', 'language']) {
      params.append('fl[]', field);
    }
    params.set('rows', String(rows));
    params.set('page', String(page));
    params.set('output', 'json');
    const data = await fetchJson(`https://archive.org/advancedsearch.php?${params}`);
    const docs = data.response?.docs ?? [];
    if (!docs.length) break;
    for (const doc of docs) {
      if (!doc.identifier) continue;
      yield normalize({
        id: doc.identifier,
        source: 'INTERNET_ARCHIVE',
        title: doc.title,
        authors: doc.creator,
        subjects: doc.subject,
        description: doc.description,
        year: doc.year,
        language: doc.language,
        url: `https://archive.org/details/${doc.identifier}`,
      });
    }
    collected += docs.length;
    page += 1;
    if (docs.length < rows) break;
    await sleep(150);
  }
}

async function* gutendexRecords(target) {
  let nextUrl = 'https://gutendex.com/books/';
  let collected = 0;
  while (nextUrl && collected < target) {
    const data = await fetchJson(nextUrl);
    for (const book of data.results ?? []) {
      const formats = book.formats ?? {};
      const image = formats['image/jpeg'];
      yield normalize({
        id: book.id,
        source: 'GUTENDEX',
        title: book.title,
        authors: book.authors?.map((author) => author.name),
        subjects: [...(book.subjects ?? []), ...(book.bookshelves ?? [])],
        language: book.languages,
        downloads: book.download_count,
        url: `https://www.gutenberg.org/ebooks/${book.id}`,
        coverUrl: image,
      });
      collected += 1;
      if (collected >= target) break;
    }
    nextUrl = data.next;
    await sleep(150);
  }
}

export const sourceAdapters = {
  OPEN_LIBRARY: openLibraryRecords,
  INTERNET_ARCHIVE: archiveRecords,
  GUTENDEX: gutendexRecords,
};

export function sourceInfo(source, count = 0, lastCollectedAt = null) {
  const definition = sourceDefinitions[source];
  if (!definition) return null;
  return {
    id: source,
    name: definition.label,
    homepage: definition.homepage,
    recordCount: count,
    lastCollectedAt,
  };
}

export function sourceQuota(source, totalTarget) {
  return Math.floor(totalTarget * sourceDefinitions[source].share);
}

export const sourceNames = Object.keys(sourceDefinitions);
