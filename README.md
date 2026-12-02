# Open Shelf

Open Shelf is a JavaScript client-server literature catalog. The React client talks to the Node.js backend exclusively through GraphQL at `/graphql`.

## Features

- Automated collection from Open Library, Internet Archive, and Project Gutenberg (Gutendex).
- A deduplicated PostgreSQL catalog with indexed full-text search and persistent named-volume storage.
- GraphQL search, source filtering, sorting, offset pagination, nested source metadata, related records, ingestion jobs, and runtime metrics.
- In-memory source/type/token indexes, bounded page sizes and request bodies, GraphQL depth limiting, upstream timeouts/retries, and per-client request rate limiting.
- Runtime metrics and structured per-request tracing with request IDs, response status, and latency.
- Responsive browser UI and a GraphiQL explorer in development.

## Run with Docker

Requires Docker Desktop with Docker Compose.

```sh
Copy-Item .env.example .env
docker compose up --build
```

The UI is available at `http://localhost:4173`; the GraphQL endpoint is `http://localhost:4000/graphql`. PostgreSQL starts first, applies the schema migration, and retains catalog records in the `postgres_data` volume. An empty catalog starts collecting up to 10,000 records automatically.

To stop the containers without deleting the database, run `docker compose down`. `docker compose down -v` also deletes the database volume and all collected records.

The credentials in `.env.example` are for local development only. Change `POSTGRES_PASSWORD` before exposing the service outside your machine.

## Run the app from source

Requires Node.js 20 or newer. Start PostgreSQL with `docker compose up -d db`, then run:

```sh
npm install
npm run dev
```

The Vite UI is available at `http://localhost:5173`; the GraphQL endpoint is `http://localhost:4000/graphql`. The host development server reads `DATABASE_URL` from `.env`.
GraphiQL is available at the GraphQL endpoint in development mode.

For a local production run, use `npm run build` followed by `npm start`; the UI is served at `http://localhost:4173`.

Useful settings:

- `PORT` — GraphQL server port (default `4000`)
- `DATABASE_URL` — PostgreSQL connection string
- `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` — alternative PostgreSQL connection settings
- `DB_POOL_SIZE` — maximum PostgreSQL connections (default `20`)
- `RATE_LIMIT_PER_MINUTE` — maximum GraphQL requests per client IP (default `120`)
- `AUTO_INGEST=false` — disable automatic collection on first startup
- `NODE_ENV=production` — disable GraphiQL and mask internal error details

## GraphQL examples

```graphql
query FindBooks {
  records(
    filter: { search: "astronomy", source: OPEN_LIBRARY }
    sortBy: YEAR
    order: DESC
    offset: 0
    limit: 20
  ) {
    totalCount
    hasNextPage
    items {
      title
      year
      authors
      sourceInfo { name homepage recordCount }
      related(first: 3) { title subjects }
    }
  }
}
```

```graphql
mutation Collect {
  startIngestion(target: 10000) {
    id
    status
    target
  }
}
```

Run focused tests with `npm test` and create the production client bundle with `npm run build`.
