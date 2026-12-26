// Runs in Electron, started by document-printer.test.mjs: prints with the browser of the app and writes down what happened.
const { app, webContents } = require('electron');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { printDocument } = require('../../dist-electron/documentPrinter.js');

const work = process.argv.at(-1);
app.setPath('userData', path.join(work, 'user-data'));

const report = {};
const pageProcesses = () => app.getAppMetrics().filter((p) => p.type === 'Tab').length;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  let windowsClosed = false;
  app.on('window-all-closed', () => (windowsClosed = true)); // the app in the tray would quit

  const { createConverter } = await import('./convert.mjs');
  const { configureDocumentPrinter } = await import('../../dist-server/server/engines/docEngine.js');
  configureDocumentPrinter(printDocument);
  const converter = await createConverter('printer');
  const textOf = async (pdf) => (await converter.convert('printed.pdf', pdf, 'txt', { ocrMode: 'off' })).text;
  const print = async (name, html, signal) => {
    const page = path.join(work, `${name}.html`);
    await fs.writeFile(page, html);
    await printDocument(pathToFileURL(page).href, path.join(work, `${name}.pdf`), signal);
    return path.join(work, `${name}.pdf`);
  };

  const several = await Promise.all([1, 2, 3, 4].map((n) => converter.convert(`doc ${n}.md`, `# Title\n\nThis is document ${n}.\n`, 'pdf')));
  report.engines = several.map(({ result }) => result.engineUsed);
  report.texts = [];
  for (const { outputPath } of several) report.texts.push(await textOf(outputPath));

  const page = '<html><head><noscript><img src="x"></noscript></head><body><noscript>Turn on JavaScript</noscript><p>the text</p></body></html>';
  report.noscript = await textOf((await converter.convert('page.html', page, 'pdf')).outputPath);

  // One that is never done must not hold up the others, and is gone once it is stopped
  const controller = new AbortController();
  let endless = 'busy';
  const heavy = `<div style="columns: 7">${'<p style="float: left; filter: blur(3px)">word</p>'.repeat(150_000)}</div>`;
  const stopped = print('endless', heavy, controller.signal).then(
    () => (endless = 'done'),
    (err) => (endless = err.name)
  );
  await sleep(300);
  await print('small', '<p>small</p>');
  report.besideEndless = endless;
  controller.abort();
  await stopped;
  report.endless = endless;
  for (let i = 0; i < 50 && pageProcesses() > 0; i++) await sleep(100);
  report.processesLeft = pageProcesses();

  // The process of the first page dies, the second one prints. Before the document has arrived in the page, the process may
  // be an empty one that is about to be replaced: its end would go unnoticed
  let pages = 0;
  let crashes = 0;
  app.on('web-contents-created', (_event, contents) => {
    contents.once('render-process-gone', () => crashes++);
    if (++pages === 1) contents.once('did-navigate', () => contents.forcefullyCrashRenderer());
  });
  const survivor = await converter.convert('crash.md', 'still here', 'pdf');
  report.afterCrash = { pages, crashes, engine: survivor.result.engineUsed, text: await textOf(survivor.outputPath) };

  // Without the policy that documents get before they are printed: this is the last barrier
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.end('OUTSIDE');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const outside = `http://127.0.0.1:${server.address().port}/`;
  await fs.writeFile(path.join(work, 'secret.html'), 'SECRET');
  const secret = pathToFileURL(path.join(work, 'secret.html')).href;
  const stranger = await print(
    'stranger',
    `<!doctype html><link rel="stylesheet" href="${outside}style"><link rel="preconnect" href="${outside}">
     <p>first line</p><img src="${outside}image"><iframe src="${outside}frame"></iframe><iframe src="${secret}"></iframe>
     <object data="${secret}"></object><script>document.body.append('SCRIPT RAN')</script>
     <img src="x" onerror="document.body.append('HANDLER RAN')"><p>last line</p>`
  );
  await sleep(200);
  report.stranger = { requests, text: await textOf(stranger) };
  server.close();

  report.pagesLeft = webContents.getAllWebContents().length;
  report.windowsClosed = windowsClosed;
  await converter.dispose();
}

app
  .whenReady()
  .then(run)
  .catch((err) => (report.error = err.stack))
  .then(() => fs.writeFile(path.join(work, 'report.json'), JSON.stringify(report)))
  .finally(() => app.exit(0));
