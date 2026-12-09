import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const RESTRICTED_QUICKJS_GLOBALS = new Set<string>([
  'setInterval',
  'clearInterval',
  'URL',
  'URLSearchParams',
  'Buffer',
  'TextEncoder',
  'TextDecoder',
  'atob',
  'btoa',
  'fetch',
  'process',
]);

export interface GlobalViolation {
  file: string;
  line: number;
  column: number;
  identifier: string;
}

function isTypePosition(node: ts.Node): boolean {
  let curr: ts.Node | undefined = node;
  while (curr) {
    if (
      ts.isTypeNode(curr) ||
      ts.isTypeAliasDeclaration(curr) ||
      ts.isInterfaceDeclaration(curr) ||
      ts.isTypeParameterDeclaration(curr) ||
      ts.isHeritageClause(curr) ||
      ts.isImportTypeNode(curr)
    ) {
      return true;
    }
    const parent: ts.Node | undefined = curr.parent;
    if (
      parent &&
      (ts.isAsExpression(parent) ||
        ts.isTypeAssertionExpression(parent) ||
        ts.isSatisfiesExpression(parent)) &&
      parent.type === curr
    ) {
      return true;
    }
    curr = parent;
  }
  return false;
}

function isNonValueIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;

  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isQualifiedName(parent) && parent.right === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isPropertySignature(parent) && parent.name === node) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isMethodSignature(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (ts.isGetAccessorDeclaration(parent) && parent.name === node) return true;
  if (ts.isSetAccessorDeclaration(parent) && parent.name === node) return true;
  if (ts.isParameter(parent) && parent.name === node) return true;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return true;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return true;
  if (ts.isFunctionExpression(parent) && parent.name === node) return true;
  if (ts.isClassDeclaration(parent) && parent.name === node) return true;
  if (ts.isClassExpression(parent) && parent.name === node) return true;
  if (ts.isEnumDeclaration(parent) && parent.name === node) return true;
  if (ts.isEnumMember(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return true;
  if (
    ts.isImportClause(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent)
  ) {
    return true;
  }
  if (ts.isLabeledStatement(parent) && parent.label === node) return true;
  if ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node) return true;

  return false;
}

function exprHasTypeofGuard(expr: ts.Expression, name: string): boolean {
  let found = false;
  function visit(n: ts.Node): void {
    if (found) return;
    if (ts.isTypeOfExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) {
      // Treat `typeof X === 'undefined'` / `typeof X == 'undefined'` as negative, not a positive guard
      const p = n.parent;
      if (
        p &&
        ts.isBinaryExpression(p) &&
        (p.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          p.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken)
      ) {
        const other = p.left === n ? p.right : p.left;
        if (ts.isStringLiteral(other) && other.text === 'undefined') {
          return;
        }
      }
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  }
  visit(expr);
  return found;
}

function isNodeInSubtree(node: ts.Node, root: ts.Node | undefined): boolean {
  if (!root) return false;
  let curr: ts.Node | undefined = node;
  while (curr) {
    if (curr === root) return true;
    curr = curr.parent;
  }
  return false;
}

function isGuardedByTypeof(node: ts.Identifier): boolean {
  const name = node.text;
  if (ts.isTypeOfExpression(node.parent) && node.parent.expression === node) {
    return true;
  }

  let curr: ts.Node | undefined = node.parent;
  let child: ts.Node = node;
  while (curr) {
    if (ts.isIfStatement(curr)) {
      if (isNodeInSubtree(child, curr.thenStatement) && exprHasTypeofGuard(curr.expression, name)) {
        return true;
      }
    } else if (ts.isConditionalExpression(curr)) {
      if (isNodeInSubtree(child, curr.whenTrue) && exprHasTypeofGuard(curr.condition, name)) {
        return true;
      }
    } else if (
      ts.isBinaryExpression(curr) &&
      curr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      isNodeInSubtree(child, curr.right) &&
      exprHasTypeofGuard(curr.left, name)
    ) {
      return true;
    }
    child = curr;
    curr = curr.parent;
  }

  return false;
}

function collectBindingNames(binding: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(binding)) {
    out.add(binding.text);
    return;
  }
  for (const el of binding.elements) {
    if (ts.isBindingElement(el)) {
      collectBindingNames(el.name, out);
    }
  }
}

function collectScopeDeclarations(scopeNode: ts.Node): Set<string> {
  const names = new Set<string>();

  if (
    ts.isFunctionDeclaration(scopeNode) ||
    ts.isFunctionExpression(scopeNode) ||
    ts.isArrowFunction(scopeNode) ||
    ts.isMethodDeclaration(scopeNode) ||
    ts.isGetAccessorDeclaration(scopeNode) ||
    ts.isSetAccessorDeclaration(scopeNode)
  ) {
    if (scopeNode.name && ts.isIdentifier(scopeNode.name)) {
      names.add(scopeNode.name.text);
    }
    for (const param of scopeNode.parameters) {
      collectBindingNames(param.name, names);
    }
  } else if (ts.isCatchClause(scopeNode) && scopeNode.variableDeclaration) {
    collectBindingNames(scopeNode.variableDeclaration.name, names);
  }

  const collectStatements = (stmts: readonly ts.Statement[]) => {
    for (const stmt of stmts) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          collectBindingNames(decl.name, names);
        }
      } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        names.add(stmt.name.text);
      } else if (ts.isClassDeclaration(stmt) && stmt.name) {
        names.add(stmt.name.text);
      } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
        if (stmt.importClause.name) {
          names.add(stmt.importClause.name.text);
        }
        const bindings = stmt.importClause.namedBindings;
        if (bindings) {
          if (ts.isNamespaceImport(bindings)) {
            names.add(bindings.name.text);
          } else {
            for (const spec of bindings.elements) {
              names.add(spec.name.text);
            }
          }
        }
      }
    }
  };

  if (ts.isSourceFile(scopeNode) || ts.isBlock(scopeNode)) {
    collectStatements(scopeNode.statements);
  } else if (
    (ts.isForStatement(scopeNode) || ts.isForOfStatement(scopeNode) || ts.isForInStatement(scopeNode)) &&
    scopeNode.initializer &&
    ts.isVariableDeclarationList(scopeNode.initializer)
  ) {
    for (const decl of scopeNode.initializer.declarations) {
      collectBindingNames(decl.name, names);
    }
  }

  return names;
}

function isScopeBoundary(node: ts.Node): boolean {
  return (
    ts.isSourceFile(node) ||
    ts.isBlock(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isCatchClause(node) ||
    ts.isForStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isForInStatement(node)
  );
}

/**
 * Scans TypeScript source text for unguarded value references to non-ES2020
 * globals absent in LX Music Mobile's QuickJS runtime.
 */
export function scanSourceForUnguardedGlobals(code: string, filename = 'source.ts'): GlobalViolation[] {
  const sourceFile = ts.createSourceFile(filename, code, ts.ScriptTarget.ES2020, true, ts.ScriptKind.TS);
  const violations: GlobalViolation[] = [];
  const scopeStack: Set<string>[] = [];

  const isShadowed = (name: string): boolean => scopeStack.some((s) => s.has(name));

  function visit(node: ts.Node): void {
    const pushed = isScopeBoundary(node);
    if (pushed) {
      scopeStack.push(collectScopeDeclarations(node));
    }

    if (
      ts.isIdentifier(node) &&
      RESTRICTED_QUICKJS_GLOBALS.has(node.text) &&
      !isTypePosition(node) &&
      !isNonValueIdentifier(node) &&
      !isShadowed(node.text) &&
      !isGuardedByTypeof(node)
    ) {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      violations.push({
        file: filename,
        line: pos.line + 1,
        column: pos.character + 1,
        identifier: node.text,
      });
    }

    ts.forEachChild(node, visit);

    if (pushed) {
      scopeStack.pop();
    }
  }

  visit(sourceFile);
  return violations;
}

function collectTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(full);
    }
  }
  return files.sort();
}

function main(): void {
  const root = process.cwd();
  const srcDir = path.join(root, 'src');
  const files = collectTsFiles(srcDir);
  const allViolations: GlobalViolation[] = [];

  for (const file of files) {
    const rel = path.relative(root, file);
    const code = fs.readFileSync(file, 'utf8');
    allViolations.push(...scanSourceForUnguardedGlobals(code, rel));
  }

  if (allViolations.length > 0) {
    for (const v of allViolations) {
      console.error(`[check:quickjs] ${v.file}:${v.line}:${v.column} unguarded global "${v.identifier}"`);
    }
    process.exit(1);
  }

  console.log(`[check:quickjs] OK (${files.length} files scanned)`);
}

const isMain =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main();
}
