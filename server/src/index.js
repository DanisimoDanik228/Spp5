import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createYoga } from 'graphql-yoga';
import { GraphQLError } from 'graphql';
import { useValidationRule } from '@envelop/core';
import pg from 'pg';
import { CatalogStore } from './store.js';
import { createCatalogSchema } from './schema.js';

const { Pool } = pg;
const port = Number(process.env.PORT) || 4000;
const limitPerMinute = Number(process.env.RATE_LIMIT_PER_MINUTE) || 120;
if (!process.env.DATABASE_URL && !process.env.DB_HOST) {
  throw new Error('Set DATABASE_URL or DB_HOST to configure PostgreSQL. Copy .env.example to .env.');
}

const rateBuckets = new Map();
const metrics = {
  totalRequests: 0,
  failedRequests: 0,
  totalLatencyMs: 0,
  lastCollectedAt: {},
};

const logger = {
  info(fields, message) {
    console.log(JSON.stringify({ level: 'info', time: new Date().toISOString(), message, ...fields }));
  },
  error(fields, message) {
    console.error(JSON.stringify({ level: 'error', time: new Date().toISOString(), message, ...fields }));
  },
};

const pool = new Pool({
  ...(process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : {
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT) || 5432,
      database: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
    }),
  max: Number(process.env.DB_POOL_SIZE) || 20,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
});
pool.on('error', (error) => logger.error({ err: error }, 'Unexpected PostgreSQL pool error'));

const store = new CatalogStore(pool);
await store.initialize();
const schema = createCatalogSchema({ store, metrics, logger });
function maxDepthRule(context) {
  let depth = 0;
  let reported = false;
  return {
    SelectionSet: {
      enter() {
        depth += 1;
        if (depth > 8 && !reported) {
          reported = true;
          context.reportError(new GraphQLError('Query depth must not exceed 8'));
        }
      },
      leave() {
        depth -= 1;
      },
    },
  };
}

const yoga = createYoga({
  schema,
  graphqlEndpoint: '/graphql',
  graphiql: process.env.NODE_ENV !== 'production',
  maskedErrors: process.env.NODE_ENV === 'production',
  maxRequestBodySize: 1024 * 1024,
  plugins: [{
    onExecute({ args }) {
      const startedAt = performance.now();
      return {
        onExecuteDone({ result }) {
          metrics.totalRequests += 1;
          metrics.totalLatencyMs += performance.now() - startedAt;
          if (result.errors?.length) metrics.failedRequests += 1;
        },
      };
    },
  }, useValidationRule(maxDepthRule)],
});

const server = createServer((request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
  if (requestUrl.pathname !== '/graphql') {
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ errors: [{ message: 'Only /graphql is available' }] }));
    return;
  }

  const requestId = randomUUID();
  const requestStartedAt = performance.now();
  response.setHeader('x-request-id', requestId);
  response.once('finish', () => logger.info({
    requestId,
    method: request.method,
    statusCode: response.statusCode,
    durationMs: Number((performance.now() - requestStartedAt).toFixed(2)),
  }, 'GraphQL request completed'));

  const clientIp = request.socket.remoteAddress ?? 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(clientIp);
  if (!bucket || now - bucket.startedAt >= 60000) {
    rateBuckets.set(clientIp, { startedAt: now, count: 1 });
  } else if (bucket.count >= limitPerMinute) {
    response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '60' });
    response.end(JSON.stringify({ errors: [{ message: 'Request rate limit exceeded' }] }));
    return;
  } else {
    bucket.count += 1;
  }

  if (rateBuckets.size > 10000) {
    for (const [ip, entry] of rateBuckets) {
      if (now - entry.startedAt >= 60000) rateBuckets.delete(ip);
    }
  }
  yoga(request, response);
});

server.listen(port, () => {
  console.log(`GraphQL server listening on http://localhost:${port}/graphql`);
  if (process.env.AUTO_INGEST !== 'false' && store.size === 0) {
    fetch(`http://localhost:${port}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'mutation { startIngestion(target: 10000) { id status target } }',
      }),
    }).catch((error) => logger.error({ err: error }, 'Automatic ingestion could not start'));
  }
});

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down`);
  server.close(async () => {
    await store.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
