// Finds every message in the sources that can reach the screen: errors, warnings, notices and reasons.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const ts = createRequire(import.meta.url)('typescript');
const HAN = /[\u4e00-\u9fff]/;
const SHOWN_FIELDS = new Set(['error', 'reason', 'warning', 'warnings', 'notice', 'message', 'advice', 'installHint']);
/** How far something is. At 100 percent the interface says so in words of its own. */
const PROGRESS = /onProgress|report|progress|send/i;
const isDone = (percent) => percent?.getText() === '100';

async function* sources(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(full);
    else if (entry.name.endsWith('.ts')) yield full;
  }
}

/** The text of a literal with {} for everything that is filled in. */
function templateOf(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join('');
  return null;
}

function isShown(node) {
  for (let at = node.parent, child = node; at; child = at, at = at.parent) {
    if (ts.isThrowStatement(at) || ts.isReturnStatement(at)) return true;
    if (ts.isNewExpression(at) && /Error$/.test(at.expression.getText())) return true;
    if (ts.isPropertyAssignment(at) && at.initializer === child) return SHOWN_FIELDS.has(at.name.getText()) && !PROGRESS.test(callOf(at));
    if (ts.isVariableDeclaration(at) || (ts.isBinaryExpression(at) && at.right === child && at.operatorToken.kind === ts.SyntaxKind.EqualsToken)) return true;
    if (ts.isCallExpression(at) && at.expression !== child) return !(PROGRESS.test(at.expression.getText()) && isDone(at.arguments[0]));
    if (ts.isFunctionLike(at)) return ts.isArrowFunction(at);
  }
  return false;
}

function callOf(node) {
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isCallExpression(at)) return at.expression.getText();
    if (ts.isStatement(at)) return '';
  }
  return '';
}

export async function shownMessages(root, dirs) {
  const found = new Map();
  for (const dir of dirs) {
    for await (const file of sources(path.join(root, dir))) {
      const source = ts.createSourceFile(file, await fs.readFile(file, 'utf-8'), ts.ScriptTarget.Latest, true);
      const visit = (node) => {
        const template = templateOf(node);
        if (template !== null && HAN.test(template) && isShown(node)) found.set(template, `${path.relative(root, file)}:${source.getLineAndCharacterOfPosition(node.pos).line + 1}`);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  return found;
}
