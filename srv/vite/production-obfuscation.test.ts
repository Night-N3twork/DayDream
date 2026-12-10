import { describe, expect, it, test } from 'vitest';
import { runInNewContext } from 'node:vm';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createProductionMap, transformProductionJavaScript, transformProductionText, LIGHTSPEED_NAMES, obfuscateProductionTree, assertProductionTree } from './production-obfuscation';

test('one mapping preserves cross-file field, destructuring and reflected RPC access', () => {
  const producer = 'const rawClientUrl=7; globalThis.packet={rawClientUrl, initialHeaders:9};';
  const consumer = 'const {rawClientUrl: value}=packet; globalThis.result=[value,Reflect.get(packet,"initialHeaders"),packet?.rawClientUrl];';
  const map = createProductionMap('fixture', producer + consumer);
  const context = {};
  runInNewContext(transformProductionJavaScript(producer, map) + transformProductionJavaScript(consumer, map), context);
  expect((context as any).result).toEqual([7, 9, 7]);
  expect(transformProductionJavaScript(producer + consumer, map)).not.toContain('rawClientUrl');
  expect(createProductionMap('fixture', producer + consumer)).toEqual(map);
  expect(createProductionMap('other', producer + consumer)).not.toEqual(map);
});

test('keeps external contracts, URL contents, regexes, comments and arbitrary strings intact', () => {
  const source = 'const a="https://example.test/rawClientUrl"; const b="text rawClientUrl"; const c=/rawClientUrl/; /* rawClientUrl */ globalThis.createFrame=1; globalThis.setTransport=2;';
  expect(transformProductionJavaScript(source, createProductionMap('fixture', source))).toBe(source);
});

test('renames exact escaped keys and class methods without touching browser APIs', () => {
  const source = 'class C { sendSetCookie(){return 3} } const c=new C();globalThis.result=[c["sendSet\\u0043ookie"](),typeof navigator.serviceWorker];';
  const map = createProductionMap('fixture', source);
  const transformed = transformProductionJavaScript(source, map);
  const context = { navigator: { serviceWorker: {} } };
  runInNewContext(transformed, context);
  expect((context as any).result).toEqual([3, 'object']);
  expect(transformed).not.toContain('sendSetCookie');
});

test('rejects malformed executable input instead of silently emitting broken code', () => {
  expect(() => transformProductionJavaScript('const x = ;', {})).toThrow(/parse/i);
});

test('rewrites decoded relative asset paths but preserves escaped remote URLs', () => {
  const source = String.raw`globalThis.result=["./ob-fonts\u002ejs","https:\/\/cdn.example/ob-fonts.js"];`;
  const map = createProductionMap('fixture', source);
  const context = {};
  runInNewContext(transformProductionJavaScript(source, map), context);
  expect((context as any).result).toEqual([`./${map['ob-fonts.js']}`, 'https://cdn.example/ob-fonts.js']);
});

test.each([
  'globalThis.packet={rawClientUrl:7};globalThis.result=Function("return packet.rawClientUrl")();',
  'globalThis.packet={rawClientUrl:7};globalThis.result=packet[`rawClient${"Url"}`];',
  'const packet={["raw"+"ClientUrl"]:7};globalThis.result=packet.rawClientUrl;',
  'const theme="dark";globalThis.result=`body.font-obfuscation-ready.${theme}`;',
])('rejects unsupported generated consumers before renaming their producer: %s', source => {
  expect(() => transformProductionJavaScript(source, createProductionMap('fixture', source))).toThrow(/unsupported/i);
});

test.each(['application/json', '"application/json"', "'application/ld+json'"])(
  'preserves inert script data with type=%s', async type => {
    const dir = await mkdtemp('/tmp/opencode/production-inert-');
    try {
      const html = `<script type=${type}>{"initialHeaders":[],"asset":"ob-fonts.js"}</script>`;
      await writeFile(`${dir}/index.html`, html);
      await obfuscateProductionTree(dir, 'fixture');
      expect(await readFile(`${dir}/index.html`, 'utf8')).toBe(html);
    } finally { await rm(dir, { recursive: true, force: true }); }
  },
);

test('renames owned attributes on inert scripts without changing their payload', async () => {
  const dir = await mkdtemp('/tmp/opencode/production-inert-id-');
  try {
    await writeFile(`${dir}/index.html`, '<script id="ddx-gtag-inline" type="text/plain">ob-fonts.js</script>');
    await obfuscateProductionTree(dir, 'fixture');
    const html = await readFile(`${dir}/index.html`, 'utf8');
    expect(html).not.toContain('ddx-gtag-inline');
    expect(html).toContain('>ob-fonts.js</script>');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('final tree transforms inline workers and client consistently, preserving binary bytes', async () => {
  const dir = await mkdtemp('/tmp/opencode/production-tree-');
  try {
    await writeFile(`${dir}/client.js`, 'globalThis.packet={rawClientUrl:7};');
    await writeFile(`${dir}/index.html`, '<script>globalThis.result=packet.rawClientUrl</script>');
    const binary = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
    await writeFile(`${dir}/engine.wasm`, binary);
    await obfuscateProductionTree(dir, 'fixture');
    const context = {};
    runInNewContext(await readFile(`${dir}/client.js`, 'utf8'), context);
    const html = await readFile(`${dir}/index.html`, 'utf8');
    expect(html).not.toContain('rawClientUrl');
    runInNewContext(html.slice(8, -9), context);
    expect((context as any).result).toBe(7);
    expect(await readFile(`${dir}/engine.wasm`)).toEqual(binary);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('font assets, config and class selectors stay wired after final-tree renaming', async () => {
  const dir = await mkdtemp('/tmp/opencode/production-font-');
  try {
    await writeFile(`${dir}/ob-fonts.js`, 'globalThis.FONT_OBFUSCATION_CONFIG={ready:true};globalThis.result="font-obfuscation-ready";');
    await writeFile(`${dir}/ob-fonts.css`, 'body.font-obfuscation-ready{color:red}');
    await writeFile(`${dir}/index.html`, '<link href="./ob-fonts.css"><script src="./ob-fonts.js"></script>');
    await obfuscateProductionTree(dir, 'fixture');
    const html = await readFile(`${dir}/index.html`, 'utf8');
    expect(html).not.toContain('ob-fonts');
    const cssPath = html.match(/href="\.\/([^"]+)"/)![1]!;
    const jsPath = html.match(/src="\.\/([^"]+)"/)![1]!;
    const css = await readFile(`${dir}/${cssPath}`, 'utf8');
    const script = await readFile(`${dir}/${jsPath}`, 'utf8');
    const context = {};
    runInNewContext(script, context);
    expect(css).toContain(`body.${(context as any).result}{color:red}`);
    expect(script).not.toContain('FONT_OBFUSCATION_CONFIG');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('owned host IDs agree across markup, selectors and styles without renaming theme keys', async () => {
  const dir = await mkdtemp('/tmp/opencode/production-host-id-');
  try {
    await writeFile(`${dir}/index.html`, '<div id="app-host"></div><script>globalThis.host="app-host";globalThis.selector="#app-host";globalThis.theme={"tab-active-bg-color":"red"};</script>');
    await writeFile(`${dir}/host.css`, '#app-host{color:var(--tab-active-bg-color)}');
    await obfuscateProductionTree(dir, 'fixture');
    const html = await readFile(`${dir}/index.html`, 'utf8');
    const context = {};
    runInNewContext(html.match(/<script>(.*)<\/script>/)![1]!, context);
    const { host, selector, theme } = context as any;
    expect(html).not.toContain('app-host');
    expect(html).toContain(`id="${host}"`);
    expect(selector).toBe(`#${host}`);
    expect(await readFile(`${dir}/host.css`, 'utf8')).toBe(`${selector}{color:var(--tab-active-bg-color)}`);
    expect(theme).toEqual({ 'tab-active-bg-color': 'red' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('maps the owned post-scrub extension container as a complete identity', () => {
  const source = 'globalThis.container="__eT6b3j_extensions__";globalThis.selector="#__eT6b3j_extensions__";';
  const map = createProductionMap('fixture', source);
  const output = transformProductionJavaScript(source, map);
  const context = {};
  runInNewContext(output, context);
  expect(output).not.toContain('_extensions__');
  expect((context as any).selector).toBe(`#${(context as any).container}`);
});

test('final gate rejects an owned field reintroduced by a late worker emitter without rewriting it', async () => {
  const dir = await mkdtemp('/tmp/opencode/production-final-gate-');
  try {
    await writeFile(`${dir}/client.js`, 'globalThis.packet={initialHeaders:7};');
    await obfuscateProductionTree(dir, 'fixture');
    await expect(assertProductionTree(dir)).resolves.toBeUndefined();
    const late = 'self.onmessage=()=>self.postMessage({initialHeaders:7});';
    await writeFile(`${dir}/late-worker.js`, late);
    await expect(assertProductionTree(dir)).rejects.toThrow(/late-worker\.js/);
    expect(await readFile(`${dir}/late-worker.js`, 'utf8')).toBe(late);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.each(['production-rename-map.json', 'client.js.map'])('final gate rejects private build report %s in served output', async name => {
  const dir = await mkdtemp('/tmp/opencode/production-private-map-');
  try {
    await writeFile(`${dir}/${name}`, '{}');
    await expect(assertProductionTree(dir)).rejects.toThrow(/private|map/i);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Ownership audit (LIGHTSPEED_NAMES): repo grep shows no source consumers of
// `wisp_connections` / `WispConnection` / `WispWebSocket` outside the bundled
// Emscripten glue, which self-assigns via exact string literals (renamed
// consistently by this transform).
describe('LIGHTSPEED_NAMES exact-match transform', () => {
	const map = createProductionMap('seed-fixture', [
		"'wisp'", "'wisp:encoded'", "'wisp:changed'",
		'wss://x/y/wisp/', "'/wisp/'", 'wispUrl', '__ddxOverrideWisp',
		'wisp:{wisp_connections:1,WispConnection:2,WispWebSocket:3}',
	].join('\n'));

	it('allocates every lightspeed name in the production map', () => {
		expect(Object.keys(map)).toEqual(expect.arrayContaining([...LIGHTSPEED_NAMES]));
	});
	it('renames exact string literals and identifiers', () => {
		const out = transformProductionJavaScript(`const k = "wisp"; f("wisp:encoded"); a.wisp = cfg.wisp;`, map);
		expect(out).not.toContain('"wisp"');
		expect(out).toContain(map['wisp']!);
	});
	it('never rewrites the /wisp/ path or wispUrl', () => {
		const src = `const u = "/wisp/"; const w = wss("wss://h/wisp/"); const n = obj.wispUrl;`;
		const out = transformProductionJavaScript(src, map);
		expect(out).toContain('"/wisp/"');
		expect(out).toContain('wss://h/wisp/');
		expect(out).toContain('obj.wispUrl');
	});
	it('renames shorthand properties and member access identically', () => {
		const src = `const cfg = { kind, wisp }; use(cfg.wisp);`;
		const out = transformProductionJavaScript(src, map);
		expect(out).not.toContain('wisp');
		const tokens = out.match(new RegExp(map['wisp']!, 'g')) ?? [];
		expect(tokens.length).toBe(2);
	});
	it('leaves /wisp/ intact in markup text while renaming bare attribute values', () => {
		const html = `<a href="/wisp/">x</a><i data-k="wisp">y</i>`;
		const out = transformProductionText(html, map); // text transform extended for LIGHTSPEED boundary rule
		expect(out).toContain('href="/wisp/"');
		expect(out).toContain(`data-k="${map['wisp']}"`);
	});
});
