// Paths, webhooks and operations → `Ty`.

import { binaryAt } from "./binary.ts";
import {
	isBinaryMedia,
	isFormMedia,
	isSequentialMedia,
	isTextMedia,
	METHODS,
} from "./client.ts";
import type { Ctx } from "./ctx.ts";
import { DiagError } from "./diag.ts";
import type { Located } from "./documents.ts";
import { doc, docText } from "./jsdoc.ts";
import { child, get, JsonObject, str, stringsIn, type Value } from "./json.ts";
import { schema } from "./schema.ts";
import { render } from "./template.ts";
import {
	array,
	BLOB,
	lit,
	NULL,
	NUMBER,
	object,
	opRef,
	type Prop,
	prop,
	type Segment,
	STRING,
	type Ty,
	tuple,
	UNKNOWN,
	union,
	type View,
} from "./ty.ts";

const LOCATIONS = ["path", "query", "querystring", "header", "cookie"];

/** Header parameters OpenAPI says to ignore, in lower case. */
const RESERVED_HEADERS = ["accept", "content-type", "authorization"];

interface Paths {
	paths: Prop[];
	/** Present only when the document has `webhooks` and is 3.1 or later. */
	webhooks?: Prop[];
	operations: Prop[];
	/** Where each of `operations` is. */
	operationsAt: string[];
}

/** A property with optional documentation. */
function documented(
	key: string,
	ty: Ty,
	optional: boolean,
	d: string | undefined,
): Prop {
	return d === undefined
		? { key, ty, optional }
		: { key, ty, optional, doc: d };
}

/** `operations` by operationId: its declaration and where it is. */
type Operations = Map<string, { prop: Prop; at: string }>;

/** `paths` and `webhooks`: both map names to Path Items, and share `operations`. */
export function paths(cx: Ctx, root: JsonObject): Paths {
	const operations: Operations = new Map();
	const out: Paths = {
		paths: pathItems(cx, root, "paths", operations),
		operations: [],
		operationsAt: [],
	};
	// `webhooks` is an OpenAPI 3.1 field, no field of a 3.0 document (whose schemas ignore
	// the keywords next to `$ref`).
	if (cx.version.refSiblings && root.get("webhooks") !== undefined)
		out.webhooks = pathItems(cx, root, "webhooks", operations);
	out.operations = [...operations.values()].map((o) => o.prop);
	out.operationsAt = [...operations.values()].map((o) => o.at);
	return out;
}

/**
 * Adds an operation with an operationId, which OpenAPI requires to be unique among all
 * operations the API describes: another with the same one is an error, as is the same
 * Operation Object reached again through a Path Item that paths, webhooks or callbacks
 * share (by `$ref` or a YAML alias), which describes another operation.
 */
function addOperation(
	operations: Operations,
	id: string,
	prop: Prop,
	at: string,
): void {
	const known = operations.get(id);
	if (known !== undefined)
		throw new DiagError(
			at,
			`operationId ${JSON.stringify(id)} is also ${known.at}'s; OpenAPI requires it to be unique`,
		);
	operations.set(id, { prop, at });
}

function pathItems(
	cx: Ctx,
	root: JsonObject,
	key: "paths" | "webhooks",
	operations: Operations,
): Prop[] {
	const entries = root.get(key);
	if (entries === undefined) return [];
	if (!(entries instanceof JsonObject))
		throw new DiagError(`#/${key}`, `${key} must be an object`);
	// Paths may have specification extensions; webhooks is a plain map of names.
	return pathItemsIn(
		cx,
		entries.entries.filter(([k]) => key === "webhooks" || !k.startsWith("x-")),
		`#/${key}`,
		key === "webhooks",
		operations,
	);
}

/**
 * Path Items by name (a path, a webhook's name, a callback's expression). Those the API
 * calls (`byApi`: webhooks, callbacks) are the other way round: the API sends the
 * request and reads the response.
 */
function pathItemsIn(
	cx: Ctx,
	entries: [string, Value][],
	at: string,
	byApi: boolean,
	operations: Operations,
): Prop[] {
	const out: Prop[] = [];
	for (const [path, rawItem] of entries) {
		const itemAt = child(at, path);
		const layers = itemLayers(cx, rawItem, itemAt);
		const ops = layers.flatMap((l) =>
			itemOperations(cx, l.item, itemAt).map(
				([m, o, a]) => [m, o, a, l.base] as const,
			),
		);
		ops.sort(([a], [b]) => methodOrder(a) - methodOrder(b));
		const methods: Prop[] = [];
		for (const [method, op, opAt, base] of ops) {
			// A webhook is called by the API: it sends the request and reads the response.
			const sent: View = byApi ? "read" : "write";
			// fetch cannot send a body with GET or HEAD, and OpenAPI 3.0 has consumers
			// ignore one; a request the API sends (a webhook's, a 3.1 or 3.2 callback's)
			// keeps its body there.
			const body =
				(byApi && cx.version.refSiblings) ||
				(method !== "get" && method !== "head");
			const ty = cx.refs.withBase(base, () =>
				operation(cx, operations, {
					layers,
					itemAt,
					op,
					at: opAt,
					sent,
					body,
					...(byApi ? {} : { path }),
				}),
			);
			const opDoc = doc(op);
			const id = op.get("operationId");
			if (id !== undefined && typeof id !== "string")
				throw new DiagError(
					child(opAt, "operationId"),
					"operationId must be a string",
				);
			if (id !== undefined) {
				addOperation(operations, id, documented(id, ty, false, opDoc), opAt);
				methods.push(prop(method, opRef(id)));
			} else {
				methods.push(documented(method, ty, false, opDoc));
			}
		}
		out.push(prop(path, object(methods)));
	}
	return out;
}

/** A Path Item object and the base URI of the document it is in. */
interface Layer {
	item: JsonObject;
	base: string;
}

/** Path Item fields that only describe it; kanagata reads neither. */
const DESCRIPTIVE = new Set(["$ref", "summary", "description"]);

/**
 * A Path Item and the Path Items its `$ref`s refer to, in turn: their fields are read
 * together, each under the base URI of its document. A field in two of them, whose
 * behaviour OpenAPI leaves undefined, is an error (descriptions and extensions aside).
 */
function itemLayers(cx: Ctx, raw: Value, itemAt: string): Layer[] {
	const layers: Layer[] = [];
	const seen = new Set<string>();
	let cur = raw;
	let base = cx.refs.base;
	for (;;) {
		const item = objectAt(cur, itemAt, "a path item");
		for (const [k] of item.entries) {
			if (DESCRIPTIVE.has(k) || k.startsWith("x-")) continue;
			if (seen.has(k))
				throw new DiagError(
					child(itemAt, k),
					`${k} is both next to $ref and in the Path Item it refers to; OpenAPI leaves which one applies undefined`,
				);
			seen.add(k);
		}
		layers.push({ item, base });
		const r = item.str("$ref");
		if (r === undefined) return layers;
		const target = cx.docs.locate(r, base, itemAt);
		cur = target.value;
		base = target.base;
	}
}

/** Fixed methods in OpenAPI's order, then `additionalOperations` as written (a stable sort keeps them). */
function methodOrder(method: string): number {
	const i = (METHODS as readonly string[]).indexOf(method);
	return i < 0 ? METHODS.length : i;
}

/**
 * A Path Item's operations, keyed by method: its fixed fields in OpenAPI's order, then its
 * `additionalOperations`, whose keys are methods as they are sent (`COPY`). `query` and
 * `additionalOperations` are OpenAPI 3.2 fields.
 */
function itemOperations(
	cx: Ctx,
	item: JsonObject,
	itemAt: string,
): [method: string, op: JsonObject, at: string][] {
	const out: [string, JsonObject, string][] = [];
	for (const method of METHODS) {
		if (method === "query" && !cx.version.v32) continue;
		const op = item.get(method);
		const at = child(itemAt, method);
		if (op !== undefined)
			out.push([method, objectAt(op, at, "an operation"), at]);
	}
	const more = cx.version.v32 ? item.get("additionalOperations") : undefined;
	const moreAt = child(itemAt, "additionalOperations");
	if (more !== undefined && !(more instanceof JsonObject))
		throw new DiagError(moreAt, "additionalOperations must be an object");
	for (const [method, op] of more?.entries ?? []) {
		const at = child(moreAt, method);
		// OpenAPI forbids the method a fixed field sends (`POST` for `post`); the field's own
		// name would be that field in the declarations. Methods are case-sensitive, so
		// `Patch` is another method.
		const field = METHODS.find(
			(m) => method === m || method === m.toUpperCase(),
		);
		if (field !== undefined)
			throw new DiagError(
				at,
				`${method} is the Path Item's ${field} field, so additionalOperations must not have it`,
			);
		out.push([method, objectAt(op, at, "an operation"), at]);
	}
	return out;
}

/** A parameter, where it is, the base URI of the document it is in, and its JSDoc. */
type Param = [p: JsonObject, at: string, base: string, doc: string | undefined];

/**
 * The `description` next to a `$ref` to a parameter, request body or header, which
 * replaces the referenced one's in 3.1 and 3.2; 3.0 ignores a Reference Object's other fields.
 */
function refDescription(cx: Ctx, raw: Value): string | undefined {
	if (!cx.version.refSiblings || !(raw instanceof JsonObject)) return undefined;
	return raw.get("$ref") === undefined ? undefined : raw.str("description");
}

interface OperationAt {
	/** The Path Item, with those its `$ref`s refer to. */
	layers: Layer[];
	itemAt: string;
	op: JsonObject;
	at: string;
	/** The view of what the caller sends; the response is the other one. */
	sent: View;
	/** Whether the request can have a body, so `requestBody` is read. */
	body: boolean;
	/** The path template, for a path's operation (not a webhook's name or a callback's expression). */
	path?: string;
}

function operation(
	cx: Ctx,
	operations: Operations,
	{ layers, itemAt, op: o, at, sent, body: hasBody, path }: OperationAt,
): Ty {
	const fields: Prop[] = [];
	const received: View = sent === "write" ? "read" : "write";

	// The servers that serve this operation, in place of the document's: its own, or its
	// path item's (at most one layer has them). A webhook's request is sent by the API,
	// so it has none to choose.
	const servers =
		sent === "write"
			? (serverUrls(o, at) ??
				layers
					.map((l) => serverUrls(l.item, itemAt))
					.find((s) => s !== undefined))
			: undefined;
	if (servers !== undefined) fields.push(prop("servers", tuple(servers)));

	// Path-level parameters first; an operation parameter with the same in + name replaces it.
	const params: Param[] = [];
	for (const l of layers)
		cx.refs.withBase(l.base, () => collectParams(cx, params, l.item, itemAt));
	collectParams(cx, params, o, at);
	// Each template expression names a path parameter (OpenAPI requires it), which the call fills in.
	for (const [, name] of (path ?? "").matchAll(/\{([^}]*)\}/g))
		if (!params.some(([p]) => p.str("in") === "path" && p.str("name") === name))
			throw new DiagError(
				at,
				`the path has {${name}}, which no path parameter declares; OpenAPI requires one for each`,
			);
	const groups: Prop[] = [];
	// The styles the client needs from the call: a path's operation is called.
	const styles: Prop[] = [];
	for (const loc of LOCATIONS) {
		// `in: querystring` is OpenAPI 3.2.
		if (loc === "querystring" && !cx.version.v32) continue;
		const props: Prop[] = [];
		const fields: StyledField[] = [];
		for (const [p, pAt, base, pDoc] of params) {
			if (p.str("in") !== loc) continue;
			if (path !== undefined && loc !== "querystring")
				fields.push(
					cx.refs.withBase(base, () => ({
						name: p.str("name") as string,
						...paramStyle(cx, loc, p, pAt),
					})),
				);
			// OpenAPI requires a path parameter's required to be true: the path needs it.
			const required = booleanAt(p, pAt, "required");
			const optional = loc !== "path" && !required;
			const whole = loc === "querystring";
			const ty = cx.inMode(sent, () =>
				cx.refs.withBase(base, () => paramType(cx, p, pAt, "parameter")),
			);
			// The whole query string (3.2) is one value; its name is not sent.
			if (whole) groups.push(documented(loc, ty, optional, pDoc));
			else props.push(documented(p.str("name") as string, ty, optional, pDoc));
		}
		const style = styleGroup(fields, loc === "query");
		if (style !== undefined) styles.push(prop(loc, style));
		if (props.length === 0) continue;
		groups.push({
			key: loc,
			ty: object(props),
			optional: props.every((p) => p.optional),
		});
	}
	if (groups.length > 0) fields.push(prop("parameters", object(groups)));
	if (styles.length > 0) fields.push(prop("style", object(styles)));

	const rawBody = o.get("requestBody");
	if (rawBody !== undefined && hasBody) {
		const bodyAt = child(at, "requestBody");
		const described = refDescription(cx, rawBody);
		cx.refs.derefIn(rawBody, bodyAt, (value) => {
			const body = objectAt(value, bodyAt, "a request body");
			if (body.get("content") === undefined)
				throw new DiagError(bodyAt, "a request body must have content");
			// An empty content describes no representation: no body can be passed.
			const c = cx.inMode(sent, () => content(cx, body, bodyAt, false));
			const style = path === undefined ? [] : bodyStyles(cx, body, bodyAt);
			fields.push(
				documented(
					"requestBody",
					object([
						prop("content", c.content ?? object([])),
						...(c.items === undefined ? [] : [prop("itemContent", c.items)]),
						...(style.length === 0 ? [] : [prop("style", object(style))]),
					]),
					!booleanAt(body, bodyAt, "required"),
					// A Request Body Object has no `deprecated`.
					docText(described ?? body.str("description")),
				),
			);
		});
	} else if (rawBody !== undefined && path !== undefined) {
		// fetch sends no body with GET or HEAD, so the call cannot be the request a
		// required body asks for. A 3.0 callback's is ignored, as OpenAPI 3.0 says.
		const r = str(rawBody, "$ref");
		const body =
			r === undefined ? rawBody : cx.docs.tryLocate(r, cx.refs.base)?.value;
		if (get(body, "required") === true)
			cx.diags.warn(
				child(at, "requestBody"),
				"a required request body on GET or HEAD is left out: fetch cannot send one",
			);
	}

	const responses: Prop[] = [];
	const rs = o.get("responses");
	// OpenAPI 3.0 requires responses; 3.1 and 3.2 do not. Without them, none is typed.
	if (rs === undefined && !cx.version.refSiblings)
		cx.diags.warn(at, "OpenAPI 3.0 requires responses; none is typed");
	const base = child(at, "responses");
	const statuses =
		rs === undefined ? [] : objectAt(rs, base, "responses").entries;
	// A Responses Object must have a response (OpenAPI 3.0 to 3.2); an extension is none.
	if (rs !== undefined && statuses.every(([status]) => status.startsWith("x-")))
		cx.diags.warn(
			base,
			"OpenAPI requires at least one response code in responses; none is typed",
		);
	for (const [status, raw] of statuses) {
		if (status.startsWith("x-")) continue; // a specification extension, not a status
		const rAt = child(base, status);
		const parts = cx.refs.derefIn(raw, rAt, (value) => {
			const r = objectAt(value, rAt, "a response");
			const parts: Prop[] = [];
			const h = cx.inMode(received, () => headers(cx, r, rAt));
			if (h !== undefined) parts.push(prop("headers", h));
			// The client reads a path's responses; a webhook's are the receiver's.
			const c = cx.inMode(received, () =>
				content(cx, r, rAt, received === "read"),
			);
			if (c.content !== undefined) parts.push(prop("content", c.content));
			if (c.items !== undefined) parts.push(prop("itemContent", c.items));
			return parts;
		});
		responses.push(prop(status, object(parts)));
	}
	fields.push(prop("responses", object(responses)));

	// Callbacks: requests the API sends to an expression's URL, typed as webhooks are.
	const callbacks = o.get("callbacks");
	if (callbacks !== undefined) {
		const cbAt = child(at, "callbacks");
		const named: Prop[] = [];
		for (const [name, raw] of objectAt(callbacks, cbAt, "callbacks").entries) {
			const nameAt = child(cbAt, name);
			const items = cx.refs.derefIn(raw, nameAt, (value) =>
				pathItemsIn(
					cx,
					// A Callback Object may have specification extensions.
					objectAt(value, nameAt, "a callback").entries.filter(
						([k]) => !k.startsWith("x-"),
					),
					nameAt,
					true,
					operations,
				),
			);
			named.push(prop(name, object(items)));
		}
		fields.push(prop("callbacks", object(named)));
	}

	return object(fields);
}

/**
 * The URLs of a non-empty `servers`: a literal, or a template where a variable is the
 * values its `enum` lists (any string without one). A relative URL resolves against
 * where the document is served, which the types do not know: it is any URL that ends
 * the way it does (`/v2` is `` `${string}/v2` ``).
 */
function serverUrls(owner: JsonObject, ownerAt: string): Ty[] | undefined {
	const at = child(ownerAt, "servers");
	const servers = arrayAt(owner.get("servers"), at, "servers");
	if (servers.length === 0) return undefined;
	return servers.map((s, i) => {
		const url = s instanceof JsonObject ? s.str("url") : undefined;
		if (url === undefined)
			throw new DiagError(child(at, String(i)), "a server must have a url");
		return serverUrl(url, get(s, "variables"));
	});
}

function serverUrl(url: string, variables: Value | undefined): Ty {
	// A URL with a scheme is absolute, a variable's or not (`{scheme}://`): a relative
	// reference has no colon before its first slash (RFC 3986, 4.2). Otherwise what is
	// left past ./ and ../ ends it.
	const absolute = /^[^/?#]*:/.test(url);
	const end = absolute
		? url
		: url.replace(/^(\.{1,2}\/)+/, "").replace(/^\//, "");
	if (!absolute && end === "") return STRING;
	// The text, and each variable's values or any text; a relative URL starts with
	// whatever leads to where it ends.
	return render([
		...(absolute ? [] : [{ any: true as const }, { set: ["/"] }]),
		...end.split(/\{([^}]*)\}/).flatMap((p, j): Segment[] => {
			if (j % 2 === 0) return p === "" ? [] : [{ set: [p] }];
			const vs = stringsIn(get(get(variables, p), "enum"));
			return [vs.length === 0 ? { any: true } : { set: vs }];
		}),
	]);
}

function collectParams(
	cx: Ctx,
	out: Param[],
	owner: JsonObject,
	ownerAt: string,
): void {
	const base = child(ownerAt, "parameters");
	arrayAt(owner.get("parameters"), base, "parameters").forEach((raw, i) => {
		const pAt = child(base, String(i));
		const described = refDescription(cx, raw);
		cx.refs.derefIn(raw, pAt, (p) => collectParam(cx, out, p, pAt, described));
	});
}

/** Adds one parameter; header parameters OpenAPI reserves are left out, as it requires. */
function collectParam(
	cx: Ctx,
	out: Param[],
	value: Value,
	pAt: string,
	described: string | undefined,
): void {
	const p = objectAt(value, pAt, "a parameter");
	const name = p.str("name");
	const loc = p.str("in");
	if (name === undefined || loc === undefined)
		throw new DiagError(pAt, "a parameter must have name and in");
	if (loc === "header" && RESERVED_HEADERS.includes(asciiLower(name))) return;
	// Header names are case-insensitive, so `X-Id` replaces `x-id`; an operation has one
	// querystring, whose name is not sent.
	const same = (n: string) =>
		loc === "querystring" ||
		(loc === "header" ? asciiLower(n) === asciiLower(name) : n === name);
	// Collected parameters all have a name.
	const slot = out.findIndex(
		([q]) => q.str("in") === loc && same(q.str("name") as string),
	);
	// Its schema is converted later, against the document the parameter is in.
	const param: Param = [p, pAt, cx.refs.base, doc(p, described)];
	if (slot >= 0) out[slot] = param;
	else out.push(param);
}

/**
 * A parameter or form field and the style it is serialized in, where that differs from
 * its default; `scalar` when its schema admits no object or array.
 */
interface StyledField {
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
function paramStyle(
	cx: Ctx,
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
function bodyStyles(cx: Ctx, body: JsonObject, at: string): Prop[] {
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
	cx: Ctx,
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
	cx: Ctx,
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
	cx: Ctx,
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
	cx: Ctx,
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
	cx: Ctx,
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
function styleGroup(fields: StyledField[], shorthand: boolean): Ty | undefined {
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
function scalarOnly(cx: Ctx, s: Value | undefined, seen: Set<Value>): boolean {
	return onlyKind(cx, s, false, seen);
}

/** Whether a schema admits only objects and arrays (and null), as `scalarOnly` reads it. */
function jsonOnly(cx: Ctx, s: Value | undefined, seen: Set<Value>): boolean {
	return onlyKind(cx, s, true, seen);
}

/** Whether a schema admits only objects and arrays (`json`), or only scalars. */
function onlyKind(
	cx: Ctx,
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
	cx: Ctx,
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

/** Lower-cases ASCII letters only, so non-ASCII names never match a reserved header. */
function asciiLower(s: string): string {
	return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * The type of a parameter or header (`kind`): its `schema`, or the schema of its one
 * `content` media type; OpenAPI requires one of the two. A parameter's `content` is that
 * schema for application/x-www-form-urlencoded, which the client encodes as it does any
 * parameter; for any other media type it is the serialized text, a string, since the
 * client has no document to serialize the value by. A response header is read, not sent,
 * so it keeps the schema.
 */
function paramType(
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
function essence(mt: string): string {
	return (mt.split(";")[0] as string).trim().toLowerCase();
}

/**
 * Runs `f` on a Media Type Object, which may be a `$ref` in OpenAPI 3.2
 * (`components.mediaTypes`); before 3.2, `$ref` is no field of it.
 */
function mediaType<T>(
	cx: Ctx,
	raw: Value,
	at: string,
	f: (m: JsonObject) => T,
): T {
	const media = (m: Value) => f(objectAt(m, at, "a media type"));
	if (!cx.version.v32) return media(raw);
	return cx.refs.derefIn(raw, at, media);
}

/** `v` as an object, or an error: `what` (`a response`) must be one. */
function objectAt(v: Value, at: string, what: string): JsonObject {
	if (v instanceof JsonObject) return v;
	throw new DiagError(at, `${what} must be an object`);
}

/** An array field (`servers`, `parameters`): its items, none when absent, or an error. */
function arrayAt(v: Value | undefined, at: string, key: string): Value[] {
	if (v === undefined) return [];
	if (Array.isArray(v)) return v;
	throw new DiagError(at, `${key} must be an array`);
}

/** A boolean field (`required`): false when absent, or an error. */
function booleanAt(owner: JsonObject, at: string, key: string): boolean {
	const v = owner.get(key);
	if (v === undefined || typeof v === "boolean") return v === true;
	throw new DiagError(child(at, key), `${key} must be a boolean`);
}

/** `{ Name: T }` for a response's `headers`; Content-Type is ignored, as OpenAPI requires. */
function headers(cx: Ctx, response: JsonObject, at: string): Ty | undefined {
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
function content(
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
