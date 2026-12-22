// Paths, webhooks and operations → `Ty`; what a request and its responses carry is beside
// it: media.ts (content, parameter and header types), style.ts (serialization styles).

import { METHODS } from "../client.ts";
import { DiagError } from "../input/diag.ts";
import {
	child,
	get,
	JsonObject,
	str,
	stringsIn,
	type Value,
} from "../input/json.ts";
import { render } from "../pattern/template.ts";
import type { Ctx, Reader } from "../schema/ctx.ts";
import { doc, docText, documented, refDescription } from "../schema/jsdoc.ts";
import type { Settled } from "../ty/converted.ts";
import {
	ANY,
	object,
	opRef,
	type Prop,
	prop,
	type Segment,
	STRING,
	type Ty,
	tuple,
	type View,
} from "../ty/ty.ts";
import { arrayAt, booleanAt, objectAt } from "./fields.ts";
import { content, headers, paramType } from "./media.ts";
import {
	bodyStyles,
	paramStyle,
	querystringStyle,
	type StyledField,
	styleGroup,
} from "./style.ts";

const LOCATIONS = ["path", "query", "querystring", "header", "cookie"];

/** Header parameters OpenAPI says to ignore, in lower case. */
const RESERVED_HEADERS = ["accept", "content-type", "authorization"];

/** What is built once the components are converted: the styles of a form are as its type says. */
type Late<T> = (settled: Settled) => T;

/** `f`, reading references where they are read now. */
function late<T>(cx: Reader, f: Late<T>): Late<T> {
	const { place } = cx.refs;
	return (settled) => cx.refs.inPlace(place, () => f(settled));
}

interface Paths {
	paths: Prop[];
	/** Present only when the document has `webhooks` and is 3.1 or later. */
	webhooks?: Prop[];
	operations: Prop[];
	/** Where each of `operations` is. */
	operationsAt: string[];
}

/** `operations` by operationId: its declaration and where it is. */
type Operations = Map<string, { prop: Late<Prop>; at: string }>;

/** `paths` and `webhooks`: both map names to Path Items, and share `operations`. */
export function paths(cx: Ctx, root: JsonObject): Late<Paths> {
	const operations: Operations = new Map();
	const paths = pathItems(cx, root, "paths", operations);
	// `webhooks` is an OpenAPI 3.1 field, no field of a 3.0 document (whose schemas ignore
	// the keywords next to `$ref`).
	const webhooks =
		cx.version.refSiblings && root.get("webhooks") !== undefined
			? pathItems(cx, root, "webhooks", operations)
			: undefined;
	return (settled) => ({
		paths: paths(settled),
		...(webhooks === undefined ? {} : { webhooks: webhooks(settled) }),
		operations: [...operations.values()].map((o) => o.prop(settled)),
		operationsAt: [...operations.values()].map((o) => o.at),
	});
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
	prop: Late<Prop>,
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
): Late<Prop[]> {
	const entries = root.get(key);
	if (entries === undefined) return () => [];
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
): Late<Prop[]> {
	const out: Late<Prop>[] = [];
	for (const [path, rawItem] of entries) {
		const itemAt = child(at, path);
		const layers = itemLayers(cx, rawItem, itemAt);
		const ops = layers.flatMap((l) =>
			itemOperations(cx, l.item, itemAt).map(
				([m, o, a]) => [m, o, a, l.base] as const,
			),
		);
		ops.sort(([a], [b]) => methodOrder(a) - methodOrder(b));
		const methods: Late<Prop>[] = [];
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
			const declared =
				(name: string): Late<Prop> =>
				(settled) =>
					documented(name, ty(settled), false, opDoc);
			if (id !== undefined) {
				addOperation(operations, id, declared(id), opAt);
				methods.push(() => prop(method, opRef(id)));
			} else {
				methods.push(declared(method));
			}
		}
		out.push((settled) => prop(path, object(methods.map((m) => m(settled)))));
	}
	return (settled) => out.map((item) => item(settled));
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
function itemLayers(cx: Reader, raw: Value, itemAt: string): Layer[] {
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
	cx: Reader,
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

/** A `style` of these, where there are any. */
const styleProp = (styles: Prop[]): Prop[] =>
	styles.length === 0 ? [] : [prop("style", object(styles))];

function operation(
	cx: Ctx,
	operations: Operations,
	{ layers, itemAt, op: o, at, sent, body: hasBody, path }: OperationAt,
): Late<Ty> {
	const fields: Late<Prop[]>[] = [];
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
	if (servers !== undefined)
		fields.push(() => [prop("servers", tuple(servers))]);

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
	const styles: Late<Prop[]>[] = [];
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
			if (!whole) {
				props.push(documented(p.str("name") as string, ty, optional, pDoc));
				continue;
			}
			// The whole query string (3.2) is one value; its name is not sent.
			groups.push(documented(loc, ty, optional, pDoc));
			if (path !== undefined)
				styles.push(
					cx.refs.withBase(base, () =>
						late(cx, (settled) => {
							const style = querystringStyle(cx, p, pAt, ty, settled);
							return style === undefined ? [] : [prop(loc, style)];
						}),
					),
				);
		}
		const style = styleGroup(fields, loc === "query");
		if (style !== undefined) styles.push(() => [prop(loc, style)]);
		if (props.length === 0) continue;
		groups.push({
			key: loc,
			ty: object(props),
			optional: props.every((p) => p.optional),
		});
	}
	if (groups.length > 0)
		fields.push(() => [prop("parameters", object(groups))]);
	fields.push((settled) => styleProp(styles.flatMap((s) => s(settled))));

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
			const styles: Late<Prop[]> =
				path === undefined
					? () => []
					: late(cx, (settled) => bodyStyles(cx, body, bodyAt, c, settled));
			const optional = !booleanAt(body, bodyAt, "required");
			// A Request Body Object has no `deprecated`.
			const bodyDoc = docText(described ?? body.str("description"));
			fields.push((settled) => {
				const ty = object([
					prop("content", c.content ?? object([])),
					...(c.items === undefined ? [] : [prop("itemContent", c.items)]),
					...styleProp(styles(settled)),
				]);
				return [documented("requestBody", ty, optional, bodyDoc)];
			});
		});
	} else if (rawBody !== undefined && path !== undefined) {
		// fetch sends no body with GET or HEAD, so the call cannot be the request a
		// required body asks for. A 3.0 callback's is ignored, as OpenAPI 3.0 says.
		const r = str(rawBody, "$ref");
		const body = r === undefined ? rawBody : cx.refs.tryLocate(r)?.value;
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
	fields.push(() => [prop("responses", object(responses))]);

	// Callbacks: requests the API sends to an expression's URL, typed as webhooks are.
	const callbacks = o.get("callbacks");
	if (callbacks !== undefined) {
		const cbAt = child(at, "callbacks");
		const named: Late<Prop>[] = [];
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
			named.push((settled) => prop(name, object(items(settled))));
		}
		fields.push((settled) => [
			prop("callbacks", object(named.map((c) => c(settled)))),
		]);
	}

	return (settled) => object(fields.flatMap((f) => f(settled)));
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
		...(absolute ? [] : [ANY, { set: ["/"] }]),
		...end.split(/\{([^}]*)\}/).flatMap((p, j): Segment[] => {
			if (j % 2 === 0) return p === "" ? [] : [{ set: [p] }];
			const vs = stringsIn(get(get(variables, p), "enum"));
			return [vs.length === 0 ? ANY : { set: vs }];
		}),
	]);
}

function collectParams(
	cx: Reader,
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
	cx: Reader,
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

/** Lower-cases ASCII letters only, so non-ASCII names never match a reserved header. */
function asciiLower(s: string): string {
	return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}
