// The `$ref`s of schemas kanagata reads but does not convert, resolved: one that does not
// resolve is an error where it is, as in a schema converted.

import { child, JsonObject, type Value } from "../input/json.ts";
import { CONDITIONAL, SUBSCHEMAS } from "../input/vocab.ts";
import type { Reader } from "./ctx.ts";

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
		const target = cx.refs.locate(r, at);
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
