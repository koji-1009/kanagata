// Where a schema says bytes: a binary string as a body or a part.

import { isBinaryMedia } from "../client.ts";
import { JsonObject, type Value } from "../input/json.ts";
import { itemTypes, type Ty } from "../ty/ty.ts";
import type { Ctx, RawPosition, Reader } from "./ctx.ts";
import { applied } from "./keys.ts";
import { saidKinds } from "./kinds.ts";

/**
 * Whether a type has a `Blob` in it. A reference has none: a schema with bytes is written
 * out where they are bytes (`reference`). One a `Blob` meets that admits no string leaves
 * none of it, as its kinds say once all components are converted (`withRefKinds`).
 */
export function hasBytes(cx: Ctx, t: Ty): boolean {
	const has = (u: Ty) => hasBytes(cx, u);
	switch (t.kind) {
		case "blob":
			return true;
		case "array":
			return has(t.elem);
		case "tuple":
			return itemTypes(t).some(has);
		case "object":
			return t.props.some((p) => has(p.ty));
		case "map":
			return [
				...t.props.map((p) => p.ty),
				...(t.keyed ?? []).map((k) => k.ty),
				...(t.index === undefined ? [] : [t.index]),
			].some(has);
		case "inter":
			if (t.items.some((u) => u.kind === "ref" && noString(cx, u.schema)))
				return t.items.some((u) => u.kind !== "blob" && has(u));
			return t.items.some(has);
		case "union":
			return t.items.some(has);
		default:
			return false;
	}
}

/** Whether the schema a reference's key names says kinds without strings. */
function noString(cx: Ctx, key: string): boolean {
	const { components } = cx;
	const v = components.schema(key);
	if (!(v instanceof JsonObject)) return false;
	const place = { base: components.base(key), scope: [] };
	const kinds = cx.refs.inPlace(place, () => saidKinds(cx, v, false));
	return kinds?.includes("string") === false;
}

/**
 * Whether a schema may have bytes where it is: a binary string as a body or a part, or a
 * part that is one for a multipart body; through `$ref`, composition and conditions too,
 * whether its type says them or not (`hasBytes` of its type tells).
 */
export function binaryAt(
	cx: Reader,
	v: Value,
	pos: RawPosition,
	seen = new Set<string>(),
): boolean {
	if (!(v instanceof JsonObject)) return false;
	return cx.refs.inOwnResource(v, () => bytesIn(cx, v, pos, seen));
}

function bytesIn(
	cx: Reader,
	v: JsonObject,
	pos: RawPosition,
	seen: Set<string>,
): boolean {
	if (
		cx.refs
			.eachTarget(v, seen, (t) => binaryAt(cx, t.value, pos, seen))
			.some(Boolean)
	)
		return true;
	if (!cx.version.readsSiblings(v)) return false;
	if (applied(v).some((m) => binaryAt(cx, m, pos, seen))) return true;
	const prefix = v.get("prefixItems");
	// The items of a part by name, or of a multipart body that is an array, are parts.
	const items = [v.get("items"), ...(Array.isArray(prefix) ? prefix : [])];
	if (pos === "parts") {
		const props = v.get("properties");
		const pp = v.get("patternProperties");
		// A schema reached as the body is another as a part of it.
		return (
			[
				...(props instanceof JsonObject ? props.entries.map(([, s]) => s) : []),
				...(pp instanceof JsonObject ? pp.entries.map(([, s]) => s) : []),
				v.get("additionalProperties"),
			].some((s) => s !== undefined && binaryAt(cx, s, "part")) ||
			items.some((s) => s !== undefined && binaryAt(cx, s, "item"))
		);
	}
	const t = v.get("type");
	if (
		(t === "string" || (Array.isArray(t) && t.includes("string"))) &&
		isBinaryString(cx, v)
	)
		return true;
	if (pos !== "part") return false;
	return items.some((s) => s !== undefined && binaryAt(cx, s, "part", seen));
}

/**
 * Raw bytes: `format: binary` (3.0, or with `binaryFormat`), or (3.1, 3.2) a string not
 * encoded as text (no `contentEncoding`, or MIME's identity `binary`; base64 and the like
 * are text) whose content is binary: a binary `contentMediaType`, or none with
 * `contentEncoding`, which OAS takes as `application/octet-stream`.
 */
export function isBinaryString(cx: Reader, v: JsonObject): boolean {
	// 3.0 says `format: binary` is bytes; 3.1 and 3.2 only with the option.
	if (
		(!cx.version.refSiblings || cx.options.binaryFormat) &&
		v.str("format") === "binary"
	)
		return true;
	const encoding = v.get("contentEncoding");
	if (encoding !== undefined && encoding !== "binary") return false;
	const media = v.str("contentMediaType");
	return media === undefined ? encoding === "binary" : isBinaryMedia(media);
}
