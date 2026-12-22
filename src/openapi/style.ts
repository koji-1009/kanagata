// The styles parameters and form fields are serialized in, and the content types of
// multipart fields and parts, as the call names them.

import { DiagError } from "../input/diag.ts";
import type { Located } from "../input/documents.ts";
import { child, JsonObject, type Value } from "../input/json.ts";
import type { Place } from "../input/resolver.ts";
import { members } from "../input/vocab.ts";
import { render } from "../pattern/template.ts";
import { isBinaryString } from "../schema/binary.ts";
import type { Reader } from "../schema/ctx.ts";
import { applied, closedKeys } from "../schema/keys.ts";
import { union } from "../ty/algebra.ts";
import {
	ANY,
	lit,
	NULL,
	object,
	type Prop,
	prop,
	type Ty,
	tuple,
} from "../ty/ty.ts";
import { arrayAt, booleanAt, objectAt } from "./fields.ts";
import { type FormTypes, fieldIsFile, partsAreFiles } from "./form-files.ts";
import { essence, mediaType } from "./media.ts";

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
	const scalar = onlyKinds(cx, s, SCALAR);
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
 * (`fieldMedia`). `types` holds the types of the body's `content`.
 */
export function bodyStyles(
	cx: Reader,
	body: JsonObject,
	at: string,
	types: { content?: Ty; items?: Ty },
): Prop[] {
	// A request body has content, which `content` has read.
	const declared = body.get("content") as Value;
	const base = child(at, "content");
	const out: Prop[] = [];
	for (const [mt, raw] of objectAt(declared, base, "content").entries) {
		const type = essence(mt);
		if (type !== URL_ENCODED && !type.startsWith("multipart/")) continue;
		const style = formStyle(cx, type, raw, child(base, mt), {
			whole: typeOf(types.content, mt) as Ty,
			item: typeOf(types.items, mt),
		});
		if (style !== undefined) out.push(prop(mt, style));
	}
	return out;
}

/**
 * The styles and content types of the fields of a querystring parameter (OpenAPI 3.2),
 * where it is a form: its Encoding Objects are read as a URL-encoded body's.
 */
export function querystringStyle(
	cx: Reader,
	p: JsonObject,
	at: string,
): Ty | undefined {
	// Without a schema, `paramType` has read its content, which has one media type.
	if (p.get("schema") !== undefined) return undefined;
	const [[mt, raw]] = (p.get("content") as JsonObject).entries as [
		[string, Value],
	];
	const base = child(at, "content");
	if (essence(mt) !== URL_ENCODED) return undefined;
	return formStyle(cx, URL_ENCODED, raw, child(base, mt));
}

const URL_ENCODED = "application/x-www-form-urlencoded";

/** The type of a media type among those of a `content`. */
function typeOf(content: Ty | undefined, mt: string): Ty | undefined {
	return content?.kind === "object"
		? content.props.find((p) => p.key === mt)?.ty
		: undefined;
}

/**
 * The styles and content types of the fields of a form of media type `type` (its essence).
 * Without `types`, none of them is a file.
 */
function formStyle(
	cx: Reader,
	type: string,
	raw: Value,
	at: string,
	types?: FormTypes,
): Ty | undefined {
	const form = type === URL_ENCODED;
	const styled =
		form || (type === "multipart/form-data" && cx.version.refSiblings);
	return mediaType(cx, raw, at, (m) => {
		const encoding = m.get("encoding");
		// OpenAPI 3.2: a multipart body that is an array, its parts by position. In
		// multipart/form-data such parts are named by the Encoding Object's headers,
		// which are not read: the client sends a form-data body from an object only.
		const multipart = !form && cx.version.v32 && type !== "multipart/form-data";
		const prefix = multipart ? m.get("prefixEncoding") : undefined;
		const rest = multipart ? m.get("itemEncoding") : undefined;
		if (prefix !== undefined || rest !== undefined) {
			if (encoding !== undefined)
				throw new DiagError(
					child(at, "encoding"),
					"encoding must not be present with prefixEncoding or itemEncoding",
				);
			// Only a body is multipart, which has types.
			return positionalMedia(cx, m, at, prefix, rest, types as FormTypes);
		}
		if (encoding === undefined) return undefined;
		const eAt = child(at, "encoding");
		const named = objectAt(encoding, eAt, "encoding").entries;
		const [props, closed] = formProperties(cx, m.get("schema"));
		const field = (name: string): StyledField => {
			const schemas = props.get(name) ?? [];
			const scalar = says(cx, schemas, (s) => onlyKinds(cx, s, SCALAR));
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
			if (contentType === undefined) return { name, scalar };
			const file = types !== undefined && fieldIsFile(types.whole, name);
			const media = fieldMedia(cx, contentType, [{ schemas, file }], {
				perItem: true,
				files: !form,
			});
			return media === undefined ? { name, scalar } : { name, scalar, media };
		};
		const names = new Set([...props.keys(), ...named.map(([n]) => n)]);
		return styleGroup(
			[...names].map((name) => field(name)),
			closed && named.every(([n]) => props.has(n)),
		);
	});
}

/** An Encoding Object's `contentType`, where it has one, or an error: it must be a string. */
function contentTypeOf(e: JsonObject, at: string): string | undefined {
	const contentType = e.get("contentType");
	if (contentType === undefined || typeof contentType === "string")
		return contentType;
	throw new DiagError(child(at, "contentType"), "contentType must be a string");
}

/**
 * A schema of a form field or part, with where it is read, and whether it applies only
 * `sometimes` (see `eachApplied`).
 */
interface PartSchema {
	value: Value;
	place: Place;
	sometimes: boolean;
}

/**
 * Reads the schemas that apply to the value a schema is, each where it is: those its
 * references reach, the schema itself and the schemas it applies (`applied`), all but its
 * `allOf` members only `sometimes`: where they match, or their condition holds. An `if`,
 * which asks and asserts nothing, is none. `done` holds the schemas references reached, and
 * whether each was read as applying `sometimes` only: one is read again only where it
 * always applies after all, so that a cycle, which the conversion reports, is not followed
 * again.
 */
function eachApplied(
	cx: Reader,
	s: Value | undefined,
	read: (s: JsonObject, sometimes: boolean) => void,
	sometimes = false,
	done = new Map<string, boolean>(),
): void {
	if (!(s instanceof JsonObject)) return;
	cx.refs.inOwnResource(s, () => {
		for (const t of cx.refs.reached(s))
			cx.refs.inTarget(t, () => {
				const reading = cx.refs.readingOf(t);
				const before = done.get(reading);
				if (before === false || before === sometimes) return;
				done.set(reading, sometimes);
				eachApplied(cx, t.value, read, sometimes, done);
			});
		if (!cx.version.readsSiblings(s)) return;
		read(s, sometimes);
		const always = members(s, ["allOf"]);
		for (const m of applied(s))
			if (m !== s.get("if"))
				eachApplied(cx, m, read, sometimes || !always.includes(m), done);
	});
}

/**
 * Whether the schemas of a field or part say something of each of its values: one that
 * always applies does, or, without one, every one that sometimes does. Of a field without
 * a schema, nothing is said.
 */
function says(
	cx: Reader,
	schemas: readonly PartSchema[],
	ask: (s: Value) => boolean,
): boolean {
	const asked = (s: PartSchema) => cx.refs.inPlace(s.place, () => ask(s.value));
	const always = schemas.filter((s) => !s.sometimes);
	if (always.length > 0) return always.some(asked);
	return schemas.length > 0 && schemas.every(asked);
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
	types: FormTypes,
): Ty | undefined {
	const item = m.get("itemSchema");
	const each: PartSchema[] =
		item === undefined
			? []
			: [{ value: item, place: cx.refs.place, sometimes: false }];
	const parts = partSchemas(cx, m.get("schema"));
	const own = parts.length - 1;
	// The parts from a position to another: past the schema's own positions, all are alike.
	const part = (from: number, to: number): PartValue => ({
		schemas: [...(parts[Math.min(from, own)] as PartSchema[]), ...each],
		file: partsAreFiles(types, from, to),
	});
	const media = (enc: Value, eAt: string, values: PartValue[]) => {
		const contentType = contentTypeOf(objectAt(enc, eAt, "an encoding"), eAt);
		return contentType === undefined
			? undefined
			: fieldMedia(cx, contentType, values, { perItem: false, files: true });
	};
	const pAt = child(at, "prefixEncoding");
	const positions = arrayAt(prefix, pAt, "prefixEncoding").map((enc, i) =>
		media(enc, child(pAt, String(i)), [part(i, i)]),
	);
	const past = positions.length;
	const items =
		rest === undefined
			? undefined
			: media(rest, child(at, "itemEncoding"), [
					...parts.slice(past, own).map((_, n) => part(past + n, past + n)),
					part(Math.max(past, own), Infinity),
				]);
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
 * The schemas of each part of a multipart array body by position, the last entry those of
 * every part past them: the `prefixItems` member, or the `items`, of each schema that
 * applies to the body.
 */
function partSchemas(cx: Reader, s: Value | undefined): PartSchema[][] {
	const arrays: { prefix: PartSchema[]; rest: PartSchema[] }[] = [];
	eachApplied(cx, s, (array, sometimes) => {
		const schemas = (values: Value[]): PartSchema[] =>
			values.map((value) => ({ value, place: cx.refs.place, sometimes }));
		const { prefix, rest } = itemSchemas(array);
		arrays.push({
			prefix: schemas(prefix),
			rest: schemas(rest === undefined ? [] : [rest]),
		});
	});
	const longest = Math.max(0, ...arrays.map((a) => a.prefix.length));
	return Array.from({ length: longest + 1 }, (_, i) =>
		arrays.flatMap(({ prefix, rest }) => prefix[i] ?? rest),
	);
}

/**
 * The schemas a schema has for an array's items: its `prefixItems` members, and `items` for
 * the others. A member that is `false` admits no item there, nor past it.
 */
function itemSchemas(s: JsonObject): {
	prefix: Value[];
	rest: Value | undefined;
} {
	const said = s.get("prefixItems");
	const prefix = Array.isArray(said) ? said : [];
	const end = prefix.indexOf(false);
	return end === -1
		? { prefix, rest: s.get("items") }
		: { prefix: prefix.slice(0, end), rest: false };
}

/** What a field or part may be: its schemas, and whether its type leaves it only a file. */
interface PartValue {
	schemas: readonly PartSchema[];
	file: boolean;
}

/**
 * The content types a field's or part's Encoding Object declares, as the call names one:
 * a list (`image/png, image/jpeg`) is its media types, a range (`text/*` or
 * `application/*+json`, with parameters or not) any media type it covers. None where every
 * value is a file, whose own type is sent, or one the one type declared is OpenAPI's
 * default for: `text/plain` for a scalar, `application/json` for an object or array.
 * `values` holds each value it is declared for: the field, or the parts.
 * `perItem`, for a form field by name, reads an array's items each, each a part, and leaves
 * a null out; by position (not `perItem`), an array is one part, and so is a null, as JSON.
 * Bytes are `files` in a multipart body; a URL-encoded one has their text, which any type
 * but JSON writes alike.
 */
function fieldMedia(
	cx: Reader,
	declared: string,
	values: readonly PartValue[],
	{ perItem, files }: { perItem: boolean; files: boolean },
): Ty | undefined {
	const types = declared
		.split(",")
		.map((t) => t.trim())
		.filter((t) => t !== "");
	const kind =
		types.length === 1
			? DEFAULT_FOR.get((types[0] as string).toLowerCase())
			: undefined;
	const unnamed: Kind[] = kind === undefined ? [] : [kind];
	if (files || kind !== "json") unnamed.push("bytes");
	if (perItem || kind === "json") unnamed.push("null");
	if (
		values.every(
			({ schemas, file }) =>
				file || says(cx, schemas, (s) => onlyKinds(cx, s, unnamed, perItem)),
		)
	)
		return undefined;
	return union(
		types.flatMap((t) => {
			const range = /^([^/;\s]+)\/\*(\+[^;\s]+)?\s*(?:;.*)?$/.exec(
				t.toLowerCase(),
			);
			if (range === null) return [lit(JSON.stringify(t))];
			const top = range[1] as string;
			const any = [top === "*" ? ANY : { set: [top] }, { set: ["/"] }, ANY];
			if (range[2] === undefined) return [render(any)];
			// What it covers may have parameters, which any text says without a suffix.
			const suffixed = [...any, { set: [range[2]] }];
			return [render(suffixed), render([...suffixed, { set: [";"] }, ANY])];
		}),
	);
}

/** The kind of value each default content type of a form's field or part is for. */
const DEFAULT_FOR: ReadonlyMap<string, Kind> = new Map([
	["text/plain", "scalar"],
	["application/json", "json"],
]);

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
 * The properties a form's schema names, each with the schemas that say it: its own, and
 * those of each schema that applies to the form (`eachApplied`). And whether one that
 * always applies admits no others (`closedKeys`).
 */
function formProperties(
	cx: Reader,
	s: Value | undefined,
): [Map<string, PartSchema[]>, boolean] {
	const props = new Map<string, PartSchema[]>();
	let closed = false;
	eachApplied(cx, s, (form, sometimes) => {
		const named = form.get("properties");
		for (const [name, value] of named instanceof JsonObject
			? named.entries
			: [])
			props.set(name, [
				...(props.get(name) ?? []),
				{ value, place: cx.refs.place, sometimes },
			]);
		if (!sometimes && closedKeys(form) !== undefined) closed = true;
	});
	return [props, closed];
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

/** What a style or a form writes alike: scalars, objects and arrays (`json`), strings of bytes, and null. */
type Kind = "scalar" | "json" | "bytes" | "null";

/** The kinds a style writes as a scalar, or leaves out (null). */
const SCALAR: readonly Kind[] = ["scalar", "bytes", "null"];

/**
 * What `onlyKinds` has asked of the schemas references reach: the answers `known`, and those
 * it is `within`, so that a cycle is not followed again. Once one was (`cut`), a no may be
 * for that alone, and is not kept.
 */
interface Asked {
	known: Map<string, boolean>;
	within: Set<string>;
	cut: boolean;
}

/**
 * Whether a schema admits values of these kinds only, as its `type`, `enum`, `const`,
 * references and composition say; any other schema may admit all. `perItem` asks it of an
 * array's items, not of the array: a form's field sends them each.
 */
function onlyKinds(
	cx: Reader,
	s: Value | undefined,
	kinds: readonly Kind[],
	perItem = false,
	asked: Asked = { known: new Map(), within: new Set(), cut: false },
): boolean {
	// `false` admits no value (`items: false` past a tuple's own).
	if (!(s instanceof JsonObject)) return s === false;
	const target = (t: Located): boolean =>
		cx.refs.inTarget(t, () => {
			const reading = cx.refs.readingOf(t);
			const before = asked.known.get(reading);
			if (before !== undefined) return before;
			if (asked.within.has(t.uri)) {
				asked.cut = true;
				return false;
			}
			asked.within.add(t.uri);
			const is = onlyKinds(cx, t.value, kinds, perItem, asked);
			asked.within.delete(t.uri);
			if (is || !asked.cut) asked.known.set(reading, is);
			return is;
		});
	return cx.refs.inOwnResource(
		s,
		() =>
			cx.refs.reached(s).some(target) ||
			(cx.version.readsSiblings(s) && ownKinds(cx, s, kinds, perItem, asked)),
	);
}

/** `onlyKinds` as the keywords of the schema itself say. */
function ownKinds(
	cx: Reader,
	s: JsonObject,
	kinds: readonly Kind[],
	perItem: boolean,
	asked: Asked,
): boolean {
	const ofKind = (v: Value): boolean => kinds.includes(kindOf(v));
	const value = (v: Value): boolean =>
		perItem && Array.isArray(v) ? v.every(ofKind) : ofKind(v);
	const items = () => {
		const { prefix, rest } = itemSchemas(s);
		return [...prefix, rest];
	};
	const kindOfType = (t: Value): Kind => {
		if (t === "object" || t === "array") return "json";
		if (t === "null") return "null";
		return t === "string" && isBinaryString(cx, s) ? "bytes" : "scalar";
	};
	const typed = (t: Value): boolean =>
		perItem && t === "array"
			? items().every((item) => onlyKinds(cx, item, kinds))
			: kinds.includes(kindOfType(t));
	const type = s.get("type");
	const types =
		typeof type === "string" ? [type] : Array.isArray(type) ? type : undefined;
	if (types?.every(typed)) return true;
	const values = s.get("enum");
	if (Array.isArray(values) && values.every(value)) return true;
	const constant = s.get("const");
	if (constant !== undefined && value(constant)) return true;
	const member = (m: Value) => onlyKinds(cx, m, kinds, perItem, asked);
	return (
		members(s, ["allOf"]).some(member) ||
		["anyOf", "oneOf"].some((k) => {
			const each = members(s, [k]);
			return each.length > 0 && each.every(member);
		})
	);
}

/** The kind of a JSON value. */
function kindOf(v: Value): Kind {
	if (v === null) return "null";
	return v instanceof JsonObject || Array.isArray(v) ? "json" : "scalar";
}
