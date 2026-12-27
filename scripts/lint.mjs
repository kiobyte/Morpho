// Checks that tsc cannot express. Run against the files on disk, including newly added modules.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { load } from 'js-yaml';
import { marked } from 'marked';
import ts from 'typescript';

export function lintModules(files, read) {
  const errors = [];
  const modules = new Map();
  for (const file of files) {
    // On Windows the extensionless imports of Stage.tsx and stage.ts can both resolve to stage.ts.
    const key = file.replace(/\.[cm]?[jt]sx?$/i, '').toLowerCase();
    if (modules.has(key)) errors.push(`${file}: ambiguous module on Windows, also found ${modules.get(key)}`);
    modules.set(key, file);

    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
    const paths = importedFunction(source, /^(node:)?path(\/(posix|win32))?$/, ['path']);
    const programs = importedFunction(source, /^(node:)?child_process$/);
    const visit = (node) => {
      if (ts.isCallExpression(node) && runsShell(programs(node.expression), node.arguments, file)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        errors.push(`${file}:${line + 1}: use a direct executable and an argument array. The Store package must not invoke a command shell or registry tool.`);
      }
      if (ts.isCallExpression(node) && ['join', 'resolve'].includes(paths(node.expression))) {
        for (const part of node.arguments) {
          if (hasCall(part, 'Date.now') && !['nanoid', 'randomUUID', 'randomBytes'].some((id) => hasCall(part, id))) {
            const { line } = source.getLineAndCharacterOfPosition(part.getStart(source));
            errors.push(`${file}:${line + 1}: concurrent jobs share a clock. Use nanoid() or fs.mkdtemp() for temporary paths.`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return errors;
}

// Match the imported API even when a module or a named function has been renamed locally.
function importedFunction(source, moduleName, defaults = []) {
  const namespaces = new Set(defaults);
  const functions = new Map();
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !moduleName.test(stmt.moduleSpecifier.text)) continue;
    const clause = stmt.importClause;
    if (clause?.name) namespaces.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const item of bindings.elements) functions.set(item.name.text, (item.propertyName ?? item.name).text);
    }
  }
  return (fn) => {
    if (ts.isIdentifier(fn)) return functions.get(fn.text);
    if (ts.isPropertyAccessExpression(fn) && ts.isIdentifier(fn.expression) && namespaces.has(fn.expression.text)) return fn.name.text;
  };
}

function runsShell(method, args, file) {
  if (method === 'exec' || method === 'execSync') return true;
  if (!['spawn', 'spawnSync', 'execFile', 'execFileSync'].includes(method)) return false;
  for (const arg of args) {
    if (!ts.isObjectLiteralExpression(arg)) continue;
    if (arg.properties.some((p) => p.name?.text === 'shell' && p.initializer?.kind !== ts.SyntaxKind.FalseKeyword)) return true;
  }
  if (!args[0] || !ts.isStringLiteralLike(args[0])) return false;
  const command = args[0].text.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
  if (command === 'reg' && file.replaceAll('\\', '/') === 'electron/installedMenu.ts') return false;
  return ['cmd', 'reg', 'powershell', 'pwsh', 'bash', 'cscript', 'wscript'].includes(command);
}

function hasCall(node, name) {
  if (ts.isCallExpression(node)) {
    const fn = node.expression;
    if (ts.isIdentifier(fn) && fn.text === name) return true;
    if (ts.isPropertyAccessExpression(fn)) {
      if (fn.name.text === name || (ts.isIdentifier(fn.expression) && `${fn.expression.text}.${fn.name.text}` === name)) return true;
    }
  }
  return ts.forEachChild(node, (child) => hasCall(child, name));
}

export function lintWorkspace(yaml) {
  const { allowBuilds, onlyBuiltDependencies = [] } = load(yaml);
  const errors = [];
  for (const [name, decision] of Object.entries(allowBuilds ?? {})) {
    if (typeof decision !== 'boolean') errors.push(`pnpm-workspace.yaml: allowBuilds.${name} must be true or false`);
  }
  for (const name of onlyBuiltDependencies) {
    if (allowBuilds && allowBuilds[name] !== true) errors.push(`pnpm-workspace.yaml: inconsistent build permissions for ${name}`);
  }
  return errors;
}

// Relative paths in a root README cannot navigate to GitHub's repository pages on every branch.
export function lintReadme(file, markdown) {
  const errors = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if ((token.type === 'link' || token.type === 'image') && token.href.startsWith('../')) {
      errors.push(`${file}: use a full address for ${token.href}`);
    }
  });
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = ['src', 'shared', 'server', 'cli', 'electron'].flatMap((dir) =>
    ts.sys.readDirectory(dir, ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'])
  );
  const errors = lintModules(files, (file) => readFileSync(file, 'utf8'));
  errors.push(...lintWorkspace(readFileSync('pnpm-workspace.yaml', 'utf8')));
  for (const file of readdirSync('.').filter((name) => /^README(\..+)?\.md$/i.test(name))) {
    errors.push(...lintReadme(file, readFileSync(file, 'utf8')));
  }
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
