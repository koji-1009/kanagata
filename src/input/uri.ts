// URI references as `$ref`, `$id` and `$self` write them: whether one is, its percent-encoding,
// a document's base URI.

import { get, type Value } from "./json.ts";

/** A URL without its fragment, nor an empty one. */
export function withoutFragment(url: URL): string {
	return url.href.slice(0, url.href.length - url.hash.length).replace(/#$/, "");
}

/** A URI reference (`$id`, `$self`) resolved against a base URI, without its fragment. */
export function resolveId(id: string, base: string): string {
	return withoutFragment(new URL(id, base));
}

/** A percent-encoded path segment, decoded. */
export function decodePath(segment: string): string {
	return decodeURIComponent(segment);
}

/**
 * Why a `$ref`, `$id` or `$self` is no URI reference: a URL does not parse from it (against
 * `base`), or its percent-encoding does not decode, as UTF-8, to the file path or JSON
 * Pointer it spells (`%zz`, `%FF`). undefined for a URI reference.
 */
export function notUriReference(s: string, base: string): string | undefined {
	if (!URL.canParse(s, base)) return "is not a URI reference";
	return decodes(s) ? undefined : "has a malformed percent-encoding";
}

/**
 * A 3.2 document's base URI: its `$self`, resolved against the URL it is read from, or
 * that URL; undefined where `$self` is no URI reference.
 */
export function selfBase(doc: Value, url: string): string | undefined {
	const self = get(doc, "$self");
	if (self === undefined) return url;
	if (typeof self !== "string" || notUriReference(self, url) !== undefined)
		return undefined;
	return resolveId(self, url);
}

/** Whether a URI's percent-encoding decodes, as UTF-8. */
export function decodes(uri: string): boolean {
	try {
		decodeURIComponent(uri);
		return true;
	} catch {
		return false;
	}
}
