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

export const SMART_BACKUP_FILENAME = 'oblivion-guncel-yedek.json';
const SMART_BACKUP_TEMP_FILENAME = 'oblivion-guncel-yedek.json.tmp';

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
  expectedSize: number
): Promise<void> {
  const file = await fileHandle.getFile();
  if (file.size !== expectedSize || file.size < 2) {
    throw new Error('Yedek dosyası boyut doğrulamasından geçemedi.');
  }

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

  // 1. Write to temporary staging file first
  const tempHandle = await dirHandle.getFileHandle(SMART_BACKUP_TEMP_FILENAME, {
    create: true
  });
  const tempWritable = await tempHandle.createWritable({ keepExistingData: false });
  try {
    await tempWritable.write(blob);
    await tempWritable.close();
  } catch (err) {
    await dirHandle.removeEntry(SMART_BACKUP_TEMP_FILENAME).catch(() => {});
    throw err;
  }

  // 2. Verify temporary file size and JSON envelope before replacing the target file
  await verifyWrittenBackupFile(tempHandle, blob.size);

  // 3. Atomically replace or overwrite target file
  let movedDirectly = false;
  if (typeof tempHandle.move === 'function') {
    try {
      await tempHandle.move(targetFilename);
      movedDirectly = true;
    } catch {
      movedDirectly = false;
    }
  }

  if (!movedDirectly) {
    const targetHandle = await dirHandle.getFileHandle(targetFilename, { create: true });
    const targetWritable = await targetHandle.createWritable({ keepExistingData: false });
    await targetWritable.write(blob);
    await targetWritable.close();
    await verifyWrittenBackupFile(targetHandle, blob.size);
    await dirHandle.removeEntry(SMART_BACKUP_TEMP_FILENAME).catch(() => {});
    return;
  }

  const verifiedTarget = await dirHandle.getFileHandle(targetFilename, { create: false });
  await verifyWrittenBackupFile(verifiedTarget, blob.size);
}
