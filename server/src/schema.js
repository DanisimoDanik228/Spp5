import { createSchema } from 'graphql-yoga';
import { sourceInfo, sourceNames, sourceQuota, sourceAdapters } from './sources.js';

export const typeDefs = /* GraphQL */ `
  enum CatalogSource { OPEN_LIBRARY INTERNET_ARCHIVE GUTENDEX }
  enum MediaType { BOOK }
  enum SortField { TITLE YEAR DOWNLOADS }
  enum SortOrder { ASC DESC }

  input RecordFilter {
    search: String
    source: CatalogSource
    mediaType: MediaType
    yearFrom: Int
    yearTo: Int
  }

  type SourceInfo {
    id: CatalogSource!
    name: String!
    homepage: String!
    recordCount: Int!
    lastCollectedAt: String
  }

  type Record {
    id: ID!
    externalId: String!
    source: CatalogSource!
    title: String!
    authors: [String!]!
    subjects: [String!]!
    description: String!
    year: Int
    language: String
    downloads: Int!
    url: String
    coverUrl: String
    mediaType: MediaType!
    collectedAt: String!
    sourceInfo: SourceInfo!
    related(first: Int = 5): [Record!]!
  }

  type RecordPage {
    items: [Record!]!
    totalCount: Int!
    offset: Int!
    limit: Int!
    hasNextPage: Boolean!
  }

  enum IngestionStatus { IDLE RUNNING COMPLETED FAILED }
  type IngestionJob {
    id: ID!
    status: IngestionStatus!
    startedAt: String!
    finishedAt: String
    added: Int!
    target: Int!
    errors: [String!]!
  }

  type SourceCount {
    source: CatalogSource!
    count: Int!
  }

  type Metrics {
    uptimeSeconds: Int!
    totalRequests: Int!
    failedRequests: Int!
    averageLatencyMs: Float!
    catalogRecords: Int!
    ingestionRunning: Boolean!
    nodeVersion: String!
  }

  type Query {
    records(filter: RecordFilter, sortBy: SortField = TITLE, order: SortOrder = ASC, offset: Int = 0, limit: Int = 25): RecordPage!
    record(id: ID!): Record
    sources: [SourceInfo!]!
    latestIngestion: IngestionJob
    metrics: Metrics!
  }

  type Mutation {
    startIngestion(sources: [CatalogSource!], target: Int = 10000): IngestionJob!
  }
`;

const jobs = new Map();
let activeJobId = null;
let nextJobId = 1;

async function getSourceCounts(store) {
  const counts = await store.countBySource();
  return new Map(counts.map(({ source, count }) => [source, count]));
}

function getSourceQuotas(sources, target) {
  const totalShare = sources.reduce((sum, source) => sum + sourceQuota(source, 100), 0);
  let assigned = 0;
  return new Map(sources.map((source, index) => {
    const quota = index === sources.length - 1
      ? target - assigned
      : Math.floor(target * sourceQuota(source, 100) / totalShare);
    assigned += quota;
    return [source, quota];
  }));
}

function jobView(job) {
  return {
    id: job.id,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    added: job.added,
    target: job.target,
    errors: job.errors,
  };
}

export function createCatalogSchema({ store, metrics, logger }) {
  const schema = createSchema({
    typeDefs,
    resolvers: {
      Query: {
        records: async (_parent, { filter = {}, sortBy = 'TITLE', order = 'ASC', offset = 0, limit = 25 }) => {
          const safeLimit = Math.min(Math.max(limit, 1), 100);
          const safeOffset = Math.min(Math.max(offset, 0), 1000000);
          const result = await store.list({
            ...filter,
            sortBy: sortBy.toLowerCase(),
            order,
            offset: safeOffset,
            limit: safeLimit,
          });
          return {
            ...result,
            offset: safeOffset,
            limit: safeLimit,
            hasNextPage: safeOffset + result.items.length < result.totalCount,
          };
        },
        record: (_parent, { id }) => store.getById(id),
        sources: async () => {
          const counts = await getSourceCounts(store);
          return sourceNames.map((name) => {
            const count = counts.get(name) ?? 0;
            return sourceInfo(name, count, metrics.lastCollectedAt[name]);
          });
        },
        latestIngestion: () => {
          const latest = [...jobs.values()].at(-1);
          return latest ? jobView(latest) : null;
        },
        metrics: async () => ({
          uptimeSeconds: Math.floor(process.uptime()),
          totalRequests: metrics.totalRequests,
          failedRequests: metrics.failedRequests,
          averageLatencyMs: metrics.totalRequests
            ? Number((metrics.totalLatencyMs / metrics.totalRequests).toFixed(2))
            : 0,
          catalogRecords: await store.count(),
          ingestionRunning: activeJobId !== null,
          nodeVersion: process.version,
        }),
      },
      Record: {
        sourceInfo: async (record) => sourceInfo(
          record.source,
          (await getSourceCounts(store)).get(record.source) ?? 0,
          metrics.lastCollectedAt[record.source],
        ),
        related: async (record, { first = 5 }) => {
          const subject = record.subjects?.[0];
          if (!subject) return [];
          return (await store.list({ search: subject, limit: Math.min(Math.max(first, 1), 20) })).items
            .filter((candidate) => candidate.id !== record.id)
            .slice(0, first);
        },
      },
      Mutation: {
        startIngestion: (_parent, { sources, target }) => {
          if (activeJobId) return jobView(jobs.get(activeJobId));
          const selectedSources = sources?.length ? [...new Set(sources)] : sourceNames;
          if (!Number.isInteger(target) || target < 1 || target > 50000) {
            throw new Error('target must be between 1 and 50000');
          }
          const quotas = getSourceQuotas(selectedSources, target);
          const job = {
            id: `ingestion-${nextJobId++}`,
            status: 'RUNNING',
            startedAt: new Date().toISOString(),
            finishedAt: null,
            added: 0,
            target,
            errors: [],
          };
          jobs.set(job.id, job);
          activeJobId = job.id;
          void runIngestion(job, selectedSources, quotas);
          return jobView(job);
        },
      },
    },
  });

  async function runIngestion(job, selectedSources, quotas) {
    try {
      for (const source of selectedSources) {
        const adapter = sourceAdapters[source];
        if (!adapter) {
          job.errors.push(`${source}: unsupported source`);
          continue;
        }
        const quota = quotas.get(source);
        let batch = [];
        try {
          for await (const record of adapter(quota)) {
            batch.push(record);
            if (batch.length >= 250) {
              job.added += await store.addMany(batch);
              batch = [];
            }
          }
          if (batch.length) job.added += await store.addMany(batch);
          metrics.lastCollectedAt[source] = new Date().toISOString();
        } catch (error) {
          if (batch.length) {
            job.added += await store.addMany(batch);
            batch = [];
          }
          const message = `${source}: ${error.message}`;
          job.errors.push(message);
          logger.error({ err: error, source, jobId: job.id }, 'Source ingestion failed');
        }
      }
      job.status = job.errors.length ? (job.added ? 'COMPLETED' : 'FAILED') : 'COMPLETED';
    } catch (error) {
      job.errors.push(`Ingestion job failed: ${error.message}`);
      job.status = job.added ? 'COMPLETED' : 'FAILED';
      logger.error({ err: error, jobId: job.id }, 'Ingestion job failed');
    } finally {
      job.finishedAt = new Date().toISOString();
      activeJobId = null;
    }
  }
  return schema;
}
