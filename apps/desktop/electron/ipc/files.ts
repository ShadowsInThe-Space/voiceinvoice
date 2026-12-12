import { ipcMain, dialog } from 'electron';
import * as fs from 'fs';
import { type IpcHandlerContext } from '../context';

/**
 *
 * @param _context
 */
export function registerFileHandlers(_context: IpcHandlerContext): void {
  ipcMain.handle(
    'file:saveFile',
    async (
      _event,
      content: string,
      defaultFilename: string,
      filters: { name: string; extensions: string[] }[]
    ) => {
      try {
        const result = await dialog.showSaveDialog({
          defaultPath: defaultFilename,
          filters: filters,
        });

        if (result.canceled || !result.filePath) {
          return false;
        }

        // The PDF exporter supplies a base64-encoded PDF. Text exports keep their encoding.
        const isBase64 =
          defaultFilename.toLowerCase().endsWith('.pdf') && content.startsWith('JVBERi0');

        if (isBase64) {
          // Decode base64 to binary buffer
          const buffer = Buffer.from(content, 'base64');
          fs.writeFileSync(result.filePath, buffer);
        } else {
          // Write as UTF-8 text
          fs.writeFileSync(result.filePath, content, 'utf-8');
        }

        return true;
      } catch (error) {
        console.error('Error saving file:', error);
        return false;
      }
    }
  );
}
