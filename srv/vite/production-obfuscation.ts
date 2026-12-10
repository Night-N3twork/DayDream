import { createHmac } from 'node:crypto';
import { readdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import ts from 'typescript';
import type { Plugin, ResolvedConfig } from 'vite';
import { resolve } from 'node:path';

// Owned controller/client interfaces only. createFrame and setTransport remain
// public host/transport APIs: external adapters are not part of this file graph.
// Do not add browser members, generic property names, or WASM ABI symbols here.
export const INTERNAL_NAMES = [
  'rawClientUrl', 'initialHeaders', 'forceCrossOriginIsolated',
  'sendSetCookie', 'cookieJar', 'serviceWorkerController',
  '$controller$init', '$controller$setCookie', '$sw$setCookieDone',
  '$sw$initRemoteTransport',
  'FONT_OBFUSCATION_CONFIG',
] as const;
export const DOM_NAMES = ['font-obfuscation-ready', 'ddx-gtag-inline', 'ob-fonts.css', 'ob-fonts.js', 'app-host'] as const;
// Lightspeed transport identity. Renamed only on exact equality with the whole
// identifier or string literal; markup occurrences must not be bounded by
// [\w./:-] on either side, so /wisp/, wispUrl and __ddxOverrideWisp never match.
export const LIGHTSPEED_NAMES = [
  'wisp', 'wisp:encoded', 'wisp:changed',
  'wisp_connections', 'WispConnection', 'WispWebSocket',
] as const;
// The hidden ExtensionManager container is already vocabulary-scrubbed when
// this stage runs. Map its complete owned identity, not a generic suffix.
const EXTENSION_CONTAINER = /^__[A-Za-z0-9_$]{4,16}_extensions__$/;
function ownedDomNames(map: Record<string, string>): string[] {
  return [...DOM_NAMES, ...Object.keys(map).filter(name => EXTENSION_CONTAINER.test(name))];
}

export function createProductionMap(seed: string, corpus: string): Record<string, string> {
  const map: Record<string, string> = Object.create(null);
  const used = new Set<string>();
  const containers = [...new Set([...corpus.matchAll(/__[A-Za-z0-9_$]{4,16}_extensions__/g)].map(match => match[0]))].sort();
  for (const name of [...INTERNAL_NAMES, ...DOM_NAMES, ...LIGHTSPEED_NAMES, ...containers]) {
    for (let attempt = 0; attempt < 1024; attempt++) {
      const suffix = name.endsWith('.css') ? '.css' : name.endsWith('.js') ? '.js' : '';
      const token = 'q' + createHmac('sha256', seed).update(`production:${name}:${attempt}`).digest('hex').slice(0, 15) + suffix;
      if (corpus.includes(token) || used.has(token)) continue;
      map[name] = token;
      used.add(token);
      break;
    }
    if (!map[name]) throw new Error(`Cannot allocate production identifier: ${name}`);
  }
  return map;
}

// These are explicitly owned font/analytics tokens, never visible copy. Bound
// replacements so larger names and remote URLs cannot be rewritten by accident.
// DOM_NAMES keep the word-boundary rule; LIGHTSPEED_NAMES rename only when the
// occurrence is not bounded by [\w./:-] on either side (protects /wisp/).
const escapeRegExp = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function transformOwnedText(source: string, map: Record<string, string>, lightspeed: boolean): string {
  return source.split(/((?:https?:|wss?:)?\/\/[^\s'"`<>\\]+)/g).map((part, index) => {
    if (index % 2) return part;
    for (const name of ownedDomNames(map)) {
      const escaped = escapeRegExp(name);
      part = part.replace(new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, 'g'), () => map[name]!);
    }
    if (lightspeed) for (const name of LIGHTSPEED_NAMES) {
      if (!Object.hasOwn(map, name)) continue;
      const escaped = escapeRegExp(name);
      part = part.replace(new RegExp(`(?<![\\w./:-])${escaped}(?![\\w./:-])`, 'g'), () => map[name]!);
    }
    return part;
  }).join('');
}

export function transformProductionText(source: string, map: Record<string, string>): string {
  return transformOwnedText(source, map, true);
}

function parse(source: string, fileName: string): ts.SourceFile {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const errors = (file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  if (errors.length) throw new Error(`Production parse failure in ${fileName}: ${ts.flattenDiagnosticMessageText(errors[0]!.messageText, '\n')}`);
  return file;
}

export function transformProductionJavaScript(source: string, map: Record<string, string>, fileName = 'artifact.js'): string {
  const file = parse(source, fileName);
  const edits: { start: number; end: number; text: string }[] = [];
  function constantString(node: ts.Expression): string | undefined {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return constantString(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = constantString(node.left), right = constantString(node.right);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    if (ts.isTemplateExpression(node)) {
      let result = node.head.text;
      for (const span of node.templateSpans) {
        const value = constantString(span.expression);
        if (value === undefined) return undefined;
        result += value + span.literal.text;
      }
      return result;
    }
    return undefined;
  }
  function visit(node: ts.Node): void {
    if (ts.isTemplateExpression(node)) {
      const segments = [node.head.text, ...node.templateSpans.map(span => span.literal.text)];
      if (segments.some(text => ownedDomNames(map).some(name => text.includes(name))))
        throw new Error(`Unsupported interpolated production DOM token in ${fileName}`);
    }
    if (ts.isComputedPropertyName(node) && !ts.isStringLiteralLike(node.expression)) {
      const key = constantString(node.expression);
      if (key && Object.hasOwn(map, key))
        throw new Error(`Unsupported computed production declaration in ${fileName}: ${key}`);
    }
    if (ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(node.argumentExpression)) {
      const key = constantString(node.argumentExpression);
      if (key && Object.hasOwn(map, key))
        throw new Error(`Unsupported computed production key in ${fileName}: ${key}`);
    }
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && ts.isIdentifier(node.expression) && ['Function', 'eval'].includes(node.expression.text)) {
      if (node.arguments?.some(arg => INTERNAL_NAMES.some(name => (constantString(arg) ?? arg.getText(file)).includes(name))))
        throw new Error(`Unsupported generated production source in ${fileName}`);
    }
    if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const name = node.text;
      // LIGHTSPEED_NAMES rename only on exact equality with the full literal:
      // skip the boundary-regex text path for them so a `/wisp/` substring
      // inside a JS string can never match.
      const token = Object.hasOwn(map, name) ? map[name]! : ts.isIdentifier(node) ? name : transformOwnedText(name, map, false);
      if (token !== name) {
        const encoded = JSON.stringify(token).slice(1, -1).replace(/</g, '\\u003c');
        const text = ts.isIdentifier(node) ? token : ts.isNoSubstitutionTemplateLiteral(node) ? `\`${encoded.replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}\`` : `"${encoded}"`;
        edits.push({ start: node.getStart(file), end: node.end, text });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  let output = source;
  for (const edit of edits.sort((a, b) => b.start - a.start))
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  if (edits.length) parse(output, fileName);
  return output;
}

function transformMarkup(source: string, map: Record<string, string>, fileName: string): string {
  const scripts = /(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi;
  let output = '', cursor = 0;
  for (const match of source.matchAll(scripts)) {
    output += transformProductionText(source.slice(cursor, match.index), map);
    const [, open, body, close] = match as unknown as [string, string, string, string];
    const typeMatch = open.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const type = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').trim().toLowerCase();
    const executable = !type || ['module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript'].includes(type);
    if (!executable) output += transformProductionText(open, map) + body + close;
    else {
      const cdata = body.match(/^(\s*<!\[CDATA\[)([\s\S]*?)(\]\]>\s*)$/);
      output += transformProductionText(open, map) + (cdata ? cdata[1] + transformProductionJavaScript(cdata[2]!, map, fileName) + cdata[3] : transformProductionJavaScript(body, map, fileName)) + close;
    }
    cursor = match.index! + match[0].length;
  }
  return output + transformProductionText(source.slice(cursor), map);
}

async function walk(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else if (entry.isFile()) files.push(path);
  }
  return files.sort();
}

function transformProductionFile(source: string, map: Record<string, string>, file: string): string {
  if (/\.[cm]?js$/.test(file)) return transformProductionJavaScript(source, map, file);
  return /\.css$/.test(file) ? transformProductionText(source, map) : transformMarkup(source, map, file);
}

export async function obfuscateProductionTree(dir: string, seed: string): Promise<{ files: number; replacements: number }> {
  const files = (await walk(dir)).filter(file => /\.(?:[cm]?js|css|html|svg)$/.test(file));
  const sources = await Promise.all(files.map(file => readFile(file, 'utf8')));
  const map = createProductionMap(seed, sources.join('\n'));
  // Compute every output before writing any: a parse failure must not leave a
  // partially renamed set of worker/controller interfaces in served output.
  const outputs = sources.map((source, index) => transformProductionFile(source, map, files[index]!));
  const targets = files.map(file => Object.hasOwn(map, basename(file)) ? join(dirname(file), map[basename(file)]!) : file);
  if (new Set(targets).size !== files.length) throw new Error('Production asset rename collision');
  let replacements = 0;
  for (let i = 0; i < files.length; i++) {
    if (outputs[i] === sources[i]) continue;
    await writeFile(files[i]!, outputs[i]!);
    replacements++;
  }
  for (let i = 0; i < files.length; i++)
    if (targets[i] !== files[i]) await rename(files[i]!, targets[i]!);
  return { files: files.length, replacements };
}

export async function assertProductionTree(dir: string): Promise<void> {
  const allFiles = await walk(dir);
  for (const file of allFiles) {
    if (/\.map$/i.test(file) || /(?:^|[-_.])(?:rename|obfuscation)[-_.]map(?:[-_.]|$)/i.test(basename(file)))
      throw new Error(`Private production map/report in served output: ${file}`);
    if (DOM_NAMES.includes(basename(file) as typeof DOM_NAMES[number]))
      throw new Error(`Untransformed production asset name: ${file}`);
  }
  const files = allFiles.filter(file => /\.(?:[cm]?js|css|html|svg)$/.test(file));
  const sources = await Promise.all(files.map(file => readFile(file, 'utf8')));
  const map = createProductionMap('final-output-validation', sources.join('\n'));
  // Dry-run only: validation must never repair a late file with a fresh map,
  // which would disagree with the controller/client names already emitted.
  for (let i = 0; i < files.length; i++)
    if (transformProductionFile(sources[i]!, map, files[i]!) !== sources[i])
      throw new Error(`Untransformed owned production identity in final artifact: ${files[i]}`);
}

export function productionObfuscationPlugin(seed: string): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'production-owned-identities',
    apply: 'build',
    enforce: 'post',
    configResolved(value) { config = value; },
    // A barrier is required: earlier async closeBundle producers must finish
    // before we inspect bytes; later SVG emitters must consume renamed HTML.
    closeBundle: { sequential: true, async handler() {
      const result = await obfuscateProductionTree(resolve(config.root, config.build.outDir), seed);
      console.log(`[production-identities] changed ${result.replacements}/${result.files} text assets`);
    } },
  };
}

export function productionIdentityAssertionPlugin(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'assert-final-production-identities',
    apply: 'build',
    enforce: 'post',
    configResolved(value) { config = value; },
    closeBundle: { sequential: true, async handler() {
      await assertProductionTree(resolve(config.root, config.build.outDir));
      console.log('[production-identities] final emitted identities validated');
    } },
  };
}
