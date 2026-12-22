// Where a schema says bytes: a binary string as a body or a part.

import { isBinaryMedia } from "../client.ts";
import { JsonObject, type Value } from "../input/json.ts";
import type { Ctx, RawPosition, Reader } from "./ctx.ts";
import { asserting } from "./not.ts";

/**
 * Whether a schema has bytes where it is: a binary string as a body or a part, or a
 * part that is one for a multipart body; through `$ref`, composition and conditions too.
 * `around` holds the schemas around it (`Ctx.around`).
 */
export function binaryAt(
	cx: Ctx,
	v: Value,
	pos: RawPosition,
	around: readonly JsonObject[] = [],
	seen = new Set<string>(),
): boolean {
	if (!(v instanceof JsonObject)) return false;
	return cx.refs.inOwnResource(v, () => bytesIn(cx, v, pos, around, seen));
}

function bytesIn(
	cx: Ctx,
	v: JsonObject,
	pos: RawPosition,
	around: readonly JsonObject[],
	seen: Set<string>,
): boolean {
	const siblings = cx.version.readsSiblings(v);
	const inside = siblings ? [...around, v] : around;
	if (
		cx.refs
			.eachTarget(v, seen, (t) => binaryAt(cx, t.value, pos, inside, seen))
			.some(Boolean)
	)
		return true;
	if (!siblings) return false;
	if (asserting(cx, v, around).some((m) => binaryAt(cx, m, pos, inside, seen)))
		return true;
	const prefix = v.get("prefixItems");
	// The items of a part by name, or of a multipart body that is an array, are parts.
	const items = [v.get("items"), ...(Array.isArray(prefix) ? prefix : [])];
	if (pos === "parts") {
		const props = v.get("properties");
		const pp = v.get("patternProperties");
		return (
			[
				...(props instanceof JsonObject ? props.entries.map(([, s]) => s) : []),
				...(pp instanceof JsonObject ? pp.entries.map(([, s]) => s) : []),
				v.get("additionalProperties"),
			].some((s) => s !== undefined && binaryAt(cx, s, "part", [], seen)) ||
			items.some((s) => s !== undefined && binaryAt(cx, s, "item", [], seen))
		);
	}
	const t = v.get("type");
	if (
		(t === "string" || (Array.isArray(t) && t.includes("string"))) &&
		isBinaryString(cx, v)
	)
		return true;
	if (pos !== "part") return false;
	return items.some(
		(s) => s !== undefined && binaryAt(cx, s, "part", [], seen),
	);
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
