import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useInvoiceTimeline } from '../../src/hooks/use-invoice-timeline';
import { useWorkflowAnalytics } from '../../src/hooks/use-workflow-analytics';
const request = vi.fn();
const invoices = [
  { isOverdue: true, total: 35 },
  { daysUntilDue: 1 },
  { daysUntilDue: -2 },
  { daysUntilDue: 90 },
];
const good = { success: true, data: [] };
const bad = { success: false, error: { message: 'unavailable' } };
const analytics = {
  getKPIs: vi.fn(),
  getStats: vi.fn(),
  getDailyCounts: vi.fn(),
  getSuccessRates: vi.fn(),
  getErrorBreakdown: vi.fn(),
  getRecentExecutions: vi.fn(),
  getTopCustomers: vi.fn(),
  getTimelineInvoices: vi.fn(),
  triggerAggregation: vi.fn(),
};
beforeEach(() => {
  vi.stubGlobal('voiceinvoice', undefined);
  vi.stubGlobal('fetch', request);
  request.mockReset();
  for (const fn of Object.values(analytics)) fn.mockReset().mockResolvedValue(good);
});
afterEach(() => vi.unstubAllGlobals());
it('splits overdue and upcoming invoices and limits the customer list', async () => {
  request.mockResolvedValueOnce(
    Response.json({ success: true, data: { timelineInvoices: invoices, topCustomers: [1, 2] } })
  );
  const { result } = renderHook(() => useInvoiceTimeline({ topCustomerLimit: 1 }));
  await waitFor(() => expect(result.current.state.loading).toBe(false));
  expect(result.current.state).toMatchObject({
    overdueCount: 1,
    totalOverdueAmount: 35,
    upcomingInvoices: [invoices[1]],
    topCustomers: [1],
  });
  request.mockResolvedValueOnce(Response.json({ success: true, data: {} }));
  await act(() => result.current.refresh());
  expect(result.current.state.timelineInvoices).toEqual([]);
});
it('uses Electron when the HTTP timeline is unavailable and reports errors', async () => {
  vi.stubGlobal('voiceinvoice', { analytics });
  request
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementation(async () => Response.json({ success: false }));
  analytics.getTimelineInvoices.mockResolvedValueOnce({ success: true, data: invoices });
  const { result } = renderHook(() => useInvoiceTimeline({ autoRefresh: false }));
  await waitFor(() => expect(result.current.state.overdueCount).toBe(1));
  for (const fn of [analytics.getTopCustomers, analytics.getTimelineInvoices]) {
    fn.mockResolvedValueOnce(bad);
    await act(() => result.current.refresh());
    expect(result.current.state.error).toBe('unavailable');
  }
  analytics.getTopCustomers.mockRejectedValueOnce(new Error('failed'));
  await act(() => result.current.refresh());
  expect(result.current.state.error).toBe('failed');
});
it('derives workflow success and latency from REST results', async () => {
  request.mockResolvedValueOnce(
    Response.json({
      success: true,
      data: {
        kpis: {
          offeneMahnungenEuro: 3,
          verarbeiteteRechnungen: 5,
          gematchteZahlungen: 2,
          ueberfaelligeVertraege: 4,
        },
        dailyCounts: [],
        successRates: [],
        errorBreakdown: [],
        recentExecutions: [
          { success: true, executionTimeMs: 100 },
          { success: false, executionTimeMs: 200 },
        ],
      },
    })
  );
  const { result } = renderHook(() => useWorkflowAnalytics());
  await waitFor(() => expect(result.current.state.loading).toBe(false));
  expect(result.current.state.stats).toMatchObject({ successRate: 50, avgExecutionTimeMs: 150 });
  await act(() => result.current.triggerAggregation());
  request.mockResolvedValueOnce(Response.json({ success: true, data: {} }));
  await act(() => result.current.refresh());
  expect(result.current.state.stats?.successRate).toBe(0);
  for (const status of [200, 503]) {
    request.mockResolvedValueOnce(Response.json({ success: false }, { status }));
    await act(() => result.current.refresh());
    expect(result.current.state.error).toBeTruthy();
  }
});
it('refreshes IPC metrics after aggregation and propagates the first failed result', async () => {
  vi.stubGlobal('voiceinvoice', { analytics });
  const { result } = renderHook(() => useWorkflowAnalytics({ autoRefresh: false }));
  await waitFor(() => expect(result.current.state.loading).toBe(false));
  for (const fn of Object.values(analytics)) fn.mockResolvedValue(bad);
  await act(() => result.current.triggerAggregation());
  expect(analytics.getKPIs).toHaveBeenCalledTimes(2);
  expect(result.current.state.error).toBe('unavailable');
  analytics.getStats.mockRejectedValueOnce(new Error('stats failed'));
  await act(() => result.current.refresh());
  expect(result.current.state.error).toBe('stats failed');
  analytics.triggerAggregation.mockRejectedValueOnce(new Error('offline'));
  await act(() => result.current.triggerAggregation());
  expect(result.current.state.loading).toBe(false);
});
