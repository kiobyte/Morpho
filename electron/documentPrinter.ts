import { session, WebContentsView, type Session } from 'electron';
import fs from 'node:fs/promises';

/** The one file that each hidden page may read, by the id of the page. */
const ownFiles = new Map<number, string>();
let offline: Session | null = null;

/** Documents come from strangers. Whatever they ask for, they get nothing but themselves: no network and no other file. */
function offlineSession(): Session {
  if (offline) return offline;
  offline = session.fromPartition('print', { cache: false }); // without "persist:" it is only in memory
  offline.webRequest.onBeforeRequest((details, callback) => {
    const isItself = details.resourceType === 'mainFrame' && details.url === ownFiles.get(details.webContentsId ?? -1);
    callback({ cancel: !isItself && !details.url.startsWith('data:') });
  });
  offline.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  offline.setPermissionCheckHandler(() => false);
  return offline;
}

const DEFAULT_PRINT_TIMEOUT_MS = 90_000;

/**
 * Prints a page to PDF with the browser that the app itself runs in. Every document gets a hidden page and a process of its
 * own, so one that crashes or never gets done does not hold up the others.
 */
export async function printDocument(
  pageUrl: string,
  outputPath: string,
  signal?: AbortSignal,
  tagged = true,
  timeoutMs = DEFAULT_PRINT_TIMEOUT_MS
): Promise<void> {
  signal?.throwIfAborted();
  const view = new WebContentsView({
    webPreferences: { session: offlineSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
  const contents = view.webContents;
  const { id } = contents;
  ownFiles.set(id, pageUrl);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));

  let stop!: (reason: unknown) => void;
  const stopped = new Promise<never>((_resolve, reject) => (stop = reject));
  const onAbort = () => stop(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  contents.once('render-process-gone', (_event, { reason }) => {
    stop(Object.assign(new Error(`The page is gone: ${reason}`), { code: 'PAGE_GONE' }));
  });
  const timer = setTimeout(() => {
    stop(Object.assign(new Error('文档排版超时，文件可能过大或样式过于复杂'), { code: 'PRINT_TIMEOUT' }));
  }, timeoutMs);

  const print = async () => {
    await contents.loadURL(pageUrl);
    const pdf = await contents.printToPDF({ printBackground: true, preferCSSPageSize: true, generateTaggedPDF: tagged });
    if (pdf.length < 8 || pdf.subarray(0, 5).toString('latin1') !== '%PDF-' || !pdf.includes('%%EOF')) {
      throw new Error('浏览器未生成有效的 PDF 文件');
    }
    return pdf;
  };
  const printing = print();
  printing.catch(() => {});
  try {
    await fs.writeFile(outputPath, await Promise.race([printing, stopped]));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    ownFiles.delete(id);
    contents.close();
  }
}
