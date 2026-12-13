// Media types → `Ty`: a request body's or response's `content`, a parameter's or header's
// schema or content, a response's headers.

import {
	isBinaryMedia,
	isFormMedia,
	isSequentialMedia,
	isTextMedia,
} from "./client.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { DiagError } from "./diag.ts";
import { booleanAt, documented, objectAt, refDescription } from "./fields.ts";
import { doc } from "./jsdoc.ts";
import { child, type JsonObject, type Value } from "./json.ts";
import { schema } from "./schema.ts";
import {
	array,
	BLOB,
	NUMBER,
	object,
	type Prop,
	prop,
	STRING,
	type Ty,
	UNKNOWN,
} from "./ty.ts";

/**
 * The type of a parameter or header (`kind`): its `schema`, or the schema of its one
 * `content` media type; OpenAPI requires one of the two. A parameter's `content` is that
 * schema for application/x-www-form-urlencoded, which the client encodes as it does any
 * parameter; for any other media type it is the serialized text, a string, since the
 * client has no document to serialize the value by. A response header is read, not sent,
 * so it keeps the schema.
 */
export function paramType(
	cx: Ctx,
	p: JsonObject,
	at: string,
	kind: "parameter" | "header",
): Ty {
	const s = p.get("schema");
	if (s !== undefined) return schema(cx, s, child(at, "schema"));
	const media = p.get("content");
	if (media === undefined)
		throw new DiagError(at, `a ${kind} must have schema or content`);
	const cAt = child(at, "content");
	const entries = objectAt(media, cAt, "content").entries;
	if (entries.length !== 1)
		throw new DiagError(
			cAt,
			`a ${kind}'s content must have exactly one media type`,
		);
	const [[mt, raw]] = entries as [[string, Value]];
	const mAt = child(cAt, mt);
	return mediaType(cx, raw, mAt, (m) => {
		const ty = schema(cx, m.get("schema") as Value, child(mAt, "schema"));
		const urlEncoded = essence(mt) === "application/x-www-form-urlencoded";
		return kind === "parameter" && !urlEncoded ? STRING : ty;
	});
}

/** The media type without parameters, in lower case, as the client compares it. */
export function essence(mt: string): string {
	return (mt.split(";")[0] as string).trim().toLowerCase();
}

/**
 * Runs `f` on a Media Type Object, which may be a `$ref` in OpenAPI 3.2
 * (`components.mediaTypes`); before 3.2, `$ref` is no field of it.
 */
export function mediaType<T>(
	cx: Reader,
	raw: Value,
	at: string,
	f: (m: JsonObject) => T,
): T {
	const media = (m: Value) => f(objectAt(m, at, "a media type"));
	if (!cx.version.v32) return media(raw);
	return cx.refs.derefIn(raw, at, media);
}

/** `{ Name: T }` for a response's `headers`; Content-Type is ignored, as OpenAPI requires. */
export function headers(
	cx: Ctx,
	response: JsonObject,
	at: string,
): Ty | undefined {
	const declared = response.get("headers");
	if (declared === undefined) return undefined;
	const base = child(at, "headers");
	const props: Prop[] = [];
	for (const [name, raw] of objectAt(declared, base, "headers").entries) {
		if (name.toLowerCase() === "content-type") continue;
		const hAt = child(base, name);
		const described = refDescription(cx, raw);
		cx.refs.derefIn(raw, hAt, (value) => {
			const h = objectAt(value, hAt, "a header");
			props.push(
				documented(
					name,
					paramType(cx, h, hAt, "header"),
					!booleanAt(h, hAt, "required"),
					doc(h, described),
				),
			);
		});
	}
	return props.length === 0 ? undefined : object(props);
}

/** A server-sent event as the client reads it: OpenAPI 3.2's schema for `text/event-stream`. */
const EVENT = object([
	prop("data", STRING),
	documented("event", STRING, true, undefined),
	documented("id", STRING, true, undefined),
	documented("retry", NUMBER, true, undefined),
]);

/**
 * `{ "<media type>": T }` for a non-empty `content`, keeping every media type.
 * A binary media type is `Blob` and a text one `string` whatever its schema says, as is
 * a form the client reads (`clientReads`, a path's response): that is what the client
 * reads and sends. The schema is still converted so its errors are reported. A sequential
 * media type (`application/jsonl`, `text/event-stream`, `multipart/mixed`) is the array of
 * its values, as the client reads and sends it: in 3.2 its schema, which applies to that
 * array, and its `itemSchema` types each item, `{ "<media type>": Item }` in `items`.
 */
export function content(
	cx: Ctx,
	owner: JsonObject,
	at: string,
	clientReads: boolean,
): { content?: Ty; items?: Ty } {
	const declared = owner.get("content");
	if (declared === undefined) return {};
	const base = child(at, "content");
	const media = objectAt(declared, base, "content");
	if (media.entries.length === 0) return {};
	const items: Prop[] = [];
	const props = media.entries.map(([mt, raw]) => {
		const mAt = child(base, mt);
		// Bytes are bytes in a body a wildcard names, which is sent as it is, and in
		// a multipart body's parts; elsewhere they are text in JSON or a form.
		const pos = essence(mt).startsWith("multipart/")
			? "parts"
			: mt.includes("*")
				? "body"
				: undefined;
		const sequential = isSequentialMedia(mt);
		// The values the client reads of a sequential media type: server-sent events as
		// their fields, others as they are.
		const value = essence(mt) === "text/event-stream" ? EVENT : UNKNOWN;
		const ty = mediaType(cx, raw, mAt, (m) => {
			const item = cx.version.v32 ? m.get("itemSchema") : undefined;
			// A multipart item is a part.
			const itemTy =
				item === undefined
					? value
					: cx.withRaw(pos === "parts" ? "item" : undefined, () =>
							schema(cx, item, child(mAt, "itemSchema")),
						);
			if (item !== undefined) items.push(prop(mt, itemTy));
			const s = m.get("schema");
			// A sequential media type's values are an array, of items itemSchema types.
			if (s === undefined) return sequential ? array(itemTy) : UNKNOWN;
			return cx.withRaw(pos, () => schema(cx, s, child(mAt, "schema")));
		});
		// OpenAPI 3.2 applies the schema to a sequential media type's values as an array.
		// Before 3.2 it says nothing of them, so the content is the array the client reads
		// and sends; a multipart request body there is sent from an object, by name.
		const untyped =
			sequential &&
			!cx.version.v32 &&
			(clientReads || !essence(mt).startsWith("multipart/"));
		const text =
			isTextMedia(mt) || (clientReads && isFormMedia(mt) && !sequential);
		return prop(
			mt,
			untyped ? array(value) : isBinaryMedia(mt) ? BLOB : text ? STRING : ty,
		);
	});
	return items.length === 0
		? { content: object(props) }
		: { content: object(props), items: object(items) };
}
