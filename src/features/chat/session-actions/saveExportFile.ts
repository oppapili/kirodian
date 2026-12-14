import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

interface SaveFilePickerWindow {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{ createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }> }>;
}

/**
 * Lets the user pick where a generated file goes, then writes it there.
 * Resolves false when the user cancels the picker.
 * shortcut: without `showSaveFilePicker` the file goes through a browser download, whose save
 * dialog depends on the host app; a cancel there cannot be detected, so it reports saved.
 */
export async function saveExportFile(filePath: string): Promise<boolean> {
  const bytes = await readFile(filePath);
  const name = basename(filePath);
  const picker = (window as unknown as SaveFilePickerWindow).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker.call(window, {
        suggestedName: name,
        types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return true;
    } catch (error) {
      if ((error as { name?: string }).name === 'AbortError') return false;
      throw error;
    }
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const link = createEl('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
  return true;
}
