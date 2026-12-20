import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

/** Check the public graph of emitted declarations, including aliased members and inline options. */
export function checkPublicDocs(directory: string): void {
  const root = resolve(directory);
  const files = ['index.d.ts', 'cli.d.ts'].map((name) => join(root, name));
  const program = ts.createProgram(files, {
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2023,
    strict: true,
    types: ['node'],
  });
  const checker = program.getTypeChecker();
  const visited = new Set<ts.Symbol>();
  const missing: string[] = [];
  let count = 0;

  function requireDocs(node: ts.Node, documentation: ts.SymbolDisplayPart[]) {
    ++count;
    if (ts.displayPartsToString(documentation).trim()) return;
    const source = node.getSourceFile();
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    missing.push(
      relative(root, source.fileName) +
        ':' +
        line +
        ' ' +
        node.getText().split('\n')[0]?.slice(0, 70),
    );
  }

  function follow(symbol: ts.Symbol) {
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    if (visited.has(symbol)) return;
    visited.add(symbol);
    for (const node of symbol.declarations ?? []) {
      const file = node.getSourceFile().fileName;
      if (!file.endsWith('.d.ts') || relative(root, dirname(file)).startsWith('..')) continue;
      requireDocs(node, symbol.getDocumentationComment(checker));
      ts.forEachChild(node, visit);
    }
  }

  function visit(node: ts.Node) {
    if (
      ts.canHaveModifiers(node) &&
      ts
        .getModifiers(node)
        ?.some(
          (modifier) =>
            modifier.kind === ts.SyntaxKind.PrivateKeyword ||
            modifier.kind === ts.SyntaxKind.ProtectedKeyword,
        )
    )
      return;
    if (ts.isConstructorDeclaration(node)) {
      requireDocs(
        node,
        checker.getSignatureFromDeclaration(node)?.getDocumentationComment(checker) ?? [],
      );
    }
    if (
      ts.isPropertySignature(node) ||
      ts.isMethodSignature(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isMethodDeclaration(node)
    ) {
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol) follow(symbol);
      return;
    }
    if (ts.isTypeReferenceNode(node) || ts.isTypeQueryNode(node)) {
      const target = checker.getSymbolAtLocation(
        ts.isTypeReferenceNode(node) ? node.typeName : node.exprName,
      );
      if (target && !(target.flags & ts.SymbolFlags.TypeParameter)) follow(target);
    }
    ts.forEachChild(node, visit);
  }

  for (const file of files) {
    const source = program.getSourceFile(file);
    const entry = source && checker.getSymbolAtLocation(source);
    if (!entry) throw Error('Missing public entry point ' + file);
    for (const symbol of checker.getExportsOfModule(entry)) follow(symbol);
  }
  if (missing.length) throw Error('Missing public JSDoc\n' + missing.join('\n'));
  console.log('Verified JSDoc on ' + count + ' public declarations.');
}
