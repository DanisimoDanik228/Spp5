import { useCallback, useEffect, useState } from 'react';

const PAGE_SIZE = 24;
const SOURCES = [
  { value: 'OPEN_LIBRARY', label: 'Open Library' },
  { value: 'INTERNET_ARCHIVE', label: 'Internet Archive' },
  { value: 'GUTENDEX', label: 'Project Gutenberg' },
];

async function graphql(query, variables = {}) {
  const response = await fetch('/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length) {
    throw new Error(payload.errors?.[0]?.message ?? `Request failed (${response.status})`);
  }
  return payload.data;
}

function App() {
  const [records, setRecords] = useState([]);
  const [sources, setSources] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [job, setJob] = useState(null);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [sortBy, setSortBy] = useState('TITLE');
  const [order, setOrder] = useState('ASC');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await graphql(`
        query Catalog($filter: RecordFilter, $sortBy: SortField, $order: SortOrder, $offset: Int, $limit: Int) {
          records(filter: $filter, sortBy: $sortBy, order: $order, offset: $offset, limit: $limit) {
            totalCount offset limit hasNextPage
            items { id title authors subjects year source language coverUrl url }
          }
          sources { id name homepage recordCount }
          metrics { catalogRecords ingestionRunning totalRequests averageLatencyMs }
          latestIngestion { id status added target errors }
        }
      `, {
        filter: { search: search || null, source: source || null },
        sortBy,
        order,
        offset,
        limit: PAGE_SIZE,
      });
      setPage(data.records);
      setRecords(data.records.items);
      setSources(data.sources);
      setMetrics(data.metrics);
      setJob(data.latestIngestion);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }, [search, source, sortBy, order, offset]);

  useEffect(() => {
    const timer = setTimeout(loadCatalog, 250);
    return () => clearTimeout(timer);
  }, [loadCatalog]);

  useEffect(() => {
    if (!job || !['RUNNING', 'IDLE'].includes(job.status)) return undefined;
    const timer = setInterval(loadCatalog, 3000);
    return () => clearInterval(timer);
  }, [job, loadCatalog]);

  async function startIngestion() {
    setError('');
    try {
      const data = await graphql(`
        mutation StartIngestion($target: Int!) {
          startIngestion(target: $target) { id status target }
        }
      `, { target: 10000 });
      setJob(data.startIngestion);
      loadCatalog();
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  function changeSort(value) {
    const [field, direction] = value.split(':');
    setSortBy(field);
    setOrder(direction);
    setOffset(0);
  }

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Open Shelf home">
          <span className="brand-mark">O</span>
          <span>open shelf<span className="brand-period">.</span></span>
        </a>
        <div className="topbar-right">
          <span className="live-dot" />
          <span>LIVE CATALOG</span>
          <span className="topbar-divider" />
          <span>{metrics?.catalogRecords?.toLocaleString() ?? '—'} TITLES</span>
        </div>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow"><span>01</span> &nbsp;OPEN KNOWLEDGE INDEX</p>
          <h1>Stories, collected<br />from <em>everywhere.</em></h1>
          <p className="hero-subtitle">A living catalog of books and texts, brought together from public digital libraries.</p>
          <div className="source-chips">
            {SOURCES.map((item, index) => (
              <span className="source-chip" key={item.value}>
                <span className={`source-symbol source-${index}`} />
                {item.label}
              </span>
            ))}
          </div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="sun-disc" />
          <div className="book-stack stack-back"><span /></div>
          <div className="book-stack stack-middle"><span /></div>
          <div className="book-stack stack-front"><span /></div>
          <div className="art-caption">THE WORLD'S<br />OPEN LIBRARY</div>
        </div>
      </section>

      <section className="catalog-section">
        <div className="section-heading">
          <div>
            <p className="eyebrow"><span>02</span> &nbsp;DISCOVER</p>
            <h2>The catalog<span className="brand-period">.</span></h2>
          </div>
          <div className="result-count">
            <strong>{(page?.totalCount ?? 0).toLocaleString()}</strong>
            <span>matching records</span>
          </div>
        </div>

        <div className="toolbar">
          <label className="searchbox">
            <span className="search-icon" aria-hidden="true" />
            <input
              type="search"
              placeholder="Search titles, authors, subjects..."
              value={search}
              onChange={(event) => { setSearch(event.target.value); setOffset(0); }}
            />
            <kbd>↵</kbd>
          </label>
          <select aria-label="Filter by source" value={source} onChange={(event) => { setSource(event.target.value); setOffset(0); }}>
            <option value="">All sources</option>
            {SOURCES.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}
          </select>
          <select aria-label="Sort records" value={`${sortBy}:${order}`} onChange={(event) => changeSort(event.target.value)}>
            <option value="TITLE:ASC">Title A—Z</option>
            <option value="TITLE:DESC">Title Z—A</option>
            <option value="YEAR:DESC">Newest first</option>
            <option value="YEAR:ASC">Oldest first</option>
            <option value="DOWNLOADS:DESC">Most downloaded</option>
          </select>
        </div>

        {error && <div className="error-banner" role="alert">{error}</div>}
        {loading && records.length === 0 ? (
          <div className="empty-state"><span className="spinner" />Loading the collection...</div>
        ) : records.length ? (
          <>
            <div className="record-grid">
              {records.map((record, index) => (
                <article className="record-card" key={record.id}>
                  <div className={`cover cover-${index % 6}`}>
                    {record.coverUrl ? <img src={record.coverUrl} loading="lazy" alt="" /> : <span className="cover-initial">{record.title.slice(0, 1)}</span>}
                    <span className="cover-year">{record.year ?? '—'}</span>
                  </div>
                  <div className="record-info">
                    <div className="record-source">{SOURCES.find((item) => item.value === record.source)?.label ?? record.source}</div>
                    <h3 title={record.title}>{record.title}</h3>
                    <p className="record-author">{record.authors?.join(', ') || 'Unknown author'}</p>
                    <div className="record-footer">
                      <span>{record.language?.toUpperCase() ?? '—'}</span>
                      <a href={record.url} target="_blank" rel="noreferrer">VIEW SOURCE <span>↗</span></a>
                    </div>
                  </div>
                </article>
              ))}
            </div>
            <div className="pagination">
              <span>Showing {page.offset + 1}–{Math.min(page.offset + page.items.length, page.totalCount)} of {page.totalCount.toLocaleString()}</span>
              <div>
                <button disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>← Previous</button>
                <button disabled={!page.hasNextPage || loading} onClick={() => setOffset(offset + PAGE_SIZE)}>Next →</button>
              </div>
            </div>
          </>
        ) : (
          <div className="empty-state">
            <span className="empty-mark">∅</span>
            <strong>{loading ? 'Searching...' : 'No records found'}</strong>
            <span>Try a different search or collect data from the connected sources.</span>
          </div>
        )}
      </section>

      <section className="collection-strip">
        <div>
          <p className="eyebrow"><span>03</span> &nbsp;COLLECTION STATUS</p>
          <h2>One index.<br /><em>Three open sources.</em></h2>
        </div>
        <div className="source-status-list">
          {sources.map((item) => (
            <div className="source-status" key={item.id}>
              <div><span className="status-indicator" /><strong>{item.name}</strong></div>
              <span>{item.recordCount.toLocaleString()} records</span>
            </div>
          ))}
          <button className="ingest-button" onClick={startIngestion} disabled={metrics?.ingestionRunning}>
            {metrics?.ingestionRunning ? 'COLLECTION IN PROGRESS…' : '↻ &nbsp; COLLECT 10,000 RECORDS'}
          </button>
          {job && <p className="job-status">Last job: {job.status.toLowerCase()} · {job.added.toLocaleString()} added{job.errors?.length ? ` · ${job.errors.length} source error(s)` : ''}</p>}
        </div>
      </section>

      <footer>
        <span>OPEN SHELF <span className="brand-period">·</span> OPEN DATA, OPEN BOOKS</span>
        <span>GRAPHQL API &nbsp;·&nbsp; {metrics?.averageLatencyMs ?? 0} MS AVG</span>
      </footer>
    </main>
  );
}

export default App;
