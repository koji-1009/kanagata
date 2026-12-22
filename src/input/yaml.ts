// YAML → the same `Value` the JSON parser produces: key order kept, numbers as written.

import {
	type Alias,
	isAlias,
	isMap,
	isScalar,
	isSeq,
	LineCounter,
	type ParsedNode,
	parseDocument,
	type Scalar,
	type ScalarTag,
} from "yaml";
import { type Diag, DiagError } from "./diag.ts";
import { GenerateError } from "./error.ts";
import {
	child,
	isJsonNumber,
	JsonNumber,
	JsonObject,
	type Value,
} from "./json.ts";

/**
 * Parses a YAML 1.2 document (core schema). Syntax errors throw a GenerateError of
 * kind `yaml` with `line:col`; a tag or directive that is not read, by `line:col` too,
 * and a merge key `<<` are added to `warnings`.
 */
export function parseYaml(src: string, warnings: Diag[]): Value {
	const lineCounter = new LineCounter();
	const position = (offset: number): string => {
		const { line, col } = lineCounter.linePos(offset);
		return `${line}:${col}`;
	};
	const syntaxError = (offset: number, msg: string): GenerateError =>
		new GenerateError("yaml", `${position(offset)}: ${msg}`);
	const doc = parseDocument(src, {
		lineCounter,
		// Messages without their position and an excerpt of the source.
		prettyErrors: false,
		// Keys are compared by their text (`keyText`), not by their values.
		uniqueKeys: false,
		// A document that declares YAML 1.1 is read as YAML 1.2 (YAML 1.2.2, 6.8.1).
		schema: "core",
		// YAML 1.1's own tags (!!binary, !!set) are not read, as any other tag is not.
		resolveKnownTags: false,
		customTags: [FLOAT_OF_INTEGER],
	});
	const [error] = doc.errors;
	if (error !== undefined) throw syntaxError(error.pos[0], error.message);
	for (const { pos, message } of doc.warnings)
		warnings.push({ at: position(pos[0]), msg: message });

	// An alias is the last node before it anchored with its name, not a copy: both are one
	// value, which the node has once it is converted.
	const anchored = new Map<string, Anchored>();
	const named = (alias: Alias, at: string): Anchored => {
		const found = anchored.get(alias.source);
		if (found === undefined)
			throw new DiagError(
				at,
				`alias *${alias.source} names no node anchored before it`,
			);
		return found;
	};
	const convert = (node: ParsedNode | null, at: string): Value => {
		// No node is null: a document of comments alone (YAML 1.2.2, 9.1.4), and the value of
		// a flow mapping's key without one, `{ id, name }` (7.4.2).
		if (node === null) return null;
		if (isAlias(node)) {
			const { node: target, value } = named(node, at);
			if (isScalar(target)) return scalar(target, at);
			if (value === undefined)
				throw new DiagError(
					at,
					`alias *${node.source} is inside the node it names`,
				);
			return value;
		}
		if (node.anchor === undefined) return convertNode(node, at);
		// Before the nodes inside it, which come after it and may be anchored with its name.
		const own: Anchored = { node };
		anchored.set(node.anchor, own);
		own.value = convertNode(node, at);
		return own.value;
	};
	const convertNode = (node: Anchored["node"], at: string): Value => {
		if (isMap(node)) {
			const names = new Set<string>();
			return new JsonObject(
				node.items.map(({ key, value }): [string, Value] => {
					const name = keyText(key, at);
					if (names.has(name))
						throw syntaxError(key.range[0], "Map keys must be unique");
					names.add(name);
					if (name === "<<" && isScalar(key) && key.type === "PLAIN")
						warnings.push({
							at,
							msg: "<< merges mappings only in YAML 1.1; read as a key named <<",
						});
					return [name, convert(value, child(at, name))];
				}),
			);
		}
		if (isSeq(node))
			return node.items.map((item, i) => convert(item, child(at, String(i))));
		return scalar(node, at);
	};
	/**
	 * Mapping keys are strings in JSON: a key written `200` or `true` is that text, and an
	 * alias is the text of the key or value it names.
	 */
	const keyText = (key: ParsedNode, at: string): string => {
		const node = isAlias(key) ? named(key, at).node : key;
		if (!isScalar(node))
			throw syntaxError(
				key.range[0],
				"a key must be a scalar, not a mapping or sequence",
			);
		// An alias may name a key too. The key itself is no value: `.inf` is a text here.
		if (node.anchor !== undefined) anchored.set(node.anchor, { node });
		return typeof node.value === "string" ? node.value : node.source;
	};
	return convert(doc.contents, "#");
}

/**
 * `!!float 5` is the number 5 (YAML 1.2.2, 10.3.2). The library's own float tags take only
 * numbers with a point or an exponent; it asks this one after its `!!int` for a plain `5`.
 */
const FLOAT_OF_INTEGER: ScalarTag = {
	default: true,
	tag: "tag:yaml.org,2002:float",
	test: /^[-+]?[0-9]+$/,
	resolve: Number,
};

/** A node with an anchor, and its value, if it is not a scalar, once it is converted. */
interface Anchored {
	readonly node: Exclude<ParsedNode, Alias>;
	value?: Value;
}

/**
 * Numbers keep the notation they are written in when it is a JSON number; YAML-only forms
 * (0x1F, 0o17) become the number they mean. `.inf` and `.nan`, which JSON has no number
 * for, are an error.
 */
function scalar({ value, source }: Scalar.Parsed, at: string): Value {
	if (typeof value !== "number") return value as Value;
	// First: a JSON number may be past a double's range (1e400).
	if (isJsonNumber(source)) return new JsonNumber(source);
	if (!Number.isFinite(value))
		throw new DiagError(at, `${source} is not a JSON number`);
	return new JsonNumber(String(value));
}
