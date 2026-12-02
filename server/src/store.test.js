import test from 'node:test';
import assert from 'node:assert/strict';
import { CatalogStore } from './store.js';

function createPool() {
  const queries = [];
  return {
    queries,
    async query(text, values = []) {
      queries.push({ text, values });
      if (text.includes('total_count')) return { rows: [{ total_count: 3 }] };
      if (text.includes('GROUP BY source')) {
        return { rows: [{ source: 'OPEN_LIBRARY', count: 2 }] };
      }
      if (text.includes('INSERT INTO catalog_records')) return { rowCount: 2, rows: [] };
      if (text.includes('SELECT * FROM catalog_records')) {
        return {
          rows: [{
            id: 'OPEN_LIBRARY:1',
            external_id: '1',
            source: 'OPEN_LIBRARY',
            title: 'Moon Atlas',
            authors: ['Ada North'],
            subjects: ['Astronomy'],
            description: 'A field guide.',
            year: 1920,
            language: 'eng',
            downloads: 0,
            url: 'https://example.test/book',
            cover_url: null,
            media_type: 'BOOK',
            collected_at: new Date('2024-01-01T00:00:00.000Z'),
          }],
        };
      }
      return { rows: [] };
    },
    async end() {},
  };
}

test('builds parameterized SQL for filtering, sorting, and pagination', async () => {
  const pool = createPool();
  const store = new CatalogStore(pool);

  const result = await store.list({
    source: 'OPEN_LIBRARY',
    search: 'moon atlas',
    yearFrom: 1900,
    sortBy: 'year',
    order: 'DESC',
    offset: 2,
    limit: 10,
  });

  assert.equal(result.totalCount, 3);
  assert.equal(result.items[0].id, 'OPEN_LIBRARY:1');
  assert.equal(result.items[0].collectedAt, '2024-01-01T00:00:00.000Z');
  assert.deepEqual(pool.queries[0].values, ['OPEN_LIBRARY', 1900, 'moon atlas']);
  assert.match(pool.queries[1].text, /search_document @@ plainto_tsquery\('simple', \$3\)/);
  assert.match(pool.queries[1].text, /ORDER BY year DESC NULLS LAST, id ASC/);
  assert.match(pool.queries[1].text, /LIMIT \$4 OFFSET \$5/);
  assert.deepEqual(pool.queries[1].values, ['OPEN_LIBRARY', 1900, 'moon atlas', 10, 2]);
});

test('inserts batches idempotently and returns the inserted row count', async () => {
  const pool = createPool();
  const store = new CatalogStore(pool);
  const record = {
    id: 'OPEN_LIBRARY:1',
    externalId: '1',
    source: 'OPEN_LIBRARY',
    title: 'Moon Atlas',
    authors: ['Ada North'],
    subjects: ['Astronomy'],
    description: 'A field guide.',
    year: 1920,
    language: 'eng',
    downloads: 0,
    url: 'https://example.test/book',
    coverUrl: null,
    mediaType: 'BOOK',
    collectedAt: '2024-01-01T00:00:00.000Z',
  };

  assert.equal(await store.addMany([record, record]), 2);
  assert.match(pool.queries[0].text, /ON CONFLICT \(id\) DO NOTHING/);
  assert.match(pool.queries[0].text, /to_tsvector\(\s*'simple'/);
  assert.deepEqual(JSON.parse(pool.queries[0].values[0]), [
    {
      id: 'OPEN_LIBRARY:1',
      external_id: '1',
      source: 'OPEN_LIBRARY',
      title: 'Moon Atlas',
      authors: ['Ada North'],
      subjects: ['Astronomy'],
      description: 'A field guide.',
      year: 1920,
      language: 'eng',
      downloads: 0,
      url: 'https://example.test/book',
      cover_url: null,
      media_type: 'BOOK',
      collected_at: '2024-01-01T00:00:00.000Z',
    },
    {
      id: 'OPEN_LIBRARY:1',
      external_id: '1',
      source: 'OPEN_LIBRARY',
      title: 'Moon Atlas',
      authors: ['Ada North'],
      subjects: ['Astronomy'],
      description: 'A field guide.',
      year: 1920,
      language: 'eng',
      downloads: 0,
      url: 'https://example.test/book',
      cover_url: null,
      media_type: 'BOOK',
      collected_at: '2024-01-01T00:00:00.000Z',
    },
  ]);
  assert.equal(await store.addMany([]), 0);
  assert.equal(pool.queries.length, 1);
});

test('caches source counts until a successful insert invalidates them', async () => {
  const pool = createPool();
  const store = new CatalogStore(pool);

  assert.deepEqual(await store.countBySource(), [{ source: 'OPEN_LIBRARY', count: 2 }]);
  await store.countBySource();
  assert.equal(pool.queries.length, 1);

  await store.addMany([{ id: 'new-record' }]);
  await store.countBySource();
  assert.equal(pool.queries.length, 3);
});
