// The styles parameters and form fields are serialized in, and the content types of
// multipart fields and parts, as the call names them.

import { DiagError } from "../input/diag.ts";
import type { Located } from "../input/documents.ts";
import { child, get, JsonObject, type Value } from "../input/json.ts";
import type { Place } from "../input/resolver.ts";
import { applied, members } from "../input/vocab.ts";
import { render } from "../pattern/template.ts";
import { isBinaryString } from "../schema/binary.ts";
import type { Reader } from "../schema/ctx.ts";
import { closedKeys } from "../schema/keys.ts";
import { typeKinds, valueKinds } from "../schema/kinds.ts";
import { union } from "../ty/algebra.ts";
import type { Settled } from "../ty/converted.ts";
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
import {
	type FormType,
	fieldKinds,
	type Kind,
	partKinds,
} from "./form-kinds.ts";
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
 * (`fieldMedia`). `types` holds the types of the body's `content`, read as `settled` has
 * them.
 */
export function bodyStyles(
	cx: Reader,
	body: JsonObject,
	at: string,
	types: { content?: Ty; items?: Ty },
	settled: Settled,
): Prop[] {
	// A request body has content, which `content` has read.
	const declared = body.get("content") as Value;
	const base = child(at, "content");
	const typeOf = (content: Ty | undefined, mt: string) => {
		const props = content?.kind === "object" ? content.props : [];
		const ty = props.find((p) => p.key === mt)?.ty;
		return ty && settled.type(ty);
	};
	const out: Prop[] = [];
	for (const [mt, raw] of objectAt(declared, base, "content").entries) {
		const type = essence(mt);
		if (type !== URL_ENCODED && !type.startsWith("multipart/")) continue;
		const style = formStyle(cx, type, raw, child(base, mt), {
			whole: typeOf(types.content, mt) as Ty,
			item: typeOf(types.items, mt),
			component: settled.component,
		});
		if (style !== undefined) out.push(prop(mt, style));
	}
	return out;
}

/**
 * The styles and content types of the fields of a querystring parameter of type `ty`
 * (OpenAPI 3.2), where it is a form: its Encoding Objects are read as a URL-encoded body's.
 */
export function querystringStyle(
	cx: Reader,
	p: JsonObject,
	at: string,
	ty: Ty,
	settled: Settled,
): Ty | undefined {
	// Without a schema, `paramType` has read its content, which has one media type.
	if (p.get("schema") !== undefined) return undefined;
	const [[mt, raw]] = (p.get("content") as JsonObject).entries as [
		[string, Value],
	];
	const base = child(at, "content");
	if (essence(mt) !== URL_ENCODED) return undefined;
	return formStyle(cx, URL_ENCODED, raw, child(base, mt), {
		whole: settled.type(ty),
		component: settled.component,
	});
}

const URL_ENCODED = "application/x-www-form-urlencoded";

/** The styles and content types of the fields of a form of media type `type` (its essence). */
function formStyle(
	cx: Reader,
	type: string,
	raw: Value,
	at: string,
	ty: FormType,
): Ty | undefined {
	const form = type === URL_ENCODED;
	const styled =
		form || (type === "multipart/form-data" && cx.version.refSiblings);
	return mediaType(cx, raw, at, (m) => {
		const encoding = m.get("encoding");
		// OpenAPI 3.2: a multipart body that is an array, its parts by position. In
		// multipart/form-data such parts are named by the Encoding Object's headers,
		// which are not read: the client sends a form-data body from an object only.
		const ordered = !form && cx.version.v32 && type !== "multipart/form-data";
		const prefix = ordered ? m.get("prefixEncoding") : undefined;
		const rest = ordered ? m.get("itemEncoding") : undefined;
		if (prefix !== undefined || rest !== undefined) {
			if (encoding !== undefined)
				throw new DiagError(
					child(at, "encoding"),
					"encoding must not be present with prefixEncoding or itemEncoding",
				);
			return positionalMedia(at, prefix, rest, ty);
		}
		if (encoding === undefined) return undefined;
		const eAt = child(at, "encoding");
		const encodings = new Map(objectAt(encoding, eAt, "encoding").entries);
		const [props, closed] = formProperties(cx, m.get("schema"));
		const field = (name: string): StyledField => {
			const schemas = props.get(name) ?? [];
			const { said, open } = fieldKinds(ty, name);
			// Whether the schemas that name the field say it is of these kinds only: one does for
			// each object the form admits, or, where its type admits no field it does not say,
			// each of them does.
			const say = (kinds: readonly Kind[], of: Asking): boolean => {
				const ask = (s: Value) => onlyKinds(cx, s, kinds, of);
				const own = (s: JsonObject) => {
					const named = get(s.get("properties"), name);
					return (named !== undefined && ask(named)) || noObject(cx, s);
				};
				return (
					saidOfEach(cx, m.get("schema"), own) ||
					(!open &&
						schemas.length > 0 &&
						schemas.every((s) => cx.refs.inPlace(s.place, () => ask(s.value))))
				);
			};
			// Whether the strings of a URL-encoded body's field are bytes, which its type does
			// not say, as its schemas say; where its type has them in arrays only, of the items.
			const bytes = () => {
				const own = (said(false) as Kind[]).includes("scalar");
				return say(["bytes", "json"], own ? "each" : "items");
			};
			// Whether the field is of these kinds only, or, `perItem`, each item of an array: as
			// its type says, and, where that does not say it (a `then` names it, or it is not
			// sent), as its schemas do.
			const only = (kinds: readonly Kind[], perItem = false): boolean => {
				const each = said(perItem);
				if (
					(open || each === undefined) &&
					!say(kinds, perItem ? "each" : "value")
				)
					return false;
				const text = form && kinds.includes("bytes");
				return (each ?? []).every(
					(k) => kinds.includes(k) || (k === "scalar" && text && bytes()),
				);
			};
			const scalar = only(SCALAR);
			const enc = encodings.get(name);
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
			const media = fieldMedia(contentType, !form, (kinds) =>
				only(kinds, true),
			);
			return media === undefined ? { name, scalar } : { name, scalar, media };
		};
		const shorthand =
			closed && [...encodings.keys()].every((n) => props.has(n));
		// A field without an Encoding Object only tells whether one style may stand for all.
		const names = [...new Set([...props.keys(), ...encodings.keys()])].filter(
			(n) => shorthand || encodings.has(n),
		);
		return styleGroup(names.map(field), shorthand);
	});
}

/** An Encoding Object's `contentType`, where it has one, or an error: it must be a string. */
function contentTypeOf(e: JsonObject, at: string): string | undefined {
	const contentType = e.get("contentType");
	if (contentType === undefined || typeof contentType === "string")
		return contentType;
	throw new DiagError(child(at, "contentType"), "contentType must be a string");
}

/** A schema of a form field, with where it is read. */
interface FieldSchema {
	value: Value;
	place: Place;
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
 * The content types of the parts of a multipart body that is an array (OpenAPI 3.2), as
 * the call names them: `prefixEncoding` by position, `null` where a part has none to
 * name (see `fieldMedia`), and `itemEncoding` for the parts past them.
 */
function positionalMedia(
	at: string,
	prefix: Value | undefined,
	rest: Value | undefined,
	ty: FormType,
): Ty | undefined {
	const media = (enc: Value, eAt: string, from: number, to: number) => {
		const contentType = contentTypeOf(objectAt(enc, eAt, "an encoding"), eAt);
		if (contentType === undefined) return undefined;
		const typed = partKinds(ty, from, to);
		return fieldMedia(contentType, true, (kinds) =>
			typed.every((k) => kinds.includes(k)),
		);
	};
	const pAt = child(at, "prefixEncoding");
	const positions = arrayAt(prefix, pAt, "prefixEncoding").map((enc, i) =>
		media(enc, child(pAt, String(i)), i, i),
	);
	const items =
		rest === undefined
			? undefined
			: media(rest, child(at, "itemEncoding"), positions.length, Infinity);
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
 * The content types a field's or part's Encoding Object declares, as the call names one:
 * a list (`image/png, image/jpeg`) is its media types, a range (`text/*` or
 * `application/*+json`, with parameters or not) any media type it covers. None where every
 * value is a file, whose own type is sent, or one the one type declared is OpenAPI's
 * default for: `text/plain` for a scalar, `application/json` for an object or array.
 * `only` says whether every value is of these kinds. Bytes are `files` in a multipart body;
 * a URL-encoded one has their text, which any type but JSON writes alike.
 */
function fieldMedia(
	declared: string,
	files: boolean,
	only: (kinds: readonly Kind[]) => boolean,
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
	if (only(unnamed)) return undefined;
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
): [Map<string, FieldSchema[]>, boolean] {
	const props = new Map<string, FieldSchema[]>();
	let closed = false;
	eachApplied(cx, s, (form, sometimes) => {
		const named = form.get("properties");
		for (const [name, value] of named instanceof JsonObject
			? named.entries
			: [])
			props.set(name, [
				...(props.get(name) ?? []),
				{ value, place: cx.refs.place },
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

/** The kinds a style writes as a scalar. */
const SCALAR: readonly Kind[] = ["scalar", "bytes"];

/**
 * What `saidOfEach` has asked of the schemas references reach: the answers `known`, and those
 * it is `within`, so that a cycle is not followed again. Once one was (`cut`), a no may be
 * for that alone, and is not kept.
 */
interface Asked {
	known: Map<string, boolean>;
	within: Set<string>;
	cut: boolean;
}

/**
 * Whether a schema says something of each value it admits, as `own` tells of its keywords:
 * its own do, those of a schema a reference reaches or of an `allOf` member, or those of
 * every member of an `anyOf` or `oneOf`.
 */
function saidOfEach(
	cx: Reader,
	s: Value | undefined,
	own: (s: JsonObject) => boolean,
	asked: Asked = { known: new Map(), within: new Set(), cut: false },
): boolean {
	// `false` admits no value (`items: false` past a tuple's own).
	if (!(s instanceof JsonObject)) return s === false;
	const said = (m: Value) => saidOfEach(cx, m, own, asked);
	const target = (t: Located): boolean =>
		cx.refs.inTarget(t, () => {
			const reading = cx.refs.readingOf(t);
			const before = asked.known.get(reading);
			if (before !== undefined) return before;
			if (asked.within.has(reading)) {
				asked.cut = true;
				return false;
			}
			asked.within.add(reading);
			const is = said(t.value);
			asked.within.delete(reading);
			if (is || !asked.cut) asked.known.set(reading, is);
			return is;
		});
	return cx.refs.inOwnResource(
		s,
		() =>
			cx.refs.reached(s).some(target) ||
			(cx.version.readsSiblings(s) &&
				(own(s) ||
					members(s, ["allOf"]).some(said) ||
					["anyOf", "oneOf"].some((k) => {
						const each = members(s, [k]);
						return each.length > 0 && each.every(said);
					}))),
	);
}

/** Whether a schema's `type`, `const` or `enum` says that it admits no object. */
function noObject(cx: Reader, s: JsonObject): boolean {
	return [typeKinds(cx, s), valueKinds(s)].some(
		(kinds) => kinds !== undefined && !kinds.includes("object"),
	);
}

/**
 * What `onlyKinds` asks of: the `value`; the value, but `each` item of an array, as a form's
 * field sends them; or the `items` of a value that is an array, whose `type` need not say so.
 */
type Asking = "value" | "each" | "items";

/**
 * Whether a schema admits values of these kinds only, null aside, which a style or a form
 * leaves out: as its `type`, `enum`, `const`, references and composition say; any other
 * schema may admit all.
 */
function onlyKinds(
	cx: Reader,
	s: Value | undefined,
	kinds: readonly Kind[],
	of: Asking = "value",
): boolean {
	return saidOfEach(cx, s, (own) => ownKinds(cx, own, kinds, of));
}

/** `onlyKinds` as the schema's own `type`, `enum` or `const` says. */
function ownKinds(
	cx: Reader,
	s: JsonObject,
	kinds: readonly Kind[],
	of: Asking,
): boolean {
	const ofKind = (v: Value): boolean => v === null || kinds.includes(kindOf(v));
	const value = (v: Value): boolean =>
		of !== "value" && Array.isArray(v) ? v.every(ofKind) : ofKind(v);
	// An item that is `false` admits none there, nor past it.
	const items = () => {
		const said = s.get("prefixItems");
		const prefix = Array.isArray(said) ? said : [];
		const end = prefix.indexOf(false);
		return end === -1 ? [...prefix, s.get("items")] : prefix.slice(0, end);
	};
	const kindOfType = (t: Value): Kind => {
		if (t === "object" || t === "array") return "json";
		return t === "string" && isBinaryString(cx, s) ? "bytes" : "scalar";
	};
	const typed = (t: Value): boolean =>
		t === "null" ||
		(of !== "value" && t === "array"
			? items().every((item) => onlyKinds(cx, item, kinds))
			: kinds.includes(kindOfType(t)));
	const type = s.get("type") ?? (of === "items" ? "array" : undefined);
	const types =
		typeof type === "string" ? [type] : Array.isArray(type) ? type : undefined;
	if (types?.every(typed)) return true;
	const values = s.get("enum");
	if (Array.isArray(values) && values.every(value)) return true;
	const constant = s.get("const");
	return constant !== undefined && value(constant);
}

/** The kind of a JSON value that is not null. */
function kindOf(v: Value): Kind {
	return v instanceof JsonObject || Array.isArray(v) ? "json" : "scalar";
}
