// Where a schema says bytes: a binary string as a body or a part.

import { isBinaryMedia } from "../client.ts";
import { JsonObject, type Value } from "../input/json.ts";
import { additional, applied, restItems } from "../input/vocab.ts";
import { union } from "../ty/algebra.ts";
import { BLOB, type Ty, type ValueKind } from "../ty/ty.ts";
import { KIND_TY } from "../ty/value-kinds.ts";
import type { Ctx, RawPosition, Reader } from "./ctx.ts";
import { keywordKinds, kindsBeside, text, typeKinds } from "./kinds.ts";
import {
	type Answers,
	admitsNone,
	saidByCondition,
	saidOfEach,
} from "./said.ts";

/**
 * Whether a schema has bytes where it is: a binary string as a body or a part, or a
 * part that is one for a multipart body; through `$ref` and the schemas it applies too,
 * its conditions among them, which its type may not say. `encoded` as for `isBinaryString`.
 */
export const binaryAt = (
	cx: Reader,
	v: Value,
	pos: RawPosition,
	encoded: boolean,
): boolean =>
	bytesAt(cx, v, pos, encoded, { reached: new Map(), encodings: new Map() });

/**
 * What `bytesAt` has read: the schemas references `reached`, by where, and whether their
 * strings are encoded, as one with bytes as a form may have none as a part of it; and what
 * `encodedAt` found of them.
 */
interface Seen {
	reached: Map<string, Set<string>>;
	encodings: Answers;
}

function bytesAt(
	cx: Reader,
	v: Value,
	pos: RawPosition,
	encoded: boolean,
	seen: Seen,
): boolean {
	if (!(v instanceof JsonObject)) return false;
	return cx.refs.inOwnResource(v, () => {
		const is = encoded || encodedAt(cx, v, pos, seen.encodings);
		return bytesIn(cx, v, pos, is, seen);
	});
}

function bytesIn(
	cx: Reader,
	v: JsonObject,
	pos: RawPosition,
	encoded: boolean,
	seen: Seen,
): boolean {
	// The schemas of the same value, and those of its parts, whose encoding is their own.
	const same = (s: Value) => bytesAt(cx, s, pos, encoded, seen);
	const at = (s: Value, p: RawPosition) => bytesAt(cx, s, p, false, seen);
	const key = `${pos} ${encoded}`;
	const reached = seen.reached.get(key) ?? new Set();
	seen.reached.set(key, reached);
	if (cx.refs.eachTarget(v, reached, (t) => same(t.value)).some(Boolean))
		return true;
	if (!cx.version.readsSiblings(v)) return false;
	if (applied(v).some(same)) return true;
	const prefix = v.get("prefixItems");
	// The items of a part by name, or of a multipart body that is an array, are parts.
	const items = [
		restItems(v)?.value,
		...(Array.isArray(prefix) ? prefix : []),
		v.get("contains"),
		v.get("unevaluatedItems"),
	];
	if (pos === "parts") {
		const props = v.get("properties");
		const pp = v.get("patternProperties");
		return (
			[
				...(props instanceof JsonObject ? props.entries.map(([, s]) => s) : []),
				...(pp instanceof JsonObject ? pp.entries.map(([, s]) => s) : []),
				additional(v)?.value,
				v.get("unevaluatedProperties"),
			].some((s) => s !== undefined && at(s, "part")) ||
			items.some((s) => s !== undefined && at(s, "item"))
		);
	}
	const t = v.get("type");
	if (
		(t === "string" || (Array.isArray(t) && t.includes("string"))) &&
		isBinaryString(cx, v, encoded)
	)
		return true;
	if (isUntypedBinary(cx, v, encoded)) return true;
	if (pos !== "part") return false;
	return items.some((s) => s !== undefined && at(s, "part"));
}

/** Whether a string may be bytes where it is: as a body or a part; elsewhere it is text. */
const mayBeBytes = (pos: RawPosition | undefined): boolean =>
	pos !== undefined && pos !== "parts";

/** Whether a schema says a `contentEncoding` that is text: any but MIME's identity, `binary`. */
function encodes(s: JsonObject): boolean {
	const encoding = s.get("contentEncoding");
	return encoding !== undefined && encoding !== "binary";
}

/**
 * Whether a schema says, where a string may be bytes, that those it admits are encoded as
 * text: as its `contentEncoding` or that of a schema that applies with it (`saidOfEach`).
 */
export const encodedAt = (
	cx: Reader,
	v: JsonObject,
	pos: RawPosition | undefined,
	known?: Answers,
): boolean =>
	mayBeBytes(pos) &&
	saidOfEach(
		cx,
		v,
		(s, said) =>
			encodes(s) || admitsNone(cx, s, "string") || saidByCondition(s, said),
		known,
	);

/**
 * The strings of a schema whose `type` names them: bytes are a `Blob` as a body or a part;
 * in JSON, a form or a parameter, text.
 */
export function strings(cx: Ctx, v: JsonObject): Ty {
	return mayBeBytes(cx.here) && isBinaryString(cx, v, cx.encoded)
		? BLOB
		: text(v);
}

/**
 * Raw bytes: `format: binary` (3.0, or with `binaryFormat`), or (3.1, 3.2) a string not
 * encoded as text (no `contentEncoding`, or MIME's identity `binary`; base64 and the like
 * are text), neither by the schema nor by one that applies with it (`encoded`), whose
 * content is binary: a binary `contentMediaType`, or none with `contentEncoding`, which OAS
 * takes as `application/octet-stream`.
 */
export function isBinaryString(
	cx: Reader,
	v: JsonObject,
	encoded: boolean,
): boolean {
	// 3.0 says `format: binary` is bytes; 3.1 and 3.2 only with the option.
	if (
		(!cx.version.refSiblings || cx.options.binaryFormat) &&
		v.str("format") === "binary"
	)
		return true;
	return isBinaryContent(v, encoded);
}

/**
 * Whether a schema without `type` says raw bytes, as OpenAPI 3.1 and 3.2 write them. One
 * whose keywords say it is an object or an array is that.
 */
export const isUntypedBinary = (
	cx: Reader,
	v: JsonObject,
	encoded: boolean,
): boolean =>
	isBinaryContent(v, encoded) &&
	typeKinds(cx, v) === undefined &&
	keywordKinds(cx, v).length === 0;

/** Whether a schema without `type` says raw bytes (`isUntypedBinary`) where a string may be bytes. */
export const isUntypedFile = (cx: Ctx, v: JsonObject): boolean =>
	mayBeBytes(cx.here) && isUntypedBinary(cx, v, cx.encoded);

/**
 * The type of a schema that is an `isUntypedFile`: a `Blob` for the strings among the kinds
 * the schemas that apply to the value say it is of (`kindsBeside`), any value of the others.
 */
export const untypedBinary = (cx: Ctx, v: JsonObject): Ty | undefined =>
	isUntypedFile(cx, v)
		? union(
				kindsBeside(cx, [v, ...cx.around]).map((k) =>
					k === "string" ? BLOB : KIND_TY[k as ValueKind],
				),
			)
		: undefined;

/** Whether a schema's `contentMediaType` or `contentEncoding` says raw bytes (see `isBinaryString`). */
function isBinaryContent(v: JsonObject, encoded: boolean): boolean {
	if (encoded) return false;
	const media = v.str("contentMediaType");
	return media === undefined
		? v.get("contentEncoding") === "binary"
		: isBinaryMedia(media);
}
