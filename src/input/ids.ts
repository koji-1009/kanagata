// The schema resources (`$id`) and anchors of the documents read, by absolute URI.

import {
	JsonObject,
	jsonKind,
	str,
	unescapeToken,
	type Value,
} from "./json.ts";
import { notUriReference, resolveId } from "./uri.ts";
import { DATA, NAME_MAPS, REFS } from "./vocab.ts";

/**
 * Fields whose values map names to objects that are no schemas. `paths` and `webhooks` do
 * too, but as fields of the document itself: a webhook named `properties` is one still.
 */
const OBJECT_MAPS = new Set([
	"responses",
	"parameters",
	"requestBodies",
	"headers",
	"callbacks",
	"pathItems",
	"mediaTypes",
	"encoding",
]);

/** Keywords and fields whose values map names to schemas or other objects, so their keys are names. */
const NAMES = new Set([
	...NAME_MAPS,
	...OBJECT_MAPS,
	"schemas",
	"paths",
	"webhooks",
]);

/**
 * Whether the keys of a key's value are names: those under one of `NAMES` are, but where
 * one has a string, a number or a list, as no schema or other object is (an extension,
 * `x-`, may be), or where one of `OBJECT_MAPS` has a map of schemas (`properties`). That
 * is a keyword, of a schema named so in a file of schemas (`headers`).
 */
const mapsNames = (key: string, v: Value): boolean =>
	NAMES.has(key) &&
	v instanceof JsonObject &&
	v.entries.every(
		([k, x]) =>
			(k.startsWith("x-") ||
				["object", "boolean", "null"].includes(jsonKind(x))) &&
			!(OBJECT_MAPS.has(key) && NAME_MAPS.includes(k) && mapsNames(k, x)),
	);

/**
 * Whether a key on the way of a `$ref`'s pointer, or the `last`, is a name where `indexIds`
 * read it as a keyword or a field: what the `$ref` reaches is no data (`default` in a file
 * that is a map of responses), nor a map of names (`headers` in one of schemas).
 */
export const isName = (key: string, last: boolean): boolean =>
	DATA.has(key) || (last && NAMES.has(key));

/** Whether a `$ref`'s fragment leads through such a name. */
const throughName = (fragment: string): boolean =>
	fragment.startsWith("/") &&
	fragment
		.split("/")
		.some((k, i, keys) => isName(unescapeToken(k), i === keys.length - 1));

/** What the document or another file declares by absolute URI, known inside it. */
export interface Declared {
	/** The URI it is known by, as a whole: the document's base URI, or the file's URL. */
	url: string;
	/** Its base URI: its `$self` (3.2), or the URL. */
	base: string;
	/** What it is, parsed. */
	root: Value;
	/** Its schema resources (`$id`). */
	ids: Map<string, Value>;
	/** Its `$anchor`s and `$dynamicAnchor`s. */
	anchors: Map<string, Value>;
}

/** The schema resources and anchors found in the documents read, with what the document declares. */
export interface Index extends Declared {
	/**
	 * What declares each `$dynamicAnchor`, by resource and name
	 * (`https://example.com/tree#node`): another file may have the same resource.
	 */
	dynamic: Map<string, Declared>;
	/** The names of the `$dynamicAnchor`s of each resource that has one. */
	dynamicNames: Map<string, Set<string>>;
	/** The resources that have a `$dynamicAnchor` of each name. */
	dynamicOwners: Map<string, Set<string>>;
	/** The absolute URI of each schema with an `$id`, resolved against the schemas around it. */
	resources: Map<Value, string>;
	/** The fragment of each `$dynamicRef` in the documents read, as it is looked up: an anchor's name, a pointer, or none. */
	dynamicRefs: Set<string>;
	/** The references through names read otherwise (`isName`) and their base URIs, whose targets are still to index. */
	through: { ref: string; base: string }[];
}

/** Adds a value to those of a key. */
const addTo = (
	all: Map<string, Set<string>>,
	key: string,
	value: string,
): unknown => all.set(key, (all.get(key) ?? new Set()).add(value));

/**
 * Adds the schema resources (`$id`) and `$anchor`s in `doc` to those of the document or file
 * it is in, `own`, and the rest to the index, by absolute URI. Values of `example`,
 * `default`, `const` and `enum` are data, not schemas, unless the key is a name (in
 * `properties`, `$defs`, `responses`, …).
 */
export function indexIds(
	index: Index,
	own: Declared,
	doc: Value,
	base: string,
): void {
	/** Notes the $id and the anchors of a schema: its base URI. */
	const declare = (v: JsonObject, base: string): string => {
		let here = base;
		const id = v.str("$id");
		// An $id that is not a URI cannot be referred to.
		if (id !== undefined && notUriReference(id, base) === undefined) {
			here = resolveId(id, base);
			if (!own.ids.has(here)) own.ids.set(here, v);
			if (!index.resources.has(v)) index.resources.set(v, here);
		}
		// A $dynamicAnchor is a plain-name fragment too (JSON Schema 2020-12, 8.2.2).
		for (const key of ["$anchor", "$dynamicAnchor"]) {
			const anchor = v.str(key);
			if (anchor !== undefined && !own.anchors.has(`${here}#${anchor}`))
				own.anchors.set(`${here}#${anchor}`, v);
		}
		const dynamic = v.str("$dynamicAnchor");
		if (dynamic !== undefined) {
			const uri = `${here}#${dynamic}`;
			if (!index.dynamic.has(uri)) index.dynamic.set(uri, own);
			addTo(index.dynamicNames, here, dynamic);
			addTo(index.dynamicOwners, dynamic, here);
		}
		return here;
	};
	const walk = (v: Value, base: string, names: boolean): void => {
		if (Array.isArray(v)) {
			for (const x of v) walk(x, base, false);
			return;
		}
		if (!(v instanceof JsonObject)) return;
		// An OpenAPI document's root is no schema: an $id or an anchor there says nothing (its
		// base URI is `$self`).
		const isDocument = v === own.root && str(v, "openapi") !== undefined;
		const here = isDocument ? base : declare(v, base);
		for (const key of REFS) {
			const ref = v.str(key);
			// One that is no URI reference reaches nothing.
			if (ref === undefined || notUriReference(ref, here) !== undefined)
				continue;
			// As it is looked up (`Documents.#find`): without a line end after it, say, as a folded
			// YAML scalar has.
			const fragment = new URL(ref, here).hash.slice(1);
			if (key === "$dynamicRef") index.dynamicRefs.add(fragment);
			if (throughName(fragment)) index.through.push({ ref, base: here });
		}
		for (const [k, x] of v.entries) {
			if (!names && DATA.has(k)) continue;
			walk(x, here, !names && mapsNames(k, x));
		}
	};
	walk(doc, base, false);
}
