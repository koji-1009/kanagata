import assert from "node:assert/strict";
import { test } from "vitest";
import { JsonObject } from "../../src/input/json.ts";
import { inter, refsMet, union } from "../../src/ty/algebra.ts";
import { equalValues, literal } from "../../src/ty/literal.ts";
import { withRefKinds } from "../../src/ty/ref-kinds.ts";
import {
	array,
	BOOLEAN,
	combinations,
	equal,
	INTEGER,
	inTemplate,
	lit,
	NEVER,
	NULL,
	NUMBER,
	object,
	opRef,
	type Prop,
	prop,
	RECORD,
	type RefTy,
	ref,
	STRING,
	type Ty,
	tuple,
	UNDEFINED,
	UNKNOWN,
	type ValueKind,
} from "../../src/ty/ty.ts";
import { kindsWith } from "../../src/ty/value-kinds.ts";

const schemaRef = (schema: string) => ref(schema);

test("a template admits a string by its segments, sets of longer strings too", () => {
	const url = [
		{ set: ["https://"] },
		{ set: ["us", "eu"] },
		{ set: [".api"] },
		{ any: true as const },
	];
	assert.equal(inTemplate(url, "https://us.api/v1"), true);
	assert.equal(inTemplate(url, "https://eu.api"), true);
	assert.equal(inTemplate(url, "https://jp.api"), false);
	assert.equal(
		inTemplate(url, "https://us"),
		false,
		"the end before the segments",
	);
	assert.equal(
		inTemplate([{ set: ["a"] }], "ab"),
		false,
		"text past the segments",
	);
});

test("type keywords narrow sets of values", () => {
	const ab = union([lit('"a"'), lit("1"), lit("true"), NULL]);
	assert.deepEqual(inter([STRING, ab]), lit('"a"'));
	assert.deepEqual(inter([ab, union([NUMBER, NULL])]), union([lit("1"), NULL]));
	assert.deepEqual(inter([BOOLEAN, ab]), lit("true"));
	assert.equal(inter([STRING, lit("1")]), NEVER, "no value of that kind");
	const obj = object([prop("a", lit("1"))]);
	assert.deepEqual(inter([RECORD, obj]), obj);
	assert.deepEqual(
		inter([array(UNKNOWN), tuple([lit("1")])]),
		tuple([lit("1")]),
	);
	assert.equal(inter([array(UNKNOWN), obj]), NEVER);
	// every kind type must allow the value
	assert.deepEqual(inter([union([STRING, NUMBER]), STRING, ab]), lit('"a"'));
	// sets narrowed to the same values are one (normalizing again changes nothing)
	assert.deepEqual(inter([lit('"a"'), ab, STRING]), lit('"a"'));
	// kind types meet: what every one of them allows (integer within number)
	assert.equal(inter([INTEGER, NUMBER]), INTEGER);
	assert.equal(inter([NUMBER, INTEGER]), INTEGER, "in either order");
	assert.equal(inter([STRING, INTEGER]), NEVER);
	assert.equal(inter([union([STRING, NULL]), STRING]), STRING);
	assert.equal(inter([STRING, NUMBER]), NEVER);
	assert.deepEqual(
		inter([
			union([STRING, NUMBER, NULL]),
			union([NUMBER, NULL]),
			union([INTEGER, STRING]),
		]),
		INTEGER,
	);
	assert.deepEqual(inter([union([RECORD, NULL]), RECORD]), RECORD);
	// sets of values meet each other, numbers by value
	assert.deepEqual(
		inter([lit('"a"'), union([lit('"a"'), lit('"b"')])]),
		lit('"a"'),
	);
	assert.equal(inter([lit('"a"'), lit('"b"')]), NEVER);
	assert.deepEqual(inter([union([lit("1"), lit("2")]), lit("1.0")]), lit("1"));
	assert.deepEqual(inter([union([lit("0"), NULL]), NULL]), NULL);
	// zero is one value, whatever its sign or notation
	assert.deepEqual(inter([union([lit("0"), lit("1")]), lit("-0.0")]), lit("0"));
	assert.deepEqual(
		inter([union([lit("-0"), lit("2")]), lit("0e5")]),
		lit("-0"),
	);
	assert.deepEqual(
		inter([
			union([lit('"a"'), lit('"b"'), lit("1")]),
			union([lit('"b"'), lit('"c"'), lit("2")]),
			STRING,
		]),
		lit('"b"'),
	);
	// a value is kept only if every kind type allows it
	assert.equal(inter([NULL, STRING]), NEVER);
	// other parts stay
	const a = schemaRef("A");
	assert.deepEqual(inter([STRING, ab, a]), {
		kind: "inter",
		items: [lit('"a"'), a],
	});
});

test("narrowing leaves other intersections alone", () => {
	const a = schemaRef("A");
	assert.deepEqual(inter([STRING, a]), { kind: "inter", items: [STRING, a] });
	assert.deepEqual(inter([lit('"a"'), a]), {
		kind: "inter",
		items: [lit('"a"'), a],
	});
	assert.deepEqual(inter([STRING, union([lit('"a"'), a])]), {
		kind: "inter",
		items: [STRING, union([lit('"a"'), a])],
	});
});

test("arrays and tuples meet item by item", () => {
	assert.deepEqual(
		inter([array(STRING), tuple([union([lit('"a"'), lit("1")])])]),
		tuple([lit('"a"')]),
	);
	// a required item no value meets admits nothing
	assert.equal(inter([array(STRING), tuple([lit("1")])]), NEVER);
	// an optional one only shortens the tuple
	assert.deepEqual(
		inter([
			array(STRING),
			{ kind: "tuple", items: [STRING, lit("1")], min: 1 },
		]),
		{ kind: "tuple", items: [STRING, NEVER], min: 1 },
	);
});

test("a union drops the members another member rules out by kind", () => {
	const a = object([prop("a", STRING)]);
	const cat = schemaRef("Cat");
	assert.deepEqual(inter([a, union([cat, STRING])]), {
		kind: "inter",
		items: [a, cat],
	});
	// integer is a number
	assert.equal(inter([INTEGER, union([a, NUMBER])]), INTEGER);
	assert.equal(inter([NUMBER, union([a, INTEGER])]), INTEGER);
	// a member whose kind is not plain stays
	assert.deepEqual(inter([a, union([cat, NULL])]), {
		kind: "inter",
		items: [a, cat],
	});
});

test("union flattens and removes duplicates", () => {
	const t = union([STRING, union([NULL, NUMBER]), NULL, STRING]);
	assert.deepEqual(t, { kind: "union", items: [STRING, NULL, NUMBER] });
});

test("union keeps tuples that differ in their items, minimum or rest", () => {
	const items = [tuple([STRING]), tuple([NUMBER])];
	assert.deepEqual(union(items), { kind: "union", items });
	const optional: Ty = { kind: "tuple", items: [STRING], min: 0 };
	assert.deepEqual(union([tuple([STRING]), optional]), {
		kind: "union",
		items: [tuple([STRING]), optional],
	});
	const rest: Ty = { kind: "tuple", items: [STRING], min: 1, rest: NUMBER };
	const otherRest: Ty = {
		kind: "tuple",
		items: [STRING],
		min: 1,
		rest: STRING,
	};
	assert.deepEqual(union([tuple([STRING]), rest, otherRest]), {
		kind: "union",
		items: [tuple([STRING]), rest, otherRest],
	});
	assert.deepEqual(union([rest, tuple([STRING])]), {
		kind: "union",
		items: [rest, tuple([STRING])],
	});
	assert.equal(union([rest, { ...rest }]), rest, "equal tuples are one");
});

test("union keeps references to the two views of a schema apart", () => {
	const views = [ref("A"), ref("A", "write")];
	assert.deepEqual(union(views), { kind: "union", items: views });
});

test("union drops never and absorbs unknown", () => {
	assert.equal(union([NEVER, STRING]), STRING);
	assert.equal(union([STRING, UNKNOWN]), UNKNOWN);
	assert.equal(union([]), NEVER);
	assert.equal(union([NEVER]), NEVER);
});

test("a union drops literals its primitive members already admit", () => {
	assert.equal(union([STRING, lit('""')]), STRING);
	assert.deepEqual(union([lit('""'), NUMBER, lit("1"), lit("true")]), {
		kind: "union",
		items: [lit('""'), NUMBER, lit("true")],
	});
	assert.equal(union([lit("true"), BOOLEAN, lit("false")]), BOOLEAN);
});

test("a union drops the object and array types Record and unknown[] admit", () => {
	const a = object([prop("a", STRING)]);
	const closed: Ty = { kind: "map", props: [], index: NEVER };
	assert.equal(union([a, closed, RECORD]), RECORD);
	assert.deepEqual(union([tuple([STRING]), array(STRING), array(UNKNOWN)]), {
		kind: "array",
		elem: UNKNOWN,
	});
	assert.deepEqual(union([a, array(UNKNOWN)]), {
		kind: "union",
		items: [a, array(UNKNOWN)],
	});
});

test("unions of members of one kind each meet kind by kind", () => {
	const a = object([prop("a", STRING)]);
	assert.deepEqual(
		inter([union([a, lit('""')]), union([lit('""'), RECORD])]),
		union([a, lit('""')]),
	);
	// Several members of a kind meet those of the kind beside them, and no string is left
	// met with an object type (`string & { b?: never }` admits every string).
	const optional = (key: string, ty: Ty): Prop => ({ key, ty, optional: true });
	const noB = object([optional("b", NEVER)]);
	assert.deepEqual(
		inter([
			union([object([optional("a", STRING)]), STRING]),
			union([a, lit('""'), noB]),
		]),
		union([
			a,
			object([optional("a", STRING), optional("b", NEVER)]),
			lit('""'),
		]),
	);
	const many = ["a", "b", "c", "d", "e", "f", "g", "h"].map((s) =>
		lit(`"${s}"`),
	);
	const x = object([prop("x", STRING)]);
	assert.deepEqual(
		inter([union([...many, x]), union([STRING, noB])]),
		union([...many, object([prop("x", STRING), optional("b", NEVER)])]),
	);
	// Whole numbers meet the numbers.
	assert.deepEqual(
		inter([union([INTEGER, lit('"a"')]), union([NUMBER, lit('"a"')])]),
		union([INTEGER, lit('"a"')]),
	);
	// A member of no one kind leaves them as they are, and so do kinds that all meet.
	const refOrNull = union([schemaRef("A"), NULL]);
	assert.equal(inter([refOrNull, union([STRING, NULL])]).kind, "inter");
	const c = object([prop("c", STRING)]);
	const d = object([prop("d", STRING)]);
	assert.equal(inter([union([a, noB]), union([c, d])]).kind, "inter");
});

test("union of a single member", () => {
	assert.deepEqual(union([lit("1")]), lit("1"));
	assert.deepEqual(union([lit("1"), lit("1")]), lit("1"));
});

test("intersection flattens and removes duplicates", () => {
	const a = schemaRef("A");
	const b = schemaRef("B");
	assert.deepEqual(inter([a, inter([b, a]), UNKNOWN]), {
		kind: "inter",
		items: [a, b],
	});
});

test("intersection with never and unknown", () => {
	assert.equal(inter([STRING, NEVER]), NEVER);
	assert.equal(inter([UNKNOWN, STRING]), STRING);
	assert.equal(inter([]), UNKNOWN);
});

test("operation references are equal by their operation", () => {
	assert.equal(equal(opRef("a"), opRef("a")), true);
	assert.equal(equal(opRef("a"), opRef("b")), false);
	const both = [opRef("a"), opRef("b")];
	assert.deepEqual(union(both), { kind: "union", items: both });
	assert.equal(union([opRef("a"), opRef("a")]).kind, "opRef");
});

test("union keeps intersection members", () => {
	const i = inter([schemaRef("A"), schemaRef("B")]);
	assert.deepEqual(union([i, NULL]), { kind: "union", items: [i, NULL] });
});

test("union keeps members that differ in structure and removes equal ones", () => {
	const field = (p: Partial<Prop>): Ty =>
		object([{ key: "a,b", ty: STRING, optional: true, ...p }]);
	const differing: Ty[] = [
		field({}),
		field({ optional: false }),
		field({ present: true }),
		field({ doc: "x" }),
		field({ ty: NUMBER }),
		field({ key: "a" }),
		{ kind: "map", props: [], index: STRING },
		{ kind: "map", props: [], index: NUMBER },
		array(STRING),
		array(tuple([STRING])),
		inter([schemaRef("A"), schemaRef("B")]),
	];
	assert.deepEqual(union(differing), { kind: "union", items: differing });
	const copies = differing.map((t) => ({ ...t }));
	assert.deepEqual(union([...differing, ...copies]), {
		kind: "union",
		items: differing,
	});
	// Many members, literals and others, are told apart the same.
	const many = Array.from({ length: 20 }, (_, i) => [
		lit(String(i)),
		tuple([lit(String(i))]),
	]).flat();
	const again = many.map((t) => ({ ...t }));
	assert.deepEqual(union([...many, ...again]), { kind: "union", items: many });
});

test("types are equal where every part is, and unequal where one part differs", () => {
	const field = (p: Partial<Prop>): Ty =>
		object([{ key: "a", ty: STRING, optional: true, ...p }]);
	const x: Ty = { kind: "template", text: '"x"', seq: [{ set: ["x"] }] };
	const pairs: [Ty, Ty][] = [
		[field({}), field({ optional: false })],
		[field({}), field({ doc: "a" })],
		[field({}), field({ present: true })],
		[array(STRING), array(NUMBER)],
		[tuple([STRING]), array(STRING)],
		[
			{ kind: "tuple", items: [STRING], min: 0 },
			{ kind: "tuple", items: [STRING], min: 1 },
		],
		[
			{ kind: "tuple", items: [STRING], min: 1 },
			{ kind: "tuple", items: [STRING], min: 1, rest: STRING },
		],
		[
			{ kind: "tuple", items: [STRING], min: 1, rest: STRING },
			{ kind: "tuple", items: [STRING], min: 1, rest: NUMBER },
		],
		[lit('"x"'), x],
		[
			{ kind: "map", props: [], index: STRING },
			{ kind: "map", props: [], index: NUMBER },
		],
		[
			{ kind: "union", items: [STRING] },
			{ kind: "union", items: [STRING, NUMBER] },
		],
	];
	for (const [a, b] of pairs) {
		assert.equal(equal(a, b), false, JSON.stringify([a, b]));
		assert.equal(equal(a, structuredClone(a)), true, JSON.stringify(a));
	}
	assert.equal(equal(STRING, { kind: "string" }), true, "kinds without parts");
});

test("many members are told apart by their keys as one by one, every kind", () => {
	const id = prop("id", STRING);
	const name = prop("name", STRING);
	const x: Ty = { kind: "template", text: "`x-a`", seq: [{ set: ["x-a"] }] };
	const distinctOnes: Ty[] = [
		lit('"a"'),
		{ kind: "template", text: "`t`", seq: [{ set: ["t"] }] },
		ref("A"),
		ref("A", "write"),
		opRef("x"),
		opRef("y"),
		NULL,
		UNDEFINED,
		object([id, name]),
		object([id]),
		object([]),
		object([
			{ key: "id", ty: STRING, optional: true, present: true, doc: "An id" },
		]),
		{ kind: "map", props: [], index: NEVER },
		{ kind: "map", props: [], keyed: [{ key: x, ty: STRING }] },
		{ kind: "map", props: [], keyed: [{ key: x, ty: STRING }], index: NUMBER },
		{
			kind: "map",
			props: [id, name],
			index: STRING,
			keyed: [{ key: x, ty: NUMBER }],
		},
		object([{ ...id, optional: !id.optional }]),
		object([{ ...id, present: true }]),
		object([{ ...id, doc: "An id" }]),
		object([{ ...id, doc: "Its id" }]),
		{ kind: "map", props: [], index: STRING },
		array(STRING),
		array(NUMBER),
		{ kind: "tuple", items: [STRING], min: 1, rest: NUMBER },
		{ kind: "tuple", items: [STRING], min: 1 },
		{ kind: "tuple", items: [STRING, STRING], min: 1 },
		{ kind: "inter", items: [schemaRef("B"), object([id])] },
		tuple([union([lit('"x"'), lit('"y"')])]),
		lit("1"),
	];
	// Past the first members, which are compared one by one, the rest are told apart by their keys.
	const first = Array.from({ length: 16 }, (_, i) => tuple([lit(String(i))]));
	const equalOnes: Ty[] = [
		object([name, id]),
		{
			kind: "map",
			props: [name, id],
			index: STRING,
			keyed: [{ key: x, ty: NUMBER }],
		},
		{ kind: "inter", items: [object([id]), schemaRef("B")] },
		tuple([{ kind: "union", items: [lit('"y"'), lit('"x"')] }]),
		...distinctOnes.map((t) => ({ ...t })),
	];
	assert.deepEqual(union([...distinctOnes, ...equalOnes]), {
		kind: "union",
		items: distinctOnes,
	});
	assert.deepEqual(union([...first, ...distinctOnes, ...equalOnes]), {
		kind: "union",
		items: [...first, ...distinctOnes],
	});
});

test("an object type's properties, a map's signatures and the members of a union or intersection are sets: the first order stays", () => {
	const ab = object([prop("id", STRING), prop("name", STRING)]);
	const ba = object([prop("name", STRING), prop("id", STRING)]);
	assert.equal(union([ab, ba]), ab);
	const lookup = schemaRef("Lookup");
	const first: Ty = { kind: "inter", items: [lookup, ab] };
	assert.equal(union([first, { kind: "inter", items: [ba, lookup] }]), first);
	const x: Ty = { kind: "template", text: "`x-a`", seq: [{ set: ["x-a"] }] };
	const y: Ty = { kind: "template", text: "`y-a`", seq: [{ set: ["y-a"] }] };
	const map: Ty = {
		kind: "map",
		props: [prop("id", STRING), prop("name", STRING)],
		keyed: [
			{ key: x, ty: STRING },
			{ key: y, ty: NUMBER },
		],
	};
	const reordered: Ty = {
		kind: "map",
		props: [prop("name", STRING), prop("id", STRING)],
		keyed: [
			{ key: y, ty: NUMBER },
			{ key: x, ty: STRING },
		],
	};
	assert.equal(union([map, reordered]), map);
	const xy = object([prop("a", union([lit('"x"'), lit('"y"')]))]);
	const yx = object([prop("a", union([lit('"y"'), lit('"x"')]))]);
	assert.equal(union([xy, yx]), xy);
});

test("members compared one by one read properties and members in any order", () => {
	const p = (key: string, ty: Ty = STRING) => prop(key, ty);
	const two = (a: Ty, b: Ty) => union([a, b]);
	const isOne = (a: Ty, b: Ty) => assert.equal(two(a, b), a);
	const areTwo = (a: Ty, b: Ty) =>
		assert.deepEqual(two(a, b), { kind: "union", items: [a, b] });
	// Another property at a key, a key the other lacks, a key one lacks past others out of order.
	areTwo(object([p("a"), p("b")]), object([p("a", NUMBER), p("b")]));
	areTwo(object([p("a"), p("b")]), object([p("c"), p("b")]));
	areTwo(object([p("a"), p("b"), p("c")]), object([p("b"), p("a"), p("d")]));
	areTwo(object([p("a"), p("b")]), object([p("b", NUMBER), p("a")]));
	isOne(object([p("a"), p("b"), p("c")]), object([p("c"), p("b"), p("a")]));
	// Unions inside, few members and many, in another order or with another member.
	const lits = (n: number, from = 0) =>
		Array.from({ length: n }, (_, i) => lit(String(i + from)));
	const many = union(lits(20));
	isOne(tuple([many]), tuple([{ kind: "union", items: lits(20).reverse() }]));
	areTwo(tuple([many]), tuple([union(lits(20, 1))]));
	const swapped = [lit("1"), lit("0"), ...lits(17, 2), lit("99")];
	areTwo(tuple([many]), tuple([{ kind: "union", items: swapped }]));
	const few = union(lits(3));
	isOne(tuple([few]), tuple([{ kind: "union", items: lits(3).reverse() }]));
	areTwo(tuple([few]), tuple([union(lits(3, 1))]));
	areTwo(tuple([few]), tuple([union(lits(4))]));
	const fewSwapped: Ty = {
		kind: "union",
		items: [lit("1"), lit("0"), lit("5")],
	};
	areTwo(tuple([few]), tuple([fewSwapped]));
});

test("a union drops integer beside number", () => {
	assert.equal(union([INTEGER, NUMBER]), NUMBER);
	assert.equal(union([NUMBER, INTEGER]), NUMBER);
});

/** A template of `n` strings, `p0` to `p{n-1}`: `n` combinations. */
const strings = (p: string, n: number): Ty => {
	const set = Array.from({ length: n }, (_, i) => `${p}${i}`);
	return {
		kind: "template",
		text: `\`\${${set.map((s) => JSON.stringify(s)).join(" | ")}}\``,
		seq: [{ set }],
	};
};

test("an intersection of more than 1000 combinations leaves out the parts of the most, as many as that takes, but one", () => {
	const a40 = strings("a", 40);
	const b25 = strings("b", 25);
	assert.deepEqual(inter([a40, b25]), { kind: "inter", items: [a40, b25] });
	const b26 = strings("b", 26);
	assert.equal(inter([a40, b26]), b26);
	assert.deepEqual(inter([a40, b25, strings("c", 2000)]), {
		kind: "inter",
		items: [a40, b25],
	});
	const b1500 = strings("b", 1500);
	assert.equal(inter([strings("a", 2000), b1500]), b1500);
});

test("an intersection with a reference waits for its combinations, also one in a union", () => {
	const a1001 = strings("a", 1001);
	assert.deepEqual(inter([ref("A"), a1001]), {
		kind: "inter",
		items: [ref("A"), a1001],
	});
	const either = union([ref("A"), lit('"x"')]);
	const a600 = strings("a", 600);
	assert.deepEqual(inter([either, a600]), {
		kind: "inter",
		items: [either, a600],
	});
	const both = union([inter([ref("A"), ref("B")]), lit('"x"')]);
	assert.deepEqual(inter([both, a600]), {
		kind: "inter",
		items: [both, a600],
	});
});

test("refsMet counts the intersections that meet a reference whose kinds are not known", () => {
	const before = refsMet();
	inter([ref("A"), strings("a", 1001)]);
	inter([ref("B"), object([prop("a", STRING)])]);
	inter([strings("a", 40), strings("b", 25)]);
	const known: Ty = {
		kind: "ref",
		schema: "C",
		view: "read",
		kinds: ["object"],
	};
	inter([known, object([prop("a", STRING)])]);
	assert.equal(refsMet() - before, 2);
});

test("an intersection's combinations are its members' multiplied", () => {
	const two = union([lit('"a"'), lit('"b"')]);
	const three = union([lit("1"), lit("2"), lit("3")]);
	assert.equal(combinations({ kind: "inter", items: [two, three] }), 6);
});

test("an intersection's kinds are those every member it says them of allows", () => {
	const kinds = (r: RefTy): ValueKind[] =>
		r.schema === "A" ? ["string", "integer"] : ["number", "boolean"];
	assert.deepEqual(
		kindsWith({ kind: "inter", items: [ref("A"), ref("B")] }, kinds),
		["integer"],
	);
});

test("sets of values with null meet beside a part of no kind", () => {
	assert.deepEqual(
		inter([union([lit("1"), NULL]), union([NULL, lit("2")]), ref("A")]),
		{ kind: "inter", items: [NULL, ref("A")] },
	);
});

test("unions in an intersection drop the members another rules out by kind", () => {
	const a = object([prop("a", STRING)]);
	assert.deepEqual(inter([union([ref("Cat"), STRING]), union([a, NULL])]), {
		kind: "inter",
		items: [ref("Cat"), union([a, NULL])],
	});
});

test("a part of no kind of value meets no other part: its component is never", () => {
	const none: Ty = { kind: "ref", schema: "C", view: "read", kinds: [] };
	assert.deepEqual(inter([none, ref("U")]), {
		kind: "inter",
		items: [none, ref("U")],
	});
});

test("a union with arrays meets an array member by member up to 1000 combinations", () => {
	const refs = (n: number) => Array.from({ length: n }, (_, i) => ref(`R${i}`));
	const met = inter([union([...refs(999), array(STRING)]), tuple([STRING])]);
	assert.equal(met.kind, "union");
	const items = (met as { items: Ty[] }).items;
	assert.equal(items.length, 1000);
	assert.deepEqual(items.at(-1), tuple([STRING]));
	assert.equal(
		inter([union([...refs(1000), array(STRING)]), tuple([STRING])]).kind,
		"inter",
	);
});

/** References' kinds and combinations, as `withRefKinds` reads them. */
const components = (
	kinds: (r: RefTy) => ValueKind[] | undefined,
	size = 1,
) => ({ kinds, size: () => size, type: (): Ty => UNKNOWN });

test("withRefKinds gives a reference met its combinations, and builds again an intersection that waited", () => {
	const done = () => [new Map<Ty, Ty>(), new Map<Ty, Ty>()] as const;
	const a600 = strings("a", 600);
	// Of 2 combinations, A makes 1200 with the template, which is left out.
	assert.deepEqual(
		withRefKinds(
			inter([ref("A"), a600]),
			components(() => undefined, 2),
			done(),
		),
		{ kind: "ref", schema: "A", view: "read", kinds: undefined, size: 2 },
	);
	const waiting = inter([ref("A"), strings("a", 1001)]);
	assert.deepEqual(
		withRefKinds(
			waiting,
			components(() => undefined),
			done(),
		),
		ref("A"),
	);
});

test("withRefKinds goes through a type outside an intersection and in one apart", () => {
	const kinds = components((r) => (r.schema === "A" ? ["string"] : ["object"]));
	const done = [new Map<Ty, Ty>(), new Map<Ty, Ty>()] as const;
	const stringOrNull = union([ref("A"), NULL]);
	assert.equal(withRefKinds(stringOrNull, kinds, done), stringOrNull);
	assert.equal(
		withRefKinds(inter([ref("B"), stringOrNull]), kinds, done),
		NEVER,
	);
});

test("a JSON value equals the type of that value only", () => {
	const empty = literal(new JsonObject());
	assert.equal(equalValues(literal([null]), literal([])), false);
	assert.equal(equalValues(literal([new JsonObject()]), literal([])), false);
	assert.equal(equalValues(literal(["a"]), literal(["b"])), false);
	assert.equal(equalValues(literal(["a"]), literal(["a"])), true);
	const closed = (t: Partial<Extract<Ty, { kind: "map" }>>): Ty => ({
		kind: "map",
		props: [],
		index: NEVER,
		...t,
	});
	assert.equal(equalValues(empty, closed({})), true);
	assert.equal(
		equalValues(empty, closed({ props: [prop("a", STRING)] })),
		false,
	);
	const key: Ty = { kind: "template", text: "`x-a`", seq: [{ set: ["x-a"] }] };
	assert.equal(
		equalValues(empty, closed({ keyed: [{ key, ty: STRING }] })),
		false,
	);
	const a = lit('"a"');
	assert.equal(
		equalValues(literal(["a"]), {
			kind: "tuple",
			items: [a],
			min: 1,
			rest: STRING,
		}),
		false,
	);
	assert.equal(
		equalValues(literal(["a"]), { kind: "tuple", items: [a], min: 0 }),
		false,
	);
});
