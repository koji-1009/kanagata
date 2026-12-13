// The styles parameters and form fields are serialized in, and the content types of
// multipart fields and parts, as the call names them.

import { union } from "./algebra.ts";
import { binaryAt } from "./binary.ts";
import type { Reader } from "./ctx.ts";
import { DiagError } from "./diag.ts";
import type { Located } from "./documents.ts";
import { arrayAt, booleanAt, objectAt } from "./fields.ts";
import { child, get, JsonObject, str, type Value } from "./json.ts";
import { essence, mediaType } from "./media.ts";
import { render } from "./template.ts";
import { lit, NULL, object, type Prop, prop, type Ty, tuple } from "./ty.ts";

/**
 * A parameter or form field and the style it is serialized in, where that differs from
 * its default; `scalar` when its schema admits no object or array.
 */
export interface StyledField {
	name: string;
	literal?: string;
	/** The content types a form field declares, which the call names one of (see `fieldMedia`). */
	media?: Ty;
	scalar: boolean;
}

/** Each location's default style, and the styles OpenAPI defines for it. */
const PARAM_STYLES: Record<string, { fallback: string; styles: string[] }> = {
	path: { fallback: "simple", styles: ["simple", "label", "matrix"] },
	query: {
		fallback: "form",
		styles: ["form", "spaceDelimited", "pipeDelimited", "deepObject"],
	},
	header: { fallback: "simple", styles: ["simple"] },
	// `cookie` is OpenAPI 3.2.
	cookie: { fallback: "form", styles: ["form", "cookie"] },
};

/** Styles that write a scalar otherwise than the default of their location does. */
const SCALAR_STYLES = new Set(["label", "matrix", "cookie"]);

/**
 * Styles under which a scalar is written as the default writes it (`name=value`), in a
 * query and in a form: one of them may stand for every field, scalars without one too.
 */
const SAME_FOR_SCALARS = new Set([
	"form",
	"form-unexploded",
	"spaceDelimited",
	"pipeDelimited",
	"deepObject",
]);

/**
 * The style a parameter declares, as the call names it, where it serializes the values
 * its schema admits otherwise than its location's default; a parameter with `content` is
 * serialized by its media type. A style OpenAPI does not define for the location, or a
 * combination it marks n/a, is not one: the default applies.
 */
export function paramStyle(
	cx: Reader,
	loc: string,
	p: JsonObject,
	at: string,
): Omit<StyledField, "name"> {
	const declared = styleFields(p, at);
	const s = p.get("schema");
	if (s === undefined) return { scalar: false };
	const scalar = scalarOnly(cx, s, new Set());
	const rule = PARAM_STYLES[loc] as { fallback: string; styles: string[] };
	const style = declared.style ?? rule.fallback;
	if (!rule.styles.includes(style) || (style === "cookie" && !cx.version.v32))
		return { scalar };
	// allowReserved: in a query before 3.2; in 3.2 wherever the style percent-encodes.
	const reserved =
		declared.allowReserved === true &&
		(cx.version.v32 ? loc !== "header" && style !== "cookie" : loc === "query");
	const literal = styleLiteral(style, declared.explode, reserved);
	if (literal === undefined || literal === rule.fallback) return { scalar };
	if (scalar && !reserved && !SCALAR_STYLES.has(style)) return { scalar };
	return { literal, scalar };
}

/**
 * The styles and content types of a form body's fields, by media type, as its Encoding
 * Objects declare them. A field whose Encoding Object has style, explode or allowReserved
 * is serialized as a query parameter of that style, `form` when left out: in a URL-encoded
 * body, and in a multipart/form-data one in 3.1 and later (3.0 ignores them there). Any
 * other field of a URL-encoded or multipart body is serialized by its content type
 * (`fieldMedia`).
 */
export function bodyStyles(cx: Reader, body: JsonObject, at: string): Prop[] {
	// A request body has content, which `content` has read.
	const declared = body.get("content") as Value;
	const base = child(at, "content");
	const out: Prop[] = [];
	for (const [mt, raw] of objectAt(declared, base, "content").entries) {
		const form = essence(mt) === "application/x-www-form-urlencoded";
		if (!form && !essence(mt).startsWith("multipart/")) continue;
		const styled =
			form || (essence(mt) === "multipart/form-data" && cx.version.refSiblings);
		const mAt = child(base, mt);
		const style = mediaType(cx, raw, mAt, (m) => {
			const encoding = m.get("encoding");
			// OpenAPI 3.2: a multipart body that is an array, its parts by position. In
			// multipart/form-data such parts are named by the Encoding Object's headers,
			// which are not read: the client sends a form-data body from an object only.
			const multipart =
				!form && cx.version.v32 && essence(mt) !== "multipart/form-data";
			const prefix = multipart ? m.get("prefixEncoding") : undefined;
			const rest = multipart ? m.get("itemEncoding") : undefined;
			if (prefix !== undefined || rest !== undefined) {
				if (encoding !== undefined)
					throw new DiagError(
						child(mAt, "encoding"),
						"encoding must not be present with prefixEncoding or itemEncoding",
					);
				return positionalMedia(cx, m, mAt, prefix, rest);
			}
			if (encoding === undefined) return undefined;
			const eAt = child(mAt, "encoding");
			const named = objectAt(encoding, eAt, "encoding").entries;
			const [props, closed] = formProperties(cx, m.get("schema"));
			const field = (name: string, schema: Value | undefined): StyledField => {
				const scalar = scalarOnly(cx, schema, new Set());
				const enc = named.find(([n]) => n === name)?.[1];
				if (enc === undefined) return { name, scalar };
				const eNameAt = child(eAt, name);
				const e = objectAt(enc, eNameAt, "an encoding");
				const declared = styleFields(e, eNameAt);
				const contentType = contentTypeOf(e, eNameAt);
				if (
					styled &&
					(declared.style !== undefined ||
						declared.explode !== undefined ||
						declared.allowReserved !== undefined)
				) {
					const literal = fieldStyle(declared);
					// Without the reserved expansion of a URL, a style says nothing of a scalar.
					return scalar && (!form || !literal.endsWith("+reserved"))
						? { name, scalar }
						: { name, scalar, literal };
				}
				const media =
					contentType === undefined
						? undefined
						: fieldMedia(
								cx,
								contentType,
								schema === undefined
									? []
									: [{ value: schema, base: cx.refs.base }],
								true,
							);
				return media === undefined ? { name, scalar } : { name, scalar, media };
			};
			const fields = [...props].map(([name, schema]) => field(name, schema));
			for (const [name] of named)
				if (!props.has(name)) fields.push(field(name, undefined));
			return styleGroup(fields, closed && named.every(([n]) => props.has(n)));
		});
		if (style !== undefined) out.push(prop(mt, style));
	}
	return out;
}

/** An Encoding Object's `contentType`, where it has one, or an error: it must be a string. */
function contentTypeOf(e: JsonObject, at: string): string | undefined {
	const contentType = e.get("contentType");
	if (contentType === undefined || typeof contentType === "string")
		return contentType;
	throw new DiagError(child(at, "contentType"), "contentType must be a string");
}

/** A schema, with the base URI its `$ref`s resolve against. */
interface PartSchema {
	value: Value;
	base: string;
}

/**
 * The content types of the parts of a multipart body that is an array (OpenAPI 3.2), as
 * the call names them: `prefixEncoding` by position, `null` where a part has none to
 * name (see `fieldMedia`), and `itemEncoding` for the parts past them. A part's schemas
 * are its `prefixItems` or `items` member and the `itemSchema`, which apply both.
 */
function positionalMedia(
	cx: Reader,
	m: JsonObject,
	at: string,
	prefix: Value | undefined,
	rest: Value | undefined,
): Ty | undefined {
	const item = m.get("itemSchema");
	const each: PartSchema[] =
		item === undefined ? [] : [{ value: item, base: cx.refs.base }];
	const [heads, tail] = partSchemas(cx, m.get("schema"));
	const media = (enc: Value, eAt: string, schema: PartSchema | undefined) => {
		const contentType = contentTypeOf(objectAt(enc, eAt, "an encoding"), eAt);
		return contentType === undefined
			? undefined
			: fieldMedia(
					cx,
					contentType,
					schema === undefined ? each : [schema, ...each],
					false,
				);
	};
	const pAt = child(at, "prefixEncoding");
	const positions = arrayAt(prefix, pAt, "prefixEncoding").map((enc, i) =>
		media(enc, child(pAt, String(i)), i < heads.length ? heads[i] : tail),
	);
	const items =
		rest === undefined
			? undefined
			: media(rest, child(at, "itemEncoding"), tail);
	// The positions are all there, so that itemEncoding applies past them only.
	const props: Prop[] = [];
	if (
		positions.length > 0 &&
		(items !== undefined || positions.some((t) => t !== undefined))
	)
		props.push(prop("prefixEncoding", tuple(positions.map((t) => t ?? NULL))));
	if (items !== undefined) props.push(prop("itemEncoding", items));
	return props.length === 0 ? undefined : object(props);
}

/**
 * The schemas of the parts of a multipart array body, through `$ref`s, each with its own
 * base URI: its `prefixItems`, and its `items` for the rest.
 */
function partSchemas(
	cx: Reader,
	s: Value | undefined,
): [PartSchema[], PartSchema | undefined] {
	const r = str(s, "$ref");
	if (r !== undefined) {
		// The body's content, converted before, has resolved it.
		const target = cx.docs.tryLocate(r, cx.refs.base) as Located;
		return cx.refs.withBase(target.base, () => partSchemas(cx, target.value));
	}
	const located = (value: Value): PartSchema => ({ value, base: cx.refs.base });
	const prefix = get(s, "prefixItems");
	const items = get(s, "items");
	return [
		Array.isArray(prefix) ? prefix.map(located) : [],
		items === undefined ? undefined : located(items),
	];
}

/**
 * The content types a field's or part's Encoding Object declares, as the call names one:
 * a list (`image/png, image/jpeg`) is its media types, a range (`text/*`, with parameters
 * or not) any media type it covers. None where the value may be bytes, which a Blob's own
 * type says, or where the one type declared is the default for every value the schemas
 * (which apply all) admit: OpenAPI's, `text/plain` for a scalar, `application/json` for
 * an object or array. `perItem`, for a form field by name, reads an array's items each,
 * each a part; by position (not `perItem`), an array is one part.
 */
function fieldMedia(
	cx: Reader,
	declared: string,
	schemas: readonly PartSchema[],
	perItem: boolean,
): Ty | undefined {
	const any = (ask: (s: Value) => boolean) =>
		schemas.some((s) => cx.refs.withBase(s.base, () => ask(s.value)));
	if (any((s) => binaryAt(cx, s, perItem ? "part" : "item"))) return undefined;
	const types = declared
		.split(",")
		.map((t) => t.trim())
		.filter((t) => t !== "");
	const [only] = types;
	if (types.length === 1) {
		const lower = (only as string).toLowerCase();
		const defaultFor = (item: Value | undefined) =>
			(lower === "text/plain" && scalarOnly(cx, item, new Set())) ||
			(lower === "application/json" && jsonOnly(cx, item, new Set()));
		if (any((s) => (perItem ? eachItem(cx, s, defaultFor) : defaultFor(s))))
			return undefined;
	}
	return union(
		types.map((t) => {
			const range = /^([^/;\s]+)\/\*\s*(?:;.*)?$/.exec(t);
			if (range === null) return lit(JSON.stringify(t));
			const top = (range[1] as string).toLowerCase();
			return render([
				top === "*" ? { any: true } : { set: [top] },
				{ set: ["/"] },
				{ any: true },
			]);
		}),
	);
}

/**
 * Asks of the values a form field's encoding applies to each: an array schema's items
 * (through `$ref`s, against their own documents; `type` naming `array` among others too),
 * any other schema itself.
 */
function eachItem(
	cx: Reader,
	written: Value | undefined,
	ask: (item: Value | undefined) => boolean,
): boolean {
	const r = str(written, "$ref");
	if (r !== undefined) {
		// The body's content, converted before, has resolved it.
		const target = cx.docs.tryLocate(r, cx.refs.base) as Located;
		return cx.refs.withBase(target.base, () => eachItem(cx, target.value, ask));
	}
	const type = get(written, "type");
	const array =
		type === "array" || (Array.isArray(type) && type.includes("array"));
	return ask(array ? get(written, "items") : written);
}

/** The style an Encoding Object declares with style, explode or allowReserved, as the call names it. */
function fieldStyle(declared: {
	style?: string;
	explode?: boolean;
	allowReserved?: boolean;
}): string {
	const style = declared.style ?? "form";
	// A style OpenAPI does not define for a query, or a combination it marks n/a, is not
	// one: the field is serialized as a query parameter of the default style, form.
	if (!(PARAM_STYLES.query as { styles: string[] }).styles.includes(style))
		return "form";
	return (
		styleLiteral(style, declared.explode, declared.allowReserved === true) ??
		"form"
	);
}

/**
 * The properties a form's schema names, and whether it admits no others
 * (`additionalProperties: false`): only those of the schema itself, through `$ref`s.
 */
function formProperties(
	cx: Reader,
	written: Value | undefined,
): [Map<string, Value>, boolean] {
	let s = written;
	for (let r = str(s, "$ref"); r !== undefined; r = str(s, "$ref"))
		s = cx.docs.tryLocate(r, cx.refs.base)?.value;
	const named = get(s, "properties");
	const props = new Map(named instanceof JsonObject ? named.entries : []);
	return [props, get(s, "additionalProperties") === false];
}

/** A Parameter's or Encoding Object's style, explode and allowReserved, each where given. */
function styleFields(
	owner: JsonObject,
	at: string,
): { style?: string; explode?: boolean; allowReserved?: boolean } {
	const style = owner.get("style");
	if (style !== undefined && typeof style !== "string")
		throw new DiagError(child(at, "style"), "style must be a string");
	const out: { style?: string; explode?: boolean; allowReserved?: boolean } =
		{};
	if (style !== undefined) out.style = style;
	if (owner.get("explode") !== undefined)
		out.explode = booleanAt(owner, at, "explode");
	if (owner.get("allowReserved") !== undefined)
		out.allowReserved = booleanAt(owner, at, "allowReserved");
	return out;
}

/**
 * The name a call gives a style: the style, with `-exploded` or `-unexploded` where
 * explode is not its default (true for form and cookie), and `+reserved` for
 * allowReserved. deepObject has no explode (3.2: no effect; 3.0 and 3.1 define it only
 * exploded); spaceDelimited and pipeDelimited exploded are undefined, so none.
 */
function styleLiteral(
	style: string,
	explode: boolean | undefined,
	reserved: boolean,
): string | undefined {
	const exploding = style === "form" || style === "cookie";
	const e = explode ?? exploding;
	if ((style === "spaceDelimited" || style === "pipeDelimited") && e)
		return undefined;
	const name =
		style === "deepObject" || e === exploding
			? style
			: `${style}-${e ? "exploded" : "unexploded"}`;
	return reserved ? `${name}+reserved` : name;
}

/**
 * The styles of fields that differ from their default: one literal when every field has
 * it, or is a scalar it writes as the default does, and `shorthand` allows one (each
 * field the call can send is among `fields`); by name otherwise; undefined for none.
 */
export function styleGroup(
	fields: StyledField[],
	shorthand: boolean,
): Ty | undefined {
	const named = fields.filter(
		(f) => f.literal !== undefined || f.media !== undefined,
	);
	if (named.length === 0) return undefined;
	const first = named[0]?.literal;
	if (
		shorthand &&
		first !== undefined &&
		fields.every(
			(f) =>
				f.literal === first ||
				(f.literal === undefined &&
					f.media === undefined &&
					f.scalar &&
					SAME_FOR_SCALARS.has(first)),
		)
	)
		return lit(JSON.stringify(first));
	return object(
		named.map((f) => prop(f.name, f.media ?? lit(JSON.stringify(f.literal)))),
	);
}

/**
 * Whether a schema admits only scalars, no object or array, as its `type`, `enum`,
 * `const`, `$ref` and composition say; any other schema may be an object or array.
 * `seen` holds the schemas it is within, so a cycle is not followed again.
 */
function scalarOnly(
	cx: Reader,
	s: Value | undefined,
	seen: Set<Value>,
): boolean {
	return onlyKind(cx, s, false, seen);
}

/** Whether a schema admits only objects and arrays (and null), as `scalarOnly` reads it. */
function jsonOnly(cx: Reader, s: Value | undefined, seen: Set<Value>): boolean {
	return onlyKind(cx, s, true, seen);
}

/** Whether a schema admits only objects and arrays (`json`), or only scalars. */
function onlyKind(
	cx: Reader,
	s: Value | undefined,
	json: boolean,
	seen: Set<Value>,
): boolean {
	if (!(s instanceof JsonObject) || seen.has(s)) return false;
	seen.add(s);
	try {
		return kindSchema(cx, s, json, seen);
	} finally {
		seen.delete(s);
	}
}

function kindSchema(
	cx: Reader,
	s: JsonObject,
	json: boolean,
	seen: Set<Value>,
): boolean {
	const r = s.str("$ref");
	if (r !== undefined) {
		const target = cx.docs.tryLocate(r, cx.refs.base);
		if (
			target !== undefined &&
			cx.refs.withBase(target.base, () =>
				onlyKind(cx, target.value, json, seen),
			)
		)
			return true;
		// OpenAPI 3.0 ignores the keywords beside a $ref.
		if (!cx.version.refSiblings) return false;
	}
	// A value of the kind asked: null is left out of a form, so it is either.
	const ofKind = (v: Value) => v === null || isComposite(v) === json;
	const type = s.get("type");
	const types =
		typeof type === "string" ? [type] : Array.isArray(type) ? type : undefined;
	if (
		types?.every(
			(t) => t === "null" || (t === "object" || t === "array") === json,
		)
	)
		return true;
	const values = s.get("enum");
	if (Array.isArray(values) && values.every(ofKind)) return true;
	if (s.get("const") !== undefined && ofKind(s.get("const") as Value))
		return true;
	const all = s.get("allOf");
	if (Array.isArray(all) && all.some((m) => onlyKind(cx, m, json, seen)))
		return true;
	return ["anyOf", "oneOf"].some((k) => {
		const members = s.get(k);
		return (
			Array.isArray(members) &&
			members.length > 0 &&
			members.every((m) => onlyKind(cx, m, json, seen))
		);
	});
}

/** Whether a JSON value is an object or array. */
function isComposite(v: Value): boolean {
	return v instanceof JsonObject || Array.isArray(v);
}
