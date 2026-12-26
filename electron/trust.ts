import path from 'node:path';

function originOf(url: string): string | null {
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/**
 * Whether a URL is one of the app's own pages. Compares the parsed origin: as plain text,
 * http://127.0.0.1:4000@evil.example starts like the app's address too. Files the engine serves are not pages.
 */
export function isAppPage(url: string, appUrl: string): boolean {
  const origin = originOf(url);
  return origin !== null && origin === originOf(appUrl) && !/^\/api(\/|$)/i.test(new URL(url).pathname);
}

interface CallerFrame {
  url: string;
  parent: unknown;
}

/** Only the top frame of the app's own page may use the desktop bridge, not a document shown inside it. */
export function isTrustedCaller(frame: CallerFrame | null, appUrl: string): boolean {
  return frame !== null && frame.parent === null && isAppPage(frame.url, appUrl);
}

/** Opening these starts a program, although macOS treats them as folders. */
const MAC_BUNDLE = /\.(app|action|workflow|pkg|mpkg|prefpane|terminal|command|tool)$/i;

export function isPlainFolderName(target: string): boolean {
  return path.isAbsolute(target) && !target.includes('\0') && !MAC_BUNDLE.test(target.replace(/[\\/]+$/, ''));
}
