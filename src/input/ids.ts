// The schema resources (`$id`) and anchors of the documents read, by absolute URI.

import { JsonObject, type Value } from "./json.ts";
import { notUriReference, resolveId } from "./uri.ts";
import { DATA, NAME_MAPS, REFS } from "./vocab.ts";

/** Keywords and fields whose values map names to schemas or other objects, so their keys are names. */
const NAMES = new Set([
	...NAME_MAPS,
	"schemas",
	"responses",
	"parameters",
	"requestBodies",
	"headers",
	"callbacks",
	"pathItems",
	"mediaTypes",
	"encoding",
	"content",
	"additionalOperations",
	"paths",
	"webhooks",
]);

/** The fields of a Link Object that name its operation: it has one of them. */
const LINKED = ["operationId", "operationRef"];

/** Whether a value in `links` is a Link Object, which has values to send, not schemas. */
const isLink = (v: Value): boolean =>
	v instanceof JsonObject && LINKED.some((k) => v.str(k) !== undefined);

/**
 * Whether a `$ref`'s fragment leads through a key whose value is data unless the key is a
 * name: what the `$ref` reaches is no data, so there it is one (`default` in a file that is
 * a map of responses).
 */
export const throughData = (fragment: string): boolean =>
	fragment.startsWith("/") && fragment.split("/").some((k) => DATA.has(k));

/** The schema resources and anchors found in the documents read. */
export interface Index {
	/** The document's schema resources (`$id`); another file's are known inside it alone (`Documents.#idsIn`). */
	ids: Map<string, Value>;
	anchors: Map<string, Value>;
	/** The `$dynamicAnchor`s, by resource and name (`https://example.com/tree#node`). */
	dynamic: Set<string>;
	/** The absolute URI of each schema with an `$id`, resolved against the schemas around it. */
	resources: Map<Value, string>;
	/** Whether a `$dynamicRef` is anywhere in the documents read. */
	dynamicRefs: boolean;
	/** The references through data (`throughData`) and their base URIs, whose targets are still to index. */
	through: { ref: string; base: string }[];
}

/**
 * Adds the schema resources (`$id`) in `doc` to `ids` and its `$anchor`s to the index, by
 * absolute URI. Values of `example`, `default`, `const` and `enum` are data, not schemas,
 * unless the key is a name (in `properties`, `$defs`, `responses`, …), and so are Link
 * Objects (`isLink`).
 */
export function indexIds(
	index: Index,
	ids: Map<string, Value>,
	doc: Value,
	base: string,
): void {
	const walk = (
		v: Value,
		base: string,
		names: boolean,
		links = false,
	): void => {
		if (Array.isArray(v)) {
			for (const x of v) walk(x, base, false);
			return;
		}
		if (!(v instanceof JsonObject)) return;
		let here = base;
		const id = v.str("$id");
		// An $id that is not a URI cannot be referred to.
		if (id !== undefined && notUriReference(id, base) === undefined) {
			here = resolveId(id, base);
			if (!ids.has(here)) ids.set(here, v);
			if (!index.resources.has(v)) index.resources.set(v, here);
		}
		// A $dynamicAnchor is a plain-name fragment too (JSON Schema 2020-12, 8.2.2).
		for (const key of ["$anchor", "$dynamicAnchor"]) {
			const anchor = v.str(key);
			if (anchor !== undefined && !index.anchors.has(`${here}#${anchor}`))
				index.anchors.set(`${here}#${anchor}`, v);
		}
		const dynamic = v.str("$dynamicAnchor");
		if (dynamic !== undefined) index.dynamic.add(`${here}#${dynamic}`);
		if (v.get("$dynamicRef") !== undefined) index.dynamicRefs = true;
		for (const key of REFS) {
			const ref = v.str(key);
			if (ref !== undefined && throughData(ref.slice(ref.indexOf("#") + 1)))
				index.through.push({ ref, base: here });
		}
		for (const [k, x] of v.entries) {
			if ((!names && DATA.has(k)) || (links && isLink(x))) continue;
			walk(x, here, !names && NAMES.has(k), !names && k === "links");
		}
	};
	walk(doc, base, false);
}
