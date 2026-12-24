// The literals a schema's keywords reject, and the values its `not: { enum }` leaves out,
// taken out of its type where TypeScript can say so.

import { child, JsonObject, parse, type Value } from "../input/json.ts";
import { inter, union } from "../ty/algebra.ts";
import { equalValues } from "../ty/literal.ts";
import { NEVER, type Ty, unionMembers, type ValueKind } from "../ty/ty.ts";
import { ofKinds } from "../ty/value-kinds.ts";
import { accepts } from "./accepts.ts";
import { isUntypedFile } from "./binary.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { kindsBeside, looseNull, typeKinds } from "./kinds.ts";
import { once } from "./lazy.ts";
import { excluded, refuted } from "./not.ts";
import { admitting } from "./number.ts";
import { booleansListed } from "./oneof.ts";

export const NOT_IGNORED = "not cannot be expressed in TypeScript; ignored";
const VALUE_KEPT =
	"not: leaving out this value cannot be expressed in TypeScript; ignored";

/** The values a `not: { enum }` or `not: { const }` leaves out (`excluded`), and where that `not` is. */
type Exclusion = { at: string; values: { ty: Ty; at: string }[] };

/**
 * What most schemas, which have no `not`, exclude: one list for all of them. A list made
 * anew for each can be of another kind of array than those `withoutRejected` was
 * compiled for, and the engine then compiles it again.
 */
const NO_EXCLUSIONS: readonly Exclusion[] = [];
const NO_TYS: readonly Ty[] = [];

/**
 * Whether no keyword rejects an object a schema lists (`accepts`): of the schema, the
 * schemas around it, and their `allOf` members and the schemas they reach, which are the
 * same value. An object type cannot leave out an object it does not admit (`{ kind: y }`
 * without the key `required` asks for), as the literals of other kinds are left out of the
 * type (`withoutRejected`).
 */
export function objectsAdmitted(cx: Ctx, v: JsonObject): (x: Value) => boolean {
	const schemas = once(() => [
		...new Set([v, ...cx.around].flatMap((s) => withAllOf(cx, s))),
	]);
	return (x) =>
		!(x instanceof JsonObject) ||
		schemas().every((s) => accepts(cx, s, x) !== false);
}

/**
 * The values the `not: { enum }` and `not: { const }` of a schema and of the `allOf`
 * members written in it, at any depth, leave out (`excluded`); not those of a `not` whose
 * values left `refuted` says, which is a part of the type already (`notParts`). `parents`
 * are the schemas around `v`.
 */
function exclusions(
	cx: Ctx,
	v: JsonObject,
	at: string,
	parents: readonly JsonObject[],
): readonly Exclusion[] {
	const n = v.get("not");
	const all = v.get("allOf");
	if (n === undefined && all === undefined) return NO_EXCLUSIONS;
	const out: Exclusion[] = [];
	if (n !== undefined && refuted(cx, n, [v, ...parents]) === undefined) {
		const values = excluded(cx, v);
		if (values !== undefined) out.push({ at: child(at, "not"), values });
	}
	for (const [i, m] of (Array.isArray(all) ? all : []).entries())
		if (m instanceof JsonObject && cx.version.readsSiblings(m))
			out.push(
				...exclusions(cx, m, child(child(at, "allOf"), String(i)), [
					v,
					...parents,
				]),
			);
	return out;
}

/**
 * `t`, the schema's parts met, without the literals (from const, enum, members) its own
 * keywords reject, and those its `not: { enum }` and its `allOf` members' list: a member's
 * own type keeps a value of a kind it admits other than by listing it, which the schema's
 * type may list. The warnings for a member's `not` are those for the schema's type.
 */
export function withoutRejected(cx: Ctx, v: JsonObject, at: string, t: Ty): Ty {
	const sources = exclusions(cx, v, at, cx.around);
	const out =
		sources.length === 0
			? NO_TYS
			: sources.flatMap((s) => s.values.map((x) => x.ty));
	const all = booleansListed(unionMembers(t), out);
	// The keywords are read where there are literals to drop: the schema's, and those of
	// its allOf members and the schemas they reach, which are the same value.
	const literals = all.some(listsLiteral);
	const schemas = literals ? withAllOf(cx, v) : [];
	const own = allAdmitting(schemas.map((s) => admitting(cx, s)));
	const choicesOf = (each: JsonObject[]) =>
		choicesAdmitting(cx, each, [v, ...cx.around]);
	const choices = choicesOf(schemas);
	const ofNull =
		literals && cx.options.looseNullable
			? choicesOf(withAllOf(cx, v, new Set(), true))
			: choices;
	const admits = (m: Ty) =>
		own(m) && (m.kind === "null" ? ofNull(m) : choices(m));
	const members = all.flatMap((m) => unionMembers(withoutLiterals(m, admits)));
	// A member is left out where it is one of those values: an object type admits other
	// objects than the one `not` lists, and `1.0` is `1`.
	const listed = (m: Ty) => out.some((x) => equalValues(x, m));
	const kept = members.every((m, i) => m === all[i] && !listed(m))
		? t
		: union(members.filter((m) => !listed(m)));
	// A value `not` lists that a member it does not leave out may admit other than by
	// listing it (`string` for "a", a reference) stays in that member: `not` is ignored
	// where it leaves out nothing, and for those values where it leaves out others.
	const kindsOf = (key: string) => {
		const s = cx.components.schema(key);
		return s instanceof JsonObject ? typeKinds(cx, s) : undefined;
	};
	for (const src of sources) {
		const stay = src.values.filter((x) =>
			members.some((m) => !listed(m) && mayAdmit(m, x.ty, kindsOf)),
		);
		const lists = (m: Ty) => src.values.some((x) => equalValues(x.ty, m));
		const whole = stay.length > 0 && !members.some(lists);
		// A member's type gave its own warnings: those this type does not give are taken back.
		if (src.at !== child(at, "not")) {
			if (!whole) cx.diags.unwarn(src.at, NOT_IGNORED);
			for (const x of src.values)
				if (whole || !stay.includes(x))
					cx.diags.unwarn(`${src.at}/${x.at}`, VALUE_KEPT);
		}
		if (whole) cx.diags.warn(src.at, NOT_IGNORED);
		else for (const x of stay) cx.diags.warn(`${src.at}/${x.at}`, VALUE_KEPT);
	}
	return kept;
}

/** Whether a type lists a literal or `null`, in the unions and intersections it is of. */
const listsLiteral = (t: Ty): boolean =>
	t.kind === "union" || t.kind === "inter"
		? t.items.some(listsLiteral)
		: t.kind === "lit" || t.kind === "null";

/**
 * A type without what `admits` rejects, in the unions and intersections it is of: next to a
 * reference, `inter` meets a union as a whole (`("a" | "b") & Short`) or, with a file among
 * its members, one by one (`Blob | ("a" & Short) | ("b" & Short)`).
 */
function withoutLiterals(t: Ty, admits: (m: Ty) => boolean): Ty {
	if (t.kind !== "union" && t.kind !== "inter") return admits(t) ? t : NEVER;
	const items = t.items.map((m) => withoutLiterals(m, admits));
	if (items.every((m, i) => m === t.items[i])) return t;
	return t.kind === "union" ? union(items) : inter(items);
}

/**
 * A schema, its `allOf` members and the schemas its references reach, at any depth: the
 * same value, which all their keywords ask of, each read once. Next to a 3.0 `$ref` the
 * keywords are ignored, and the schema it reaches is read. `ofNull` leaves out those that ask
 * nothing of `null`: a schema that `looseNullable` adds it to, and what is in that one.
 */
function withAllOf(
	cx: Reader,
	v: JsonObject,
	seen = new Set<string>(),
	ofNull = false,
): JsonObject[] {
	if (ofNull && looseNull(cx, v)) return [];
	const out = cx.version.readsSiblings(v) ? [v] : [];
	for (const reached of cx.refs.eachTarget(v, seen, (t) =>
		t.value instanceof JsonObject ? withAllOf(cx, t.value, seen, ofNull) : [],
	))
		out.push(...reached);
	const all = out[0] === v ? v.get("allOf") : undefined;
	for (const m of Array.isArray(all) ? all : [])
		if (m instanceof JsonObject) out.push(...withAllOf(cx, m, seen, ofNull));
	return out;
}

/** Whether every one of these admits a type. */
const allAdmitting =
	(admits: ((t: Ty) => boolean)[]) =>
	(t: Ty): boolean =>
		admits.every((a) => a(t));

/**
 * Whether the `oneOf` and `anyOf` of these schemas admit a literal or `null`, as their
 * members' keywords decide it (`accepts`): oneOf admits a value only one member admits,
 * and neither one no member admits. A value the schema's own keywords narrow its kind to
 * (`maxLength: 0` for `""`, an `enum`) is one the members' types do not list, so `shared`
 * and the members' types do not leave it out. A member that is a file here without `type`
 * (`isUntypedFile`) admits the values of the kinds its type is of, beside `applying`.
 */
function choicesAdmitting(
	cx: Ctx,
	schemas: JsonObject[],
	applying: readonly JsonObject[],
): (t: Ty) => boolean {
	const groups = schemas.flatMap((s) =>
		["oneOf", "anyOf"].flatMap((key) => {
			const ms = s.get(key);
			if (!Array.isArray(ms)) return [];
			// The kinds of a member that is a file without `type`, read once for all values.
			const each = ms.map((m) => ({
				m,
				file: once(() =>
					m instanceof JsonObject && isUntypedFile(cx, m)
						? (kindsBeside(cx, [...applying, m], ms) as ValueKind[])
						: undefined,
				),
			}));
			return [{ one: key === "oneOf", each }];
		}),
	);
	return (t) => {
		if (t.kind !== "lit" && t.kind !== "null") return true;
		const x = t.kind === "lit" ? parse(t.text) : null;
		return groups.every(({ one, each }) => {
			// Members that may admit it, and those that do: as few as decide are asked.
			let may = false;
			let does = 0;
			for (const { m, file } of each) {
				const a = m instanceof JsonObject ? accepts(cx, m, x) : m !== false;
				const kinds = file();
				if (a === false || (kinds !== undefined && !ofKinds(kinds, t)))
					continue;
				if (!one) return true;
				may = true;
				if (a === true && ++does === 2) return false;
			}
			return may;
		});
	};
}

/**
 * Whether a type may admit a value (from `const` / `enum`) other than by listing it (`never`
 * admits none). An
 * intersection admits what each of its types may; a tuple, arrays of its lengths; an
 * object type, objects with the keys it requires, of values those properties may admit;
 * a reference, values of the kinds its component's `type` names (`kindsOf`), where it has one.
 */
function mayAdmit(
	m: Ty,
	x: Ty,
	kindsOf: (schema: string) => readonly string[] | undefined,
): boolean {
	if (m.kind === "ref") {
		const kinds = kindsOf(m.schema);
		return kinds === undefined || ofKinds(kinds as ValueKind[], x);
	}
	if (m.kind === "inter") return m.items.every((i) => mayAdmit(i, x, kindsOf));
	const of = (kinds: string[], t: Ty) => kinds.includes(t.kind);
	const objects = ["object", "map", "record"];
	if (of(["lit", "null", "blob", "never"], m)) return false;
	// A primitive admits the values of its kind.
	if (of(["string", "number", "integer", "boolean"], m))
		return ofKinds([m.kind as ValueKind], x);
	if (m.kind === "object" && (x.kind === "object" || x.kind === "map")) {
		const has = new Map(x.props.map((p) => [p.key, p.ty]));
		return m.props.every((p) => {
			const v = has.get(p.key);
			if (v === undefined) return p.optional;
			return equalValues(v, p.ty) || mayAdmit(p.ty, v, kindsOf);
		});
	}
	if (of(objects, m)) return of(objects, x);
	if (m.kind === "array") return x.kind === "tuple";
	if (m.kind === "tuple") {
		if (x.kind !== "tuple") return false;
		const n = x.items.length;
		return m.min <= n && (m.rest !== undefined || m.items.length >= n);
	}
	return true;
}
