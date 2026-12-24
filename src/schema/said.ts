// What a schema says of each value it admits, by its own keywords or by those of the schemas
// that apply with it.

import type { Located } from "../input/documents.ts";
import { JsonObject, type Value } from "../input/json.ts";
import { members } from "../input/vocab.ts";
import type { Reader } from "./ctx.ts";
import { typeKinds, valueKinds } from "./kinds.ts";

/** Whether something is said of each value a schema admits (see `saidOfEach`). */
type SaidOf = (s: Value | undefined) => boolean;

/** What `saidOfEach` found of the schemas references reach, for who asks the same again. */
export type Answers = Map<string, boolean>;

/**
 * Whether a schema says something of each value it admits, as `own` tells of its keywords,
 * given what tells of the schemas they hold: its own do, those of a schema a reference
 * reaches or of an `allOf` member, or those of every member of an `anyOf` or `oneOf`.
 * `instead` gives the answer for a schema with all that applies with it, where it has one.
 */
export function saidOfEach(
	cx: Reader,
	s: Value | undefined,
	own: (s: JsonObject, said: SaidOf) => boolean,
	known: Answers = new Map(),
	instead: (s: JsonObject) => boolean | undefined = () => undefined,
): boolean {
	// The references followed now, so that a cycle is not followed again. Once one was cut, a
	// no may be for that alone, and is kept only until the next yes.
	const within = new Set<string>();
	let cut = false;
	const target = (t: Located): boolean =>
		cx.refs.inTarget(t, () => {
			const reading = cx.refs.readingOf(t);
			const before = known.get(reading);
			if (before !== undefined) return before;
			if (within.has(reading)) {
				cut = true;
				return false;
			}
			within.add(reading);
			const is = said(t.value);
			within.delete(reading);
			known.set(reading, is);
			if (is && cut)
				for (const [other, told] of known) if (!told) known.delete(other);
			return is;
		});
	const said: SaidOf = (m) => {
		// `false` admits no value (`items: false` past a tuple's own).
		if (!(m instanceof JsonObject)) return m === false;
		return cx.refs.inOwnResource(
			m,
			() =>
				instead(m) ??
				(cx.refs.reached(m).some(target) ||
					(cx.version.readsSiblings(m) &&
						(own(m, said) ||
							members(m, ["allOf"]).some(said) ||
							["anyOf", "oneOf"].some((k) => {
								const each = members(m, [k]);
								return each.length > 0 && each.every(said);
							})))),
		);
	};
	return said(s);
}

/**
 * Whether the condition of a schema says something of each value: one its `if` admits is as
 * that or its `then` says, any other as its `else` does.
 */
export const saidByCondition = (s: JsonObject, said: SaidOf): boolean =>
	s.get("if") !== undefined &&
	(said(s.get("if")) || said(s.get("then"))) &&
	said(s.get("else"));

/** Whether a schema's `type`, `const` or `enum` says that it admits no value of a kind. */
export const admitsNone = (cx: Reader, s: JsonObject, kind: string): boolean =>
	[typeKinds(cx, s), valueKinds(s)].some(
		(kinds) => kinds !== undefined && !kinds.includes(kind),
	);
