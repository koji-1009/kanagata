// `$ref` and `$dynamicRef` → `Ty`: a named type where the target has a key, the target
// written out where it does not; the `$ref`s of schemas read but not converted.

import { binaryAt } from "./binary.ts";
import type { Hoisted } from "./components.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { DiagError } from "./diag.ts";
import type { Located } from "./documents.ts";
import { child, get, JsonObject, unescapeToken, type Value } from "./json.ts";
import { leftOutGroup, leftOutKeys, namedKeys } from "./keys.ts";
import { schema } from "./schema.ts";
import { ref, type Ty } from "./ty.ts";
import { CONDITIONAL, DATA, REFS, SUBSCHEMAS } from "./vocab.ts";

export const SCHEMA_PREFIX = "#/components/schemas/";

/**
 * What a `$ref` or `$dynamicRef` of `v` refers to: the same value, the keywords of `v`
 * around it, but in 3.0, which ignores them next to `$ref`.
 */
export function referenced(
	cx: Ctx,
	v: JsonObject,
	ref: string,
	at: string,
): Ty {
	// The keys left out beside the target, and those it leaves out itself, which it is
	// written without anyway (`leftOutTarget` leaves them aside).
	const beside = leftOutGroup(cx, v);
	return cx.withAround(
		cx.version.readsSiblings(v) ? v : undefined,
		() => leftOutTarget(cx, ref, at, beside) ?? reference(cx, ref, at),
	);
}

/**
 * A `$ref`'s or `$dynamicRef`'s target written out without the keys the group leaves out
 * of this view, where it names one that it does not leave out itself: the reference's own
 * view would have it. Undefined where the reference stays.
 */
function leftOutTarget(
	cx: Ctx,
	r: string,
	at: string,
	group: ReadonlySet<string>,
): Ty | undefined {
	if (group.size === 0) return undefined;
	const target = cx.docs.locate(r, cx.refs.base, at);
	const { value, uri, where } = target;
	const named = cx.refs.inTarget(target, () => namedKeys(cx, value));
	const own = cx.refs.inTarget(target, () => leftOutKeys(cx, value));
	if (!named.some((k) => group.has(k) && !own.has(k)) || !cx.enter(uri))
		return undefined;
	try {
		return cx.refs.inTarget(target, () =>
			cx.withLeftOut([value], group, () => schema(cx, value, where)),
		);
	} finally {
		cx.leave();
	}
}

/**
 * A component schema becomes a reference (named when emitted), and so does a schema
 * in another file, under a key of its own; any other target is expanded inline.
 */
function reference(cx: Ctx, r: string, at: string): Ty {
	const locate = () => cx.docs.locate(r, cx.refs.base, at);
	// Strings read for keys are what the target admits, not a named type (see `propertyKeys`).
	if (cx.readingKeys) {
		const located = locate();
		return expand(cx, located, cx.components.key(located.value));
	}
	// Where bytes are bytes, a schema with them is written out here: its named type,
	// which is the same wherever it is used, has text.
	const here = cx.here;
	if (here !== undefined) {
		const located = locate();
		if (cx.refs.inTarget(located, () => binaryAt(cx, located.value, here)))
			return expand(cx, located, cx.components.key(located.value));
	}
	if (
		r.startsWith(SCHEMA_PREFIX) &&
		cx.refs.inDocument &&
		!cx.refs.dynamicScope
	) {
		const name = componentName(r.slice(SCHEMA_PREFIX.length));
		if (name !== undefined) {
			if (!cx.components.keys.has(name))
				throw new DiagError(at, `$ref target not found: ${r}`);
			return ref(name, cx.mode);
		}
	}
	const located = locate();
	const { value: target, base } = located;
	// A named type is the target as reached from the document. Where a $dynamicRef in it
	// reaches another $dynamicAnchor from here, it is written out here.
	if (cx.refs.dynamicScope && rescoped(cx, target, base))
		return expand(cx, located, cx.components.key(target));
	// An $anchor, $id or file naming a component schema refers to that type (except
	// in the component's own definition, which is what defines it).
	const key = cx.components.key(target);
	if (key !== undefined) {
		if (at !== child("#/components/schemas", key)) return ref(key, cx.mode);
	} else if (cx.docs.isFile(base) || cx.components.isHoisted(located)) {
		return ref(cx.components.hoist(target, located), cx.mode);
	}
	return expand(cx, located, key);
}

/**
 * The component the rest of a `#/components/schemas/…` `$ref` names: undefined where it
 * goes on into the component, or where its percent-encoding is malformed (`locate` says so).
 */
function componentName(rest: string): string | undefined {
	if (rest.includes("/")) return undefined;
	try {
		return unescapeToken(rest);
	} catch {
		return undefined;
	}
}

/**
 * Whether a `$dynamicRef` in a schema (through its `$ref`s) reaches another
 * `$dynamicAnchor` from where it is now than from the document, through its own resource.
 */
function rescoped(cx: Reader, target: Value, base: string): boolean {
	for (const name of dynamicNames(cx, target, base, new Set()))
		if (
			cx.docs.dynamicTarget(name, [...cx.refs.scope, base]) !==
			cx.docs.dynamicTarget(name, [base])
		)
			return true;
	return false;
}

/** The names of the `$dynamicAnchor`s the `$dynamicRef`s in a schema reach, through its `$ref`s. */
function dynamicNames(
	cx: Reader,
	v: Value,
	base: string,
	seen: Set<string>,
): Set<string> {
	const out = new Set<string>();
	const walk = (x: Value, base: string): void => {
		if (Array.isArray(x)) {
			for (const y of x) walk(y, base);
			return;
		}
		if (!(x instanceof JsonObject)) return;
		const here = cx.docs.ownResource(x) ?? base;
		for (const key of REFS) {
			const r = x.str(key);
			const target = r === undefined ? undefined : cx.docs.tryLocate(r, here);
			if (target === undefined) continue;
			if (key === "$dynamicRef" && cx.docs.isDynamicAnchor(target.uri))
				out.add(new URL(target.uri).hash.slice(1));
			if (!seen.has(target.uri)) {
				seen.add(target.uri);
				walk(target.value, target.base);
			}
		}
		for (const [k, y] of x.entries) if (!DATA.has(k)) walk(y, here);
	};
	walk(v, base);
	return out;
}

/** A `$ref`'s target written out where it is used, in the position the `$ref` is in. */
function expand(cx: Ctx, located: Located, key: string | undefined): Ty {
	const { value: target, base, uri, where } = located;
	const { components } = cx;
	// A schema reached again while it is expanded inline is a cycle: a component is
	// its name, another schema gets one, as a schema in another file does.
	if (!cx.enter(uri))
		return ref(key ?? components.hoist(target, located), cx.mode);
	try {
		const t = cx.refs.inResource(base, () =>
			cx.withRaw(cx.here, () => schema(cx, target, where)),
		);
		// It reached itself, so it has a name now: every view refers to it by that.
		return components.isHoisted(located)
			? ref(components.hoist(target, located), cx.mode)
			: t;
	} finally {
		cx.leave();
	}
}

/** The schema a reference's key names: a component, or one hoisted from another file. */
export function componentSchema(cx: Reader, key: string): Value | undefined {
	if (!cx.components.keys.has(key))
		return (cx.components.hoisted.find((h) => h.key === key) as Hoisted).value;
	const raw = get(
		get(get(cx.docs.root, "components"), "schemas"),
		key,
	) as Value;
	return cx.schemaObjects.read(raw, child(SCHEMA_PREFIX.slice(0, -1), key));
}

/**
 * Resolves the `$ref`s and `$dynamicRef`s of a schema kanagata reads but does not convert
 * (a `not` or an `if` / `then` / `else` it ignores, `contains`), in it and in the schemas
 * they reach but components (which are converted), so that one that does not resolve is
 * an error where it is, as in a schema converted.
 */
export function resolveRefs(
	cx: Reader,
	v: Value | undefined,
	at: string,
	seen = new Set<string>(),
): void {
	if (!(v instanceof JsonObject)) return;
	const follow = (r: string): void => {
		const target = cx.docs.locate(r, cx.refs.base, at);
		if (seen.has(target.uri) || cx.components.key(target.value) !== undefined)
			return;
		seen.add(target.uri);
		cx.refs.inTarget(target, () =>
			resolveRefs(cx, target.value, target.where, seen),
		);
	};
	cx.refs.inOwnResource(v, () => {
		const r = v.str("$ref");
		if (r !== undefined) follow(r);
		// In 3.0 the keywords next to $ref are ignored.
		if (!cx.version.readsSiblings(v)) return;
		const dr = v.str("$dynamicRef");
		if (dr !== undefined) follow(dr);
		for (const [k, x] of v.entries) {
			const here = child(at, k);
			const holds = SUBSCHEMAS.get(k);
			if (holds === "schema") resolveRefs(cx, x, here, seen);
			else if (holds === "list" && Array.isArray(x))
				x.forEach((s, i) => {
					resolveRefs(cx, s, child(here, String(i)), seen);
				});
			else if (holds === "map" && x instanceof JsonObject)
				for (const [name, s] of x.entries)
					resolveRefs(cx, s, child(here, name), seen);
		}
		// if / then / else, which ask something together alone (see `conditional`), resolve
		// all the same.
		for (const key of CONDITIONAL)
			resolveRefs(cx, v.get(key), child(at, key), seen);
	});
}
