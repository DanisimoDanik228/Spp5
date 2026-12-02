import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const migrationPath = new URL('./migrations/001_catalog.sql', import.meta.url);
const sortColumns = {
  title: 'title',
  year: 'year',
  downloads: 'downloads',
};

function mapRecord(row) {
  return {
    id: row.id,
    externalId: row.external_id,
    source: row.source,
    title: row.title,
    authors: row.authors,
    subjects: row.subjects,
    description: row.description,
    year: row.year,
    language: row.language,
    downloads: row.downloads,
    url: row.url,
    coverUrl: row.cover_url,
    mediaType: row.media_type,
    collectedAt: row.collected_at instanceof Date ? row.collected_at.toISOString() : row.collected_at,
  };
}

export class CatalogStore {
  #pool;
  #sourceCountsCache = null;
  #sourceCountsVersion = 0;

  constructor(pool) {
    this.#pool = pool;
  }

  async initialize() {
    const migration = await readFile(fileURLToPath(migrationPath), 'utf8');
    await this.#pool.query(migration);
  }

  async count() {
    const result = await this.#pool.query('SELECT COUNT(*)::int AS count FROM catalog_records');
    return result.rows[0].count;
  }

  async addMany(records) {
    if (!records.length) return 0;

    const databaseRecords = records.map((record) => ({
      id: record.id,
      external_id: record.externalId,
      source: record.source,
      title: record.title,
      authors: record.authors,
      subjects: record.subjects,
      description: record.description,
      year: record.year,
      language: record.language,
      downloads: record.downloads,
      url: record.url,
      cover_url: record.coverUrl,
      media_type: record.mediaType,
      collected_at: record.collectedAt,
    }));

    const result = await this.#pool.query(
      `INSERT INTO catalog_records (
        id, external_id, source, title, authors, subjects, description, year,
        language, downloads, url, cover_url, media_type, collected_at, search_document
      )
      SELECT
        record.id, record.external_id, record.source, record.title, record.authors,
        record.subjects, record.description, record.year, record.language,
        record.downloads, record.url, record.cover_url, record.media_type,
        record.collected_at,
        to_tsvector(
          'simple',
          concat_ws(
            ' ',
            record.title,
            array_to_string(record.authors, ' '),
            array_to_string(record.subjects, ' '),
            record.description
          )
        )
      FROM jsonb_to_recordset($1::jsonb) AS record(
        id text, external_id text, source text, title text, authors text[],
        subjects text[], description text, year integer, language text,
        downloads integer, url text, cover_url text, media_type text,
        collected_at timestamptz
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING id`,
      [JSON.stringify(databaseRecords)],
    );

    if (result.rowCount) {
      this.#sourceCountsVersion += 1;
      this.#sourceCountsCache = null;
    }
    return result.rowCount;
  }

  async getById(id) {
    const result = await this.#pool.query('SELECT * FROM catalog_records WHERE id = $1', [id]);
    return result.rows[0] ? mapRecord(result.rows[0]) : null;
  }

  async list({
    search,
    source,
    mediaType,
    yearFrom,
    yearTo,
    sortBy = 'title',
    order = 'ASC',
    offset = 0,
    limit = 25,
  }) {
    const conditions = [];
    const values = [];
    const addCondition = (sql, value) => {
      values.push(value);
      conditions.push(sql.replace('?', `$${values.length}`));
    };

    if (source) addCondition('source = ?', source);
    if (mediaType) addCondition('media_type = ?', mediaType);
    if (yearFrom != null) addCondition('year >= ?', yearFrom);
    if (yearTo != null) addCondition('year <= ?', yearTo);
    if (search?.trim()) addCondition("search_document @@ plainto_tsquery('simple', ?)", search.trim());

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const countResult = await this.#pool.query(
      `SELECT COUNT(*)::int AS total_count FROM catalog_records ${where}`,
      values,
    );
    const column = sortColumns[sortBy] ?? sortColumns.title;
    const direction = order === 'DESC' ? 'DESC' : 'ASC';
    const pageValues = [...values, limit, offset];
    const pageResult = await this.#pool.query(
      `SELECT * FROM catalog_records ${where}
       ORDER BY ${column} ${direction} NULLS LAST, id ASC
       LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
      pageValues,
    );

    return {
      totalCount: countResult.rows[0].total_count,
      items: pageResult.rows.map(mapRecord),
    };
  }

  async countBySource() {
    if (this.#sourceCountsCache) return this.#sourceCountsCache;
    const version = this.#sourceCountsVersion;
    const pendingCounts = this.#pool.query(
      'SELECT source, COUNT(*)::int AS count FROM catalog_records GROUP BY source',
    ).then((result) => result.rows.map(({ source, count }) => ({ source, count })));
    this.#sourceCountsCache = pendingCounts;

    try {
      const counts = await pendingCounts;
      if (version !== this.#sourceCountsVersion && this.#sourceCountsCache === pendingCounts) {
        this.#sourceCountsCache = null;
      }
      return counts;
    } catch (error) {
      if (this.#sourceCountsCache === pendingCounts) this.#sourceCountsCache = null;
      throw error;
    }
  }

  close() {
    return this.#pool.end();
  }
}
