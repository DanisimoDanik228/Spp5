CREATE TABLE IF NOT EXISTS catalog_records (
  id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('OPEN_LIBRARY', 'INTERNET_ARCHIVE', 'GUTENDEX')),
  title TEXT NOT NULL,
  authors TEXT[] NOT NULL DEFAULT '{}',
  subjects TEXT[] NOT NULL DEFAULT '{}',
  description TEXT NOT NULL DEFAULT '',
  year INTEGER,
  language TEXT,
  downloads INTEGER NOT NULL DEFAULT 0,
  url TEXT,
  cover_url TEXT,
  media_type TEXT NOT NULL DEFAULT 'BOOK',
  collected_at TIMESTAMPTZ NOT NULL,
  search_document TSVECTOR NOT NULL
);

CREATE INDEX IF NOT EXISTS catalog_records_source_idx ON catalog_records (source);
CREATE INDEX IF NOT EXISTS catalog_records_media_type_idx ON catalog_records (media_type);
CREATE INDEX IF NOT EXISTS catalog_records_year_idx ON catalog_records (year);
CREATE INDEX IF NOT EXISTS catalog_records_title_idx ON catalog_records (title);
CREATE INDEX IF NOT EXISTS catalog_records_downloads_idx ON catalog_records (downloads DESC);
CREATE INDEX IF NOT EXISTS catalog_records_search_idx ON catalog_records USING GIN (search_document);
