// `$ref` and `$dynamicRef` → `Ty`: a named type where the target has a key, the target
// written out where it does not.

import { SCHEMA_PREFIX } from "../input/components.ts";
import { DiagError } from "../input/diag.ts";
import type { Located } from "../input/documents.ts";
import { child, JsonObject, unescapeToken, type Value } from "../input/json.ts";
import { DATA, NAME_MAPS, REFS } from "../input/vocab.ts";
import { ref, type Ty } from "../ty/ty.ts";
import { binaryAt } from "./binary.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { leftOutGroup, leftOutKeys, namedKeys } from "./keys.ts";

/**
 * What a `$ref` or `$dynamicRef` of `v` refers to: the same value, the keywords of `v`
 * around it, but in 3.0, which ignores them next to `$ref`.
 */
export function referenced(
	cx: Ctx,
	v: JsonObject,
	ref: string | Located,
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
 * view would have it. In the position the reference is in, as the target is the same value.
 * Undefined where the reference stays.
 */
function leftOutTarget(
	cx: Ctx,
	r: string | Located,
	at: string,
	group: ReadonlySet<string>,
): Ty | undefined {
	if (group.size === 0) return undefined;
	const target = cx.refs.locate(r, at);
	const { value, uri, where } = target;
	const named = cx.refs.inTarget(target, () => namedKeys(cx, value));
	const own = cx.refs.inTarget(target, () => leftOutKeys(cx, value));
	if (!named.some((k) => group.has(k) && !own.has(k)) || !cx.enter(uri))
		return undefined;
	try {
		return cx.refs.inTarget(target, () =>
			cx.withLeftOut([value], group, () =>
				cx.withRaw(cx.here, () => cx.schema(value, where)),
			),
		);
	} finally {
		cx.leave();
	}
}

/**
 * A component schema becomes a reference (named when emitted), and so does a schema
 * in another file, under a key of its own; any other target is expanded inline.
 */
function reference(cx: Ctx, r: string | Located, at: string): Ty {
	const locate = () => cx.refs.locate(r, at);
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
		const { value } = located;
		if (cx.refs.inTarget(located, () => binaryAt(cx, value, here, cx.encoded)))
			return expand(cx, located, cx.components.key(value), true);
	}
	if (
		typeof r === "string" &&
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
	const walk = (x: Value, base: string, names: boolean): void => {
		if (Array.isArray(x)) {
			for (const y of x) walk(y, base, false);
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
				walk(target.value, target.base, false);
			}
		}
		// A key that is a name (in `properties`, `$defs`, …) is not a keyword.
		for (const [k, y] of x.entries)
			if (names || !DATA.has(k)) walk(y, here, !names && NAME_MAPS.includes(k));
	};
	walk(v, base, false);
	return out;
}

/**
 * A `$ref`'s target written out where it is used, in the position the `$ref` is in;
 * `bytes` where it has some there, which its name does not say.
 */
function expand(
	cx: Ctx,
	located: Located,
	key: string | undefined,
	bytes = false,
): Ty {
	const { value: target, base, uri, where } = located;
	const { components } = cx;
	// A schema reached again while it is expanded inline is a cycle: a component is
	// its name, another schema gets one, as a schema in another file does.
	if (!cx.enter(uri))
		return ref(key ?? components.hoist(target, located), cx.mode);
	try {
		const t = cx.refs.inResource(base, () =>
			cx.withRaw(cx.here, () => cx.schema(target, where)),
		);
		// It reached itself, so it has a name now: every view refers to it by that.
		return !bytes && components.isHoisted(located)
			? ref(components.hoist(target, located), cx.mode)
			: t;
	} finally {
		cx.leave();
	}
}
