export interface FileSystemPermissionDescriptorLike {
  mode?: 'read' | 'readwrite';
}

export interface FileSystemWritableFileStreamLike {
  write: (data: Blob | BufferSource | string) => Promise<void>;
  close: () => Promise<void>;
}

export interface FileSystemFileHandleLike {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  createWritable: (options?: { keepExistingData?: boolean }) => Promise<FileSystemWritableFileStreamLike>;
  move?: (newName: string) => Promise<void>;
}

export interface FileSystemDirectoryHandleLike {
  kind: 'directory';
  name: string;
  getFileHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<FileSystemFileHandleLike>;
  removeEntry: (name: string) => Promise<void>;
  queryPermission?: (descriptor?: FileSystemPermissionDescriptorLike) => Promise<PermissionState>;
  requestPermission?: (descriptor?: FileSystemPermissionDescriptorLike) => Promise<PermissionState>;
}

export const SMART_BACKUP_FILENAME_ZIP = 'oblivion-guncel-yedek.oblivion.zip';
export const SMART_BACKUP_FILENAME_GZ = 'oblivion-guncel-yedek.oblivion.gz';
export const SMART_BACKUP_FILENAME_NDJSON = 'oblivion-guncel-yedek.oblivion.ndjson';
export const SMART_BACKUP_FILENAME = SMART_BACKUP_FILENAME_ZIP;
const SMART_BACKUP_TEMP_FILENAME = 'oblivion-guncel-yedek.tmp';

export function isFileSystemBackupSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

export async function pickBackupDirectoryHandle(): Promise<FileSystemDirectoryHandleLike> {
  const win = window as Window & {
    showDirectoryPicker?: (options?: {
      id?: string;
      mode?: 'read' | 'readwrite';
      startIn?: 'documents' | 'downloads' | 'desktop';
    }) => Promise<FileSystemDirectoryHandleLike>;
  };

  if (typeof win.showDirectoryPicker !== 'function') {
    throw new Error('Bu cihaz veya tarayıcı klasör seçme özelliğini desteklemiyor.');
  }

  return win.showDirectoryPicker({
    id: 'oblivion-backup-folder',
    mode: 'readwrite',
    startIn: 'documents'
  });
}

export async function ensureDirectoryReadWritePermission(
  handle: FileSystemDirectoryHandleLike
): Promise<boolean> {
  try {
    if (typeof handle.queryPermission === 'function') {
      const current = await handle.queryPermission({ mode: 'readwrite' });
      if (current === 'granted') return true;
    }
    if (typeof handle.requestPermission === 'function') {
      const requested = await handle.requestPermission({ mode: 'readwrite' });
      return requested === 'granted';
    }
    return true;
  } catch {
    return false;
  }
}

async function verifyWrittenBackupFile(
  fileHandle: FileSystemFileHandleLike,
  expectedSize: number,
  targetFilename: string
): Promise<void> {
  const file = await fileHandle.getFile();
  if (file.size !== expectedSize || file.size < 2) {
    throw new Error('Yedek dosyası boyut doğrulamasından geçemedi.');
  }

  const headBytes = new Uint8Array(await file.slice(0, Math.min(4, file.size)).arrayBuffer());
  const isZip = headBytes.length >= 2 && headBytes[0] === 0x50 && headBytes[1] === 0x4b;
  const isGzip = headBytes.length >= 2 && headBytes[0] === 0x1f && headBytes[1] === 0x8b;
  const lowerName = targetFilename.toLowerCase();

  if (lowerName.endsWith('.zip')) {
    if (!isZip) {
      throw new Error('Yazılan ZIP yedek dosyası bütünlük doğrulamasından geçemedi.');
    }
    return;
  }

  if (lowerName.endsWith('.gz')) {
    if (!isGzip) {
      throw new Error('Yazılan sıkıştırılmış yedek dosyası Gzip bütünlük doğrulamasından geçemedi.');
    }
    return;
  }

  if (isZip || isGzip) return;

  const headText = await file.slice(0, Math.min(64, file.size)).text();
  const tailText = await file.slice(Math.max(0, file.size - 16), file.size).text();
  if (!headText.trimStart().startsWith('{') || !tailText.trimEnd().endsWith('}')) {
    throw new Error('Yazılan yedek dosyası bütünlük doğrulamasından geçemedi.');
  }
}

export async function writeVerifiedBackupToDirectory(
  dirHandle: FileSystemDirectoryHandleLike,
  blob: Blob,
  targetFilename = SMART_BACKUP_FILENAME
): Promise<void> {
  const hasPermission = await ensureDirectoryReadWritePermission(dirHandle);
  if (!hasPermission) {
    throw new Error('Seçilen klasöre yazma izni verilmedi.');
  }

  let tempCreated = false;
  let tempMoved = false;

  try {
    // 1. Write to temporary staging file first
    const tempHandle = await dirHandle.getFileHandle(SMART_BACKUP_TEMP_FILENAME, {
      create: true
    });
    tempCreated = true;
    const tempWritable = await tempHandle.createWritable({ keepExistingData: false });
    await tempWritable.write(blob);
    await tempWritable.close();

    // 2. Verify temporary file size and envelope (ZIP, Gzip, or JSON/NDJSON) before replacing the target file
    await verifyWrittenBackupFile(tempHandle, blob.size, targetFilename);

    // 3. Atomically replace or overwrite target file
    if (typeof tempHandle.move === 'function') {
      try {
        await tempHandle.move(targetFilename);
        tempMoved = true;
      } catch {
        tempMoved = false;
      }
    }

    if (!tempMoved) {
      const targetHandle = await dirHandle.getFileHandle(targetFilename, { create: true });
      const targetWritable = await targetHandle.createWritable({ keepExistingData: false });
      await targetWritable.write(blob);
      await targetWritable.close();
      await verifyWrittenBackupFile(targetHandle, blob.size, targetFilename);
      return;
    }

    const verifiedTarget = await dirHandle.getFileHandle(targetFilename, { create: false });
    await verifyWrittenBackupFile(verifiedTarget, blob.size, targetFilename);
  } finally {
    if (tempCreated && !tempMoved) {
      await dirHandle.removeEntry(SMART_BACKUP_TEMP_FILENAME).catch(() => {});
    }
  }
}
