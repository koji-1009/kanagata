// The styles parameters and form fields are serialized in, and the content types of
// multipart fields and parts, as the call names them.

import { DiagError } from "../input/diag.ts";
import type { Located } from "../input/documents.ts";
import { child, JsonObject, stringsIn, type Value } from "../input/json.ts";
import type { Place } from "../input/resolver.ts";
import { members } from "../input/vocab.ts";
import { render } from "../pattern/template.ts";
import { hasBytes } from "../schema/binary.ts";
import type { Ctx } from "../schema/ctx.ts";
import { asserting, closedKeys, isLeftOut } from "../schema/keys.ts";
import { union } from "../ty/algebra.ts";
import {
	ANY,
	admitsText,
	lit,
	NULL,
	object,
	type Prop,
	prop,
	type Ty,
	tuple,
} from "../ty/ty.ts";
import { arrayAt, booleanAt, objectAt } from "./fields.ts";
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
	cx: Ctx,
	loc: string,
	p: JsonObject,
	at: string,
): Omit<StyledField, "name"> {
	const declared = styleFields(p, at);
	const s = p.get("schema");
	if (s === undefined) return { scalar: false };
	const scalar = onlyKind(cx, s, "scalar");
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
 * (`fieldMedia`). `converted` holds the types of the body's `content`.
 */
export function bodyStyles(
	cx: Ctx,
	body: JsonObject,
	at: string,
	converted: { content?: Ty; items?: Ty },
): Prop[] {
	// A request body has content, which `content` has read.
	const declared = body.get("content") as Value;
	const base = child(at, "content");
	const out: Prop[] = [];
	for (const [mt, raw] of objectAt(declared, base, "content").entries) {
		const type = essence(mt);
		if (type !== URL_ENCODED && !type.startsWith("multipart/")) continue;
		const form = {
			whole: propTypes(converted.content, mt),
			items: propTypes(converted.items, mt),
		};
		const style = formStyle(cx, type, raw, child(base, mt), form);
		if (style !== undefined) out.push(prop(mt, style));
	}
	return out;
}

/**
 * The styles and content types of the fields of a querystring parameter (OpenAPI 3.2),
 * where it is a form: its Encoding Objects are read as a URL-encoded body's. `converted`
 * is its type.
 */
export function querystringStyle(
	cx: Ctx,
	p: JsonObject,
	at: string,
	converted: Ty,
): Ty | undefined {
	// Without a schema, `paramType` has read its content, which has one media type.
	if (p.get("schema") !== undefined) return undefined;
	const [[mt, raw]] = (p.get("content") as JsonObject).entries as [
		[string, Value],
	];
	const base = child(at, "content");
	if (essence(mt) !== URL_ENCODED) return undefined;
	const form = { whole: [converted], items: [] };
	return formStyle(cx, URL_ENCODED, raw, child(base, mt), form);
}

const URL_ENCODED = "application/x-www-form-urlencoded";

/** The types of a form: `whole`, and those of the `items` its `itemSchema` says (3.2). */
interface FormTypes {
	whole: Ty[];
	items: Ty[];
}

/** The members of a type's unions and intersections; a type that is neither is its one. */
function parts(t: Ty): Ty[] {
	return t.kind === "union" || t.kind === "inter"
		? t.items.flatMap(parts)
		: [t];
}

/**
 * The types a type gives a property, in each member of its unions and intersections: its
 * own, or those of the index signatures its key is of.
 */
function propTypes(t: Ty | undefined, key: string): Ty[] {
	if (t === undefined) return [];
	return parts(t).flatMap((m) => {
		if (m.kind !== "object" && m.kind !== "map") return [];
		const own = m.props.filter((p) => p.key === key);
		if (own.length > 0 || m.kind === "object") return own.map((p) => p.ty);
		const keyed = (m.keyed ?? []).filter((k) => admitsText(k.key, key));
		if (keyed.length > 0) return keyed.map((k) => k.ty);
		return m.index === undefined ? [] : [m.index];
	});
}

/**
 * Whether a type says that no object of it has a property (`key?: never`): every member of
 * a union does, or a member of an intersection. A reference says nothing here: the
 * component it names may have the property.
 */
function forbids(t: Ty, key: string): boolean {
	if (t.kind === "union") return t.items.every((m) => forbids(m, key));
	if (t.kind === "inter") return t.items.some((m) => forbids(m, key));
	const own = propTypes(t, key);
	return own.length > 0 && own.every((p) => p.kind === "never");
}

/** The types of an array's items from position `i` on, or at it alone (`one`), likewise. */
function itemTypesAt(t: Ty, i: number, one: boolean): Ty[] {
	return parts(t).flatMap((m) => {
		if (m.kind === "array") return [m.elem];
		if (m.kind !== "tuple") return [];
		const items = one ? [m.items[i] ?? m.rest] : [...m.items.slice(i), m.rest];
		return items.filter((t) => t !== undefined);
	});
}

/** The styles and content types of the fields of a form of media type `type` (its essence). */
function formStyle(
	cx: Ctx,
	type: string,
	raw: Value,
	at: string,
	types: FormTypes,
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
			return positionalMedia(cx, m, at, prefix, rest, types);
		}
		if (encoding === undefined) return undefined;
		const eAt = child(at, "encoding");
		const named = objectAt(encoding, eAt, "encoding").entries;
		const [props, closed] = formProperties(cx, m.get("schema"));
		const { bare } = requiredNames(cx, m.get("schema"));
		const typesOf = (name: string) =>
			types.whole.flatMap((t) => propTypes(t, name));
		// A field left out of this view, or that no value is of: the call cannot send it.
		const sent = (name: string): boolean => {
			if (types.whole.some((t) => forbids(t, name))) return false;
			if (typesOf(name).some((t) => t.kind !== "never")) return true;
			const schemas = props.get(name) ?? [];
			if (!says(cx, schemas, (s) => isLeftOut(cx, s))) return true;
			// Another member may be the one that requires it, without leaving it out: the type
			// does not say so where that member is a reference, or one of any object.
			return bare.has(name);
		};
		const field = (name: string): StyledField => {
			const schemas = props.get(name) ?? [];
			const scalar = says(cx, schemas, (s) => onlyKind(cx, s, "scalar"));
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
			const bytes = typesOf(name).some((t) => hasBytes(cx, t));
			const media =
				contentType === undefined || bytes
					? undefined
					: fieldMedia(cx, contentType, [schemas], true);
			return media === undefined ? { name, scalar } : { name, scalar, media };
		};
		const names = new Set([...props.keys(), ...named.map(([n]) => n)]);
		return styleGroup(
			[...names].filter(sent).map(field),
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
 * references reach, the schema itself and the schemas it applies (`asserting`), all but its
 * `allOf` members only `sometimes`: where they match, or their condition holds. `done`
 * holds the schemas references reached, and whether each was read as applying `sometimes`
 * only: one is read again only where it always applies after all, so that a cycle, which
 * the conversion reports, is not followed again.
 */
function eachApplied(
	cx: Ctx,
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
		for (const m of asserting(cx, s))
			eachApplied(cx, m, read, sometimes || !always.includes(m), done);
	});
}

/**
 * Whether the schemas of a field or part say something of each of its values: one that
 * always applies does, or, without one, every one that sometimes does. Of a field without
 * a schema, nothing is said.
 */
function says(
	cx: Ctx,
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
	cx: Ctx,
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
	// The parts from a position on: past the schema's own positions, those it says of the rest.
	const from = (i: number) => parts.slice(Math.min(i, parts.length - 1));
	// The parts from position `i` on, or the one at it alone.
	const media = (enc: Value, eAt: string, i: number, one: boolean) => {
		const contentType = contentTypeOf(objectAt(enc, eAt, "an encoding"), eAt);
		const values = one ? from(i).slice(0, 1) : from(i);
		const bytes = [
			...types.items,
			...types.whole.flatMap((t) => itemTypesAt(t, i, one)),
		].some((t) => hasBytes(cx, t));
		return contentType === undefined || bytes
			? undefined
			: fieldMedia(
					cx,
					contentType,
					values.map((schemas) => [...schemas, ...each]),
					false,
				);
	};
	const pAt = child(at, "prefixEncoding");
	const positions = arrayAt(prefix, pAt, "prefixEncoding").map((enc, i) =>
		media(enc, child(pAt, String(i)), i, true),
	);
	const items =
		rest === undefined
			? undefined
			: media(rest, child(at, "itemEncoding"), positions.length, false);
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
function partSchemas(cx: Ctx, s: Value | undefined): PartSchema[][] {
	const arrays: { prefix: PartSchema[]; rest: PartSchema[] }[] = [];
	eachApplied(cx, s, (array, sometimes) => {
		const schemas = (values: Value[]): PartSchema[] =>
			values.map((value) => ({ value, place: cx.refs.place, sometimes }));
		const prefix = array.get("prefixItems");
		const items = array.get("items");
		arrays.push({
			prefix: schemas(Array.isArray(prefix) ? prefix : []),
			rest: schemas(items === undefined ? [] : [items]),
		});
	});
	const longest = Math.max(0, ...arrays.map((a) => a.prefix.length));
	return Array.from({ length: longest + 1 }, (_, i) =>
		arrays.flatMap(({ prefix, rest }) => prefix[i] ?? rest),
	);
}

/**
 * The content types a field's or part's Encoding Object declares, as the call names one:
 * a list (`image/png, image/jpeg`) is its media types, a range (`text/*` or
 * `application/*+json`, with parameters or not) any media type it covers. None where the
 * one type declared is the default for every value the schemas admit: OpenAPI's,
 * `text/plain` for a scalar, `application/json` for an object or array. A value whose type
 * has a `Blob`, whose own type is sent, has none either: the callers ask `hasBytes`.
 * `values` holds the schemas of each value it is declared for: the field, or the parts.
 * `perItem`, for a form field by name, reads an array's items each, each a part; by
 * position (not `perItem`), an array is one part.
 */
function fieldMedia(
	cx: Ctx,
	declared: string,
	values: readonly (readonly PartSchema[])[],
	perItem: boolean,
): Ty | undefined {
	const types = declared
		.split(",")
		.map((t) => t.trim())
		.filter((t) => t !== "");
	const kind =
		types.length === 1
			? DEFAULT_FOR.get((types[0] as string).toLowerCase())
			: undefined;
	if (
		kind !== undefined &&
		values.every((schemas) =>
			says(cx, schemas, (s) => onlyKind(cx, s, kind, perItem)),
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
	cx: Ctx,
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

/** The names a schema has properties for (`said`), and those it requires without (`bare`). */
interface RequiredNames {
	said: Set<string>;
	bare: Set<string>;
}

/**
 * The names a form's schema says wherever it applies: its own properties, and those of its
 * references and `allOf` members. And those it, or a schema it applies (`asserting`),
 * requires where no schema that applies with it says them. `done` holds the names of each
 * schema a reference reached, as far as they are read, so that a cycle is not followed again.
 */
function requiredNames(
	cx: Ctx,
	s: Value | undefined,
	done = new Map<string, RequiredNames>(),
	out: RequiredNames = { said: new Set(), bare: new Set() },
): RequiredNames {
	if (!(s instanceof JsonObject)) return out;
	const add = (names: RequiredNames, always: boolean) => {
		if (always) for (const name of names.said) out.said.add(name);
		for (const name of names.bare) out.bare.add(name);
	};
	cx.refs.inOwnResource(s, () => {
		for (const t of cx.refs.reached(s))
			cx.refs.inTarget(t, () => {
				const reading = cx.refs.readingOf(t);
				const before = done.get(reading);
				if (before !== undefined) return add(before, true);
				const names = { said: new Set<string>(), bare: new Set<string>() };
				done.set(reading, names);
				add(requiredNames(cx, t.value, done, names), true);
			});
		if (!cx.version.readsSiblings(s)) return;
		const named = s.get("properties");
		add(
			{
				said: new Set(
					named instanceof JsonObject ? named.entries.map(([n]) => n) : [],
				),
				bare: new Set(stringsIn(s.get("required"))),
			},
			true,
		);
		const always = members(s, ["allOf"]);
		for (const m of asserting(cx, s))
			add(requiredNames(cx, m, done), always.includes(m));
	});
	for (const name of out.said) out.bare.delete(name);
	return out;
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

/** What a style or a form writes alike: scalars, or objects and arrays (`json`). */
type Kind = "scalar" | "json";

/**
 * Whether a schema admits values of one kind only, null aside, which a form leaves out:
 * as its `type`, `enum`, `const`, references and composition say; any other schema may
 * admit both. `perItem` asks it of an array's items, not of the array: a form's field
 * sends them each. `known` holds the answer for each schema a reference reached: no, while
 * it is asked, so that a cycle is not followed again.
 */
function onlyKind(
	cx: Ctx,
	s: Value | undefined,
	kind: Kind,
	perItem = false,
	known = new Map<string, boolean>(),
): boolean {
	// `false` admits no value (`items: false` past a tuple's own).
	if (!(s instanceof JsonObject)) return s === false;
	const target = (t: Located): boolean =>
		cx.refs.inTarget(t, () => {
			const reading = cx.refs.readingOf(t);
			const before = known.get(reading);
			if (before !== undefined) return before;
			known.set(reading, false);
			const is = onlyKind(cx, t.value, kind, perItem, known);
			known.set(reading, is);
			return is;
		});
	return cx.refs.inOwnResource(
		s,
		() =>
			cx.refs.reached(s).some(target) ||
			(cx.version.readsSiblings(s) && ownKind(cx, s, kind, perItem, known)),
	);
}

/** `onlyKind` as the keywords of the schema itself say. */
function ownKind(
	cx: Ctx,
	s: JsonObject,
	kind: Kind,
	perItem: boolean,
	known: Map<string, boolean>,
): boolean {
	const ofKind = (v: Value): boolean => v === null || kindOf(v) === kind;
	const value = (v: Value): boolean =>
		perItem && Array.isArray(v) ? v.every(ofKind) : ofKind(v);
	const items = () => {
		const prefix = s.get("prefixItems");
		return [...(Array.isArray(prefix) ? prefix : []), s.get("items")];
	};
	const typed = (t: Value): boolean =>
		t === "null" ||
		(perItem && t === "array"
			? items().every((item) => onlyKind(cx, item, kind))
			: (t === "object" || t === "array" ? "json" : "scalar") === kind);
	const type = s.get("type");
	const types =
		typeof type === "string" ? [type] : Array.isArray(type) ? type : undefined;
	if (types?.every(typed)) return true;
	const values = s.get("enum");
	if (Array.isArray(values) && values.every(value)) return true;
	const constant = s.get("const");
	if (constant !== undefined && value(constant)) return true;
	const member = (m: Value) => onlyKind(cx, m, kind, perItem, known);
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
	return v instanceof JsonObject || Array.isArray(v) ? "json" : "scalar";
}
