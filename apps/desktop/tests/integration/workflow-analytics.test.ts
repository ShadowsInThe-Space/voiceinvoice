import { beforeEach, expect, it, vi } from 'vitest';
import * as ipc from '../../electron/ipc/analytics-handlers';
import { WorkflowAnalyticsService } from '../../src/lib/database/workflow-analytics';
import type { PrismaClient } from '../../src/generated/prisma';

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $queryRawUnsafe: vi.fn(),
  $executeRawUnsafe: vi.fn(),
  workflowExecution: { findMany: vi.fn() },
}));
vi.mock('@/generated/prisma', () => ({
  PrismaClient: class {
    constructor() {
      Object.assign(this, db);
    }
  },
}));
vi.mock('../../electron/lib/database-path', () => ({
  getDatabaseUrl: () => 'file:fixture',
  logDatabaseConfig: vi.fn(),
}));
const service = new WorkflowAnalyticsService(db as unknown as PrismaClient);
const now = new Date('2026-03-01T10:00:00Z');
const summary = { total: 3, successful: 2, failed: 1, avgTime: 15.5 };
const intent = 'WORKFLOW_MAHNWESEN';
beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValue([]);
  db.$queryRawUnsafe.mockResolvedValue([]);
  db.workflowExecution.findMany.mockResolvedValue([]);
});
it('binds the intent separately and rounds IPC metrics for display', async () => {
  db.$queryRawUnsafe.mockResolvedValueOnce([summary]);
  const result = await ipc.getExecutionStatsHandler(now.toISOString(), now.toISOString(), intent);
  expect(result.data).toMatchObject({
    successRate: 66.7,
    avgExecutionTimeMs: 16,
    totalExecutions: 3,
  });
  expect(db.$queryRawUnsafe).toHaveBeenCalledWith(
    expect.stringContaining('workflowIntent = ?'),
    now.toISOString(),
    now.toISOString(),
    intent
  );
});
it('records metrics for each supported workflow, including zero and missing values', async () => {
  const data = {
    offeneMahnungenEuro: 0,
    ueberfaelligeCount: 1,
    verarbeiteteRechnungen: 2,
    erkannteSumme: 3,
    gematchteZahlungen: 4,
    offeneDifferenz: 5,
    umsatzMonat: 6,
    ausgabenMonat: 7,
    ablaufendeVertraege: 8,
  };
  for (const workflowIntent of [
    'WORKFLOW_MAHNWESEN',
    'WORKFLOW_RECHNUNGSEINGANG',
    'WORKFLOW_ZAHLUNGSABGLEICH',
    'WORKFLOW_MONATSREPORT',
    'WORKFLOW_VERTRAGS_ERINNERUNG',
    'WORKFLOW_LEAD_QUALIFIZIERUNG',
  ] as const) {
    for (const payload of [data, {}])
      await service.recordExecution({
        workflowIntent,
        workflowName: 'Demo',
        result: { success: true, executionTimeMs: 10, message: 'ok', data: payload },
      });
  }
  expect(db.$executeRawUnsafe).toHaveBeenCalledTimes(21);
  await service.recordExecution({
    workflowIntent: intent,
    workflowName: 'Demo',
    result: {
      success: false,
      message: 'offline',
      error: 'offline',
      errorType: 'TIMEOUT',
      executionTimeMs: 3,
    },
    params: {},
  });
  await service.recordKPI({
    workflowIntent: intent,
    metricName: 'test',
    metricValue: 0,
    metadata: { demo: true },
  });
  expect(db.$executeRawUnsafe).toHaveBeenCalledTimes(23);
});
it('aggregates only the chosen period, updating existing rows on retries', async () => {
  for (const period of ['daily', 'weekly', 'monthly'] as const) {
    for (const existing of [false, true]) {
      db.$queryRawUnsafe
        .mockResolvedValueOnce([{ workflowIntent: intent }])
        .mockResolvedValueOnce([summary])
        .mockResolvedValueOnce(existing ? [{}] : []);
      await service.updateAggregations(period);
      expect(db.$executeRawUnsafe.mock.lastCall?.[0]).toContain(
        existing ? 'UPDATE WorkflowAggregation' : 'INSERT INTO WorkflowAggregation'
      );
    }
    db.$queryRawUnsafe.mockResolvedValueOnce([{ periodStart: now.toISOString() }]);
    expect((await service.getAggregations(period))[0].periodStart).toEqual(now);
  }
  expect(await ipc.triggerAggregationHandler()).toMatchObject({ success: true });
});
it('reads history and computes rates with numeric database counts', async () => {
  const query = db.$queryRawUnsafe;
  query.mockResolvedValueOnce([{ success: 1, triggeredAt: now.toISOString() }]);
  expect(await service.getRecentExecutions(10, intent, true)).toEqual([
    { success: true, triggeredAt: now },
  ]);
  expect(await service.getRecentExecutions()).toEqual([]);
  query.mockResolvedValueOnce([{ recordedAt: now.toISOString() }]);
  expect((await service.getKPIHistory('demo'))[0].recordedAt).toEqual(now);
  query.mockResolvedValueOnce([{ metricValue: 12 }]);
  expect(await service.getLatestKPIs()).toMatchObject({
    offeneMahnungenEuro: 12,
    gematchteZahlungen: 0,
  });
  query.mockResolvedValueOnce([{ count: 4n, successCount: 3n, failureCount: 1n }]);
  expect((await service.getDailyExecutionCounts())[0]).toMatchObject({
    count: 4,
    successCount: 3,
    failureCount: 1,
  });
  for (const total of [0, 2]) {
    query.mockResolvedValueOnce([{ total, successful: 1 }]);
    expect((await service.getWorkflowSuccessRates())[0].successRate).toBe(total ? 50 : 0);
    query.mockResolvedValueOnce([{ count: total }]);
    expect((await service.getErrorTypeBreakdown())[0].percentage).toBe(total ? 100 : 0);
    query.mockResolvedValueOnce([{ total, successful: 1 }]);
    expect((await service.getExecutionStats(now, now)).successRate).toBe(total ? 50 : 0);
  }
});
it('maps KPI values and fills absent data from overdue invoices', async () => {
  db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 20, count: 2 }]);
  expect((await ipc.getWorkflowKPIsHandler()).data).toMatchObject({
    offeneMahnungenEuro: 20,
    ueberfaelligeVertraege: 2,
  });
  db.$queryRaw.mockResolvedValueOnce(
    [
      'offene_mahnungen_euro',
      'ueberfaellige_count',
      'gematchte_zahlungen',
      'verarbeitete_rechnungen',
    ].map((metricName) => ({ metricName, metricValue: 1 }))
  );
  expect(Object.values((await ipc.getWorkflowKPIsHandler()).data!)).toEqual([1, 1, 1, 1]);
  db.$queryRawUnsafe.mockResolvedValueOnce([{ total: 0 }]);
  expect((await ipc.getExecutionStatsHandler()).data?.successRate).toBe(0);
  db.$queryRaw.mockResolvedValueOnce([
    { date: new Date().toISOString().slice(0, 10), total: 2, successCount: 1, failureCount: 1 },
  ]);
  expect((await ipc.getDailyCountsHandler(2)).data?.map((row) => row.count)).toEqual([0, 2]);
  db.$queryRaw.mockResolvedValueOnce([summary, { total: 0 }]);
  expect((await ipc.getSuccessRatesHandler()).data?.map((row) => row.successRate)).toEqual([
    66.7, 0,
  ]);
  db.$queryRaw.mockResolvedValueOnce([{ count: 1 }, { count: 1, errorType: 'TIMEOUT' }]);
  expect((await ipc.getErrorBreakdownHandler()).data?.[0]).toMatchObject({
    percentage: 50,
    errorType: 'UNKNOWN',
  });
  db.workflowExecution.findMany.mockResolvedValue([{ triggeredAt: now }]);
  expect((await ipc.getRecentExecutionsHandler(2, intent)).data?.[0].triggeredAt).toBe(
    now.toISOString()
  );
});
it('treats a paid invoice and an undated invoice as current', async () => {
  db.$queryRaw.mockResolvedValueOnce([
    { dueAt: new Date(0), status: 'SENT' },
    { dueAt: new Date(0), status: 'PAID', customerName: 'Demo' },
    {},
  ]);
  expect((await ipc.getTimelineInvoicesHandler()).data?.map((row) => row.isOverdue)).toEqual([
    true,
    false,
    false,
  ]);
  db.$queryRaw.mockResolvedValueOnce([{ invoiceCount: 2n, totalRevenue: 100, paidCount: 1n }, {}]);
  expect((await ipc.getTopCustomersHandler()).data?.map((row) => row.totalRevenue)).toEqual([
    100, 0,
  ]);
});
it('reports failed reads across the IPC boundary', async () => {
  for (const read of [
    ipc.getWorkflowKPIsHandler,
    ipc.getExecutionStatsHandler,
    ipc.getDailyCountsHandler,
    ipc.getSuccessRatesHandler,
    ipc.getErrorBreakdownHandler,
    ipc.getRecentExecutionsHandler,
    ipc.getTimelineInvoicesHandler,
    ipc.getTopCustomersHandler,
    ipc.triggerAggregationHandler,
  ]) {
    for (const error of [new Error('offline'), null]) {
      for (const fn of [db.$queryRaw, db.$queryRawUnsafe, db.workflowExecution.findMany])
        fn.mockRejectedValue(error);
      expect((await read()).success).toBe(false);
    }
  }
});
