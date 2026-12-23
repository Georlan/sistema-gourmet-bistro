import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : /\.[jt]sx?$/.test(e.name) ? [join(dir, e.name)] : []);
}
function nativeCalls(source: ts.SourceFile, checker: ts.TypeChecker): number[] {
  const matches: number[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      let native = false;
      if (ts.isIdentifier(expr) && /^(alert|confirm)$/.test(expr.text)) {
        const declarations = checker.getSymbolAtLocation(expr)?.declarations;
        native = !declarations?.length || declarations.every(d => d.getSourceFile().isDeclarationFile);
      } else if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
        const owner = expr.expression.getText(source);
        const name = ts.isPropertyAccessExpression(expr) ? expr.name.text : expr.argumentExpression && ts.isStringLiteral(expr.argumentExpression) ? expr.argumentExpression.text : '';
        native = /^(window|globalThis|self)$/.test(owner) && /^(alert|confirm)$/.test(name);
      }
      if (native) matches.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return matches;
}

test('avisos do produto pertencem à jornada e não usam alert/confirm nativos', () => {
  const roots = files('src');
  const program = ts.createProgram(roots, { noResolve: true, jsx: ts.JsxEmit.ReactJSX, allowJs: true });
  const checker = program.getTypeChecker();
  const violations = roots.flatMap(file => nativeCalls(program.getSourceFile(file)!, checker).map(line => `${file}:${line}`));
  assert.deepEqual(violations, [], 'Use confirmação/aviso contextual; beforeunload e permissões do sistema são controles distintos.');
});

test('detector distingue chamadas globais de funções locais e texto', () => {
  const name = '/native-dialog-probe.ts';
  const source = ts.createSourceFile(name, 'window.confirm("x"); self["alert"]("x"); alert("x"); function local() { function confirm() {} confirm(); } const text = "window.alert()";', ts.ScriptTarget.Latest, true);
  const host = ts.createCompilerHost({ noLib: true });
  host.getSourceFile = path => path === name ? source : undefined;
  const program = ts.createProgram([name], { noLib: true }, host);
  assert.equal(nativeCalls(source, program.getTypeChecker()).length, 3);
});
