/**
 * Document Upload API Route
 *
 * Forwards documents to n8n for ingestion into Supabase Vector DB.
 * Also stores locally for backup.
 *
 * @module api/documents/upload
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import formidable from 'formidable';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { configuredWebhook } from '@/lib/server/webhook';

// Disable default body parser to handle multipart form data
export const config = {
  api: {
    bodyParser: false,
  },
};

interface UploadResponse {
  success: boolean;
  message: string;
  documentId?: string;
  filename?: string;
  n8nResponse?: unknown;
}

// Documents storage directory (local backup)
const DOCUMENTS_DIR = path.join(
  process.env.VOICEINVOICE_DATA_DIR || path.join(process.cwd(), 'data'),
  'documents'
);

// n8n Ingest Webhook URL
const N8N_INGEST_URL = configuredWebhook(process.env.N8N_INGEST_WEBHOOK);

/**
 * Ensures the documents directory exists.
 */
function ensureDocumentsDir(): void {
  if (!fs.existsSync(DOCUMENTS_DIR)) {
    fs.mkdirSync(DOCUMENTS_DIR, { recursive: true });
  }
}

/**
 * Handles document upload, stores locally and forwards to n8n.
 *
 * POST /api/documents/upload
 * Body: multipart/form-data with 'file' field
 *
 * @param req - Next.js API request
 * @param res - Next.js API response
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<UploadResponse>
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, message: 'Method not allowed' });
    return;
  }

  let temporaryFile: string | undefined;
  try {
    ensureDocumentsDir();

    // Parse multipart form data
    const form = formidable({
      maxFiles: 1,
      maxFileSize: 50 * 1024 * 1024, // 50MB max
    });

    const [, files] = await form.parse(req);
    const file = files.file?.[0];

    if (!file) {
      res.status(400).json({ success: false, message: 'No file provided' });
      return;
    }

    temporaryFile = file.filepath;
    // Generate unique document ID
    const documentId = randomUUID();
    const originalFilename = file.originalFilename || 'document';
    const extension = path.extname(originalFilename);
    const storedFilename = `${documentId}${extension}`;
    const destPath = path.join(DOCUMENTS_DIR, storedFilename);

    // Store locally as backup
    fs.copyFileSync(file.filepath, destPath);

    // Store metadata
    const metadataPath = path.join(DOCUMENTS_DIR, `${documentId}.json`);
    const metadata = {
      id: documentId,
      originalFilename,
      storedFilename,
      mimeType: file.mimetype,
      size: file.size,
      uploadedAt: new Date().toISOString(),
    };
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));

    let n8nResponse: unknown = null;
    if (N8N_INGEST_URL) {
      try {
        const body = new FormData();
        body.set(
          'file',
          new Blob([new Uint8Array(await fs.promises.readFile(destPath))], {
            type: file.mimetype || 'application/octet-stream',
          }),
          originalFilename
        );
        body.set('documentId', documentId);
        body.set('filename', originalFilename);
        const response = await fetch(N8N_INGEST_URL, {
          method: 'POST',
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(30000),
        });
        if (response.ok) n8nResponse = await response.json().catch(() => ({ status: 'processed' }));
      } catch {
        console.warn('[Upload] Ingestion unavailable');
      }
    }
    res.status(200).json({
      success: true,
      message: n8nResponse
        ? 'Dokument gespeichert und zur Verarbeitung gesendet'
        : 'Dokument lokal gespeichert',
      documentId,
      filename: originalFilename,
      n8nResponse,
    });
  } catch {
    res.status(500).json({ success: false, message: 'Upload fehlgeschlagen' });
  } finally {
    if (temporaryFile) await fs.promises.unlink(temporaryFile).catch(() => undefined);
  }
}
