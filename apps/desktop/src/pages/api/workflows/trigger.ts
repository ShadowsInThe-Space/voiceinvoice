/**
 * Workflow Trigger API Route
 *
 * Server-side proxy for triggering n8n workflows.
 * Keeps webhook URLs and credentials on the server side.
 *
 * @module api/workflows/trigger
 */

import { configuredWebhook } from '@/lib/server/webhook';
import type { NextApiRequest, NextApiResponse } from 'next';

/**
 * Available workflow types and their n8n webhook paths.
 * URLs come from environment variables - not exposed to client.
 */
const WORKFLOW_ENDPOINTS: Record<string, string | undefined> = {
  // Invoice workflows (German names matching n8n)
  RECHNUNGSEINGANG: process.env.N8N_WEBHOOK_RECHNUNGSEINGANG,
  MAHNWESEN: process.env.N8N_WEBHOOK_MAHNWESEN,

  // RAG Chat workflows
  CHAT: process.env.N8N_CHAT_WEBHOOK,
  INGEST: process.env.N8N_INGEST_WEBHOOK,

  // Mapped from voice command intents
  WORKFLOW_RECHNUNGSEINGANG: process.env.N8N_WEBHOOK_RECHNUNGSEINGANG,
  WORKFLOW_MAHNWESEN: process.env.N8N_WEBHOOK_MAHNWESEN,
};

/**
 * Request body for workflow trigger.
 */
interface TriggerRequest {
  /** Workflow type to trigger */
  workflow: string;
  /** Payload data for the workflow */
  payload?: Record<string, unknown>;
}

/**
 * Response from workflow trigger.
 */
interface TriggerResponse {
  success: boolean;
  message: string;
  data?: Record<string, unknown>;
  error?: string;
  executionTimeMs: number;
}

/**
 * Workflow trigger API endpoint.
 *
 * POST /api/workflows/trigger
 * Body: { workflow, payload }
 * Returns: { success, message, data?, error?, executionTimeMs }
 * @param req
 * @param res
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<TriggerResponse>
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({
      success: false,
      message: 'Method not allowed',
      executionTimeMs: 0,
    });
    return;
  }

  const startTime = Date.now();
  const { workflow, payload = {} }: TriggerRequest = req.body ?? {};

  // Validate workflow type
  if (!workflow || typeof workflow !== 'string') {
    res.status(400).json({
      success: false,
      message: 'Missing or invalid workflow parameter',
      executionTimeMs: Date.now() - startTime,
    });
    return;
  }

  const webhookUrl = configuredWebhook(WORKFLOW_ENDPOINTS[workflow]);

  if (!webhookUrl) {
    res.status(400).json({
      success: false,
      message: `Unbekannter Workflow: ${workflow}`,
      error: 'WORKFLOW_NOT_CONFIGURED',
      executionTimeMs: Date.now() - startTime,
    });
    return;
  }

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        workflow,
        triggeredAt: new Date().toISOString(),
        ...payload,
      }),
      signal: AbortSignal.timeout(30000),
      redirect: 'error',
    });

    if (response.ok) {
      const data = await response.json().catch(() => ({}));

      res.status(200).json({
        success: true,
        message: data.message || `Workflow ${workflow} erfolgreich ausgeführt`,
        data,
        executionTimeMs: Date.now() - startTime,
      });
      return;
    }

    res.status(response.status).json({
      success: false,
      message: 'Workflow fehlgeschlagen',
      error: 'HTTP ' + response.status,
      executionTimeMs: Date.now() - startTime,
    });
  } catch (error) {
    const timeout = error instanceof Error && error.name === 'TimeoutError';
    res.status(500).json({
      success: false,
      message: timeout
        ? 'Workflow-Ausführung hat zu lange gedauert.'
        : 'n8n Server ist nicht erreichbar.',
      error: timeout ? 'timeout' : 'network',
      executionTimeMs: Date.now() - startTime,
    });
  }
}
