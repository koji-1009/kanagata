// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the strings are TypeScript template literal types as printed, not JavaScript templates.
import assert from "node:assert/strict";
import { test } from "vitest";
import { matchesAll } from "../../src/pattern/machine.ts";
import {
	admits,
	includes,
	meet,
	patternType,
	strings,
	type Template,
	templates,
	tooManyStrings,
	wideForSize,
} from "../../src/pattern/template.ts";
import { inter } from "../../src/ty/algebra.ts";
import { lit, NEVER, type Ty } from "../../src/ty/ty.ts";

/** The type a pattern is, as printed: `string`, string literals and templates joined by ` | `. */
function printed(pattern: string): string | undefined {
	const t = patternType(pattern);
	if (t === undefined) return undefined;
	const members: Ty[] = t.kind === "union" ? t.items : [t];
	return members
		.map((m) => (m.kind === "string" ? "string" : (m as { text: string }).text))
		.join(" | ");
}

const DIGITS = '"0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"';

test("fixed text, anchored or not", () => {
	assert.equal(printed("^abc$"), '"abc"');
	assert.equal(printed("^abc"), "`abc${string}`");
	assert.equal(printed("abc$"), "`${string}abc`");
	assert.equal(printed("abc"), "`${string}abc${string}`");
	assert.equal(printed(""), "string", "any text is string");
	assert.equal(printed("^$"), '""');
});

test("alternatives have their own anchors; groups and their kinds", () => {
	assert.equal(printed("^a$|^b$"), '"a" | "b"');
	assert.equal(printed("^(?:a|b)c$"), '"ac" | "bc"');
	assert.equal(printed("^(?<n>a)$"), '"a"');
	assert.equal(printed("^()$"), '""');
	assert.equal(printed("^(?=a)"), undefined, "lookahead");
	assert.equal(printed("^(?!a)"), undefined, "negative lookahead");
	assert.equal(printed("(?<=a)b"), undefined, "lookbehind");
	assert.equal(printed("(?<!a)b"), undefined, "negative lookbehind");
	assert.equal(printed("a$b"), undefined, "$ before the end");
	assert.equal(printed("a^b"), undefined, "^ after the start");
	assert.equal(printed("^(a$)"), undefined, "$ in a group");
});

test("quantifiers: finite ones are written out, any text is ${string} beside other text and string alone", () => {
	assert.equal(printed("^ab?$"), '"a" | "ab"');
	assert.equal(printed("^ab??$"), '"a" | "ab"', "lazy");
	assert.equal(printed("^a{2}$"), '"aa"');
	assert.equal(printed("^a{1,2}?$"), '"a" | "aa"');
	assert.equal(printed("^a{2,}$"), undefined, "no upper bound");
	assert.equal(printed("^a*$"), undefined);
	assert.equal(printed("^a+$"), undefined);
	assert.equal(printed("^a[\\s\\S]*$"), "`a${string}`");
	assert.equal(
		printed("^a[\\s\\S]*?"),
		"`a${string}`",
		"any text twice is once",
	);
	assert.equal(printed("^[^]*z$"), "`${string}z`");
	assert.equal(printed("^[\\s\\S]*$"), "string", "any text alone is string");
	assert.equal(printed("[\\s\\S]*"), "string");
	assert.equal(
		printed("^a$|^[^]*$"),
		"string",
		"string admits the other alternatives",
	);
	assert.equal(printed("^[\\s\\S]+$"), undefined, "at least one character");
	assert.equal(printed("^a[\\s\\S]{0,}$"), undefined, "{0,}, not *");
	assert.equal(printed("^[\\s\\S]?$"), undefined);
	assert.equal(printed("^[\\s\\S]{2}$"), undefined);
	assert.equal(printed("^a[\\s\\S]b$"), undefined, "one character");
	assert.equal(printed("^.*$"), undefined, ". leaves out line breaks");
	assert.equal(
		printed("^a*"),
		"string",
		"none or more next to the any text of the end adds nothing, first too",
	);
	assert.equal(printed("^ab*c*"), "`a${string}`", "nor do two of them");
	assert.equal(
		printed("a*b$"),
		"`${string}b`",
		"nor next to that of the start",
	);
});

test("escapes", () => {
	assert.equal(printed("^\\.\\/\\$\\^$"), '"./$^"');
	assert.equal(printed("^\\t\\n\\v\\f\\r$"), '"\\t\\n\\u000b\\f\\r"');
	assert.equal(printed("^\\0$"), '"\\u0000"');
	assert.equal(printed("^\\cJ$"), '"\\n"');
	assert.equal(printed("^\\x41\\u0042\\u{1F600}$"), '"AB😀"');
	assert.equal(printed("^\\d$"), `\`\${${DIGITS}}\``);
	assert.equal(printed("^\\w$")?.split(" | ").length, 63);
	assert.equal(printed("^\\s$")?.split(" | ").length, 25);
	assert.equal(printed("^\\D$"), undefined);
	assert.equal(printed("\\bword"), undefined, "word boundary");
	assert.equal(printed("\\Bword"), undefined);
	assert.equal(printed("^(a)\\1$"), undefined, "back reference");
	assert.equal(printed("^\\p{L}$"), undefined);
});

test("classes", () => {
	assert.equal(printed("^[ab]$"), '`${"a" | "b"}`');
	assert.equal(printed("^[a-c]$"), '`${"a" | "b" | "c"}`');
	assert.equal(printed("^[-a]$"), '`${"-" | "a"}`');
	assert.equal(printed("^[a-]$"), '`${"a" | "-"}`');
	assert.equal(printed("^[\\-\\]\\b]$"), '`${"-" | "]" | "\\b"}`');
	assert.equal(printed("^[\\d_]$"), `\`\${"_" | ${DIGITS}}\``);
	assert.equal(printed("^[\\D]$"), undefined, "a negated class escape alone");
	assert.equal(printed("^[\\w\\W]*$"), "string");
	assert.equal(printed("^[^a]$"), undefined, "a negated class");
	assert.equal(printed("^[^\\d]$"), undefined);
	assert.equal(printed("^[^/]*$"), undefined, "any number of a negated class");
	assert.equal(
		printed("^ab[\\s\\S\\u{10000}-\\u{286A0}]*$"),
		"`ab${string}`",
		"any character, a range of more characters than a union holds beside it",
	);
	assert.equal(
		printed("^[^\\u{0}-\\u{1869F}]$"),
		undefined,
		"a negated class with such a range",
	);
	assert.equal(
		printed("^[\\u{1F600}-\\u{1F602}]$"),
		'`${"😀" | "😁" | "😂"}`',
		"a range of few characters past U+FFFF",
	);
	assert.ok(printed("^\\w$")?.endsWith('"9" | "_"}`'), "\\w has _");
	assert.equal(printed("^[\\D]*$"), undefined, "a negated escape alone");
	assert.equal(printed("^[^\\S]*$"), undefined, "a negated class of one");
	assert.equal(printed("^\\p{Lu}$"), undefined, "a property escape");
});

test("templates write text a template would read as a string", () => {
	assert.equal(printed("^`a"), '`${"`"}a${string}`');
	assert.equal(printed("^\\\\a"), '`${"\\\\"}a${string}`');
	assert.equal(printed("^\\$\\{a\\}"), '`${"$"}{a}${string}`');
	assert.equal(printed("^a\\nb"), '`a${"\\n"}b${string}`');
	assert.equal(printed("^[ab]c"), '`${"a" | "b"}c${string}`');
});

test("no more strings than kanagata writes a union of", () => {
	assert.equal(
		tooManyStrings("^[0-9]{6}$"),
		true,
		"noted as too many, read first",
	);
	assert.equal(
		printed("^\\d{4}$"),
		`\`\${${DIGITS}}\${${DIGITS}}\${${DIGITS}}\${${DIGITS}}\``,
	);
	assert.equal(printed("^\\d{5}$"), undefined, "100,000 in a quantifier");
	assert.equal(
		printed("^\\d\\d\\d\\d\\d$"),
		undefined,
		"100,000 in a sequence",
	);
	assert.equal(
		printed("^\\d{3}[0-8]$|^\\d{3}9$|^a$"),
		undefined,
		"10,001 in alternatives",
	);
	assert.equal(printed("^[a-z]{1,3}$"), undefined, "more than that in a range");
	assert.equal(
		printed("^[\\u{0}-\\u{270F}]$")?.split(" | ").length,
		10_000,
		"a range of 10,000",
	);
	assert.equal(printed("^[\\u{0}-\\u{2710}]$"), undefined, "a range of 10,001");
	assert.equal(
		printed("^[\\u{0}-\\u{176F}\\u{10000}-\\u{1176F}]$"),
		undefined,
		"two ranges of 6,000",
	);
	assert.equal(tooManyStrings("^\\d{5}$"), true, "noted as too many");
	assert.equal(
		tooManyStrings("^[\\u{0}-\\u{2710}]$"),
		true,
		"a wide range too",
	);
	assert.equal(tooManyStrings("^a.$"), false, "no template at all");
});

test("parts of thousands of strings each are too many together, without writing them out", () => {
	// 4096 ways to write a string, twice: 16,777,216, which take all memory.
	assert.equal(printed("^(a?a?){6}(a?a?){6}$"), undefined);
	assert.equal(tooManyStrings("^(a?a?){6}(a?a?){6}$"), true);
});

test("whether a value's pattern is typed wider for its size", () => {
	assert.equal(
		wideForSize("^.[0-9]{3}[a-z]{2}$"),
		true,
		"its wider templates, read first",
	);
	assert.equal(
		wideForSize("^.[0-9]{3}$"),
		false,
		"wider, but not for its size",
	);
});

test("a pattern JavaScript cannot read is no type", () => {
	assert.equal(patternType("^(a"), undefined);
	assert.equal(patternType("^a{"), undefined);
	assert.equal(patternType("^\\-$"), undefined, "\\- outside a class");
});

/** The one template of a pattern without alternatives. */
const one = (pattern: string): Template => templates(pattern)[0] as Template;

test("the templates of a pattern, one for each alternative", () => {
	assert.deepEqual(
		templates("^b$|^x-").map((t) => (t.key as { text: string }).text),
		['"b"', "`x-${string}`"],
	);
});

test("whether a template admits every string another does", () => {
	assert.equal(includes(one("^x-"), one("^x-a")), true);
	assert.equal(includes(one("^x-"), one("^x-[\\s\\S]*")), true, "the same");
	assert.equal(includes(one("^x-[a-c]"), one("^x-[ab]")), true);
	assert.equal(includes(one("^x-a"), one("^x-")), false, "any text is not a");
	assert.equal(includes(one("^x-a"), one("^x-b")), false);
	assert.equal(includes(one("^x-[\\s\\S]*z"), one("^x-")), false);
	assert.equal(includes(one("^x-$"), one("^x-a$")), false, "a longer text");
	assert.equal(includes(one("^[ab]$"), one("^[bc]$")), false, "sets apart");
});

test("whether a template admits a string", () => {
	assert.equal(admits(one("^x-[\\s\\S]*-y$"), "x-a-y"), true);
	assert.equal(
		admits(one("^x-[\\s\\S]*-y$"), "x-y"),
		false,
		"not by the pattern",
	);
	assert.equal(admits(one("^x-[ab]$"), "x-b"), true);
});

test("the strings of a template without any text", () => {
	assert.deepEqual(strings(one("^x-[ab]$")), ["x-a", "x-b"]);
	assert.equal(strings(one("^x-")), undefined, "any text");
});

/** The keys of the templates `meet` gives, as printed. */
function met(a: string, b: string): string[] | "many" | undefined {
	const both = meet(one(a), one(b));
	return both === "many"
		? both
		: both?.map((t) => (t.key as { text: string }).text);
}

test("the strings two templates admit, as templates", () => {
	assert.deepEqual(met("^x-", "-y$"), ['"x-y"', "`x-${string}-y`"]);
	assert.deepEqual(
		met("^x-a", "^x-"),
		["`x-a${string}`"],
		"one within the other",
	);
	assert.deepEqual(met("^x-", "^y-"), [], "none");
	assert.deepEqual(met("^[ab]", "^[bc]"), ["`b${string}`"]);
	assert.deepEqual(
		met("a", "b"),
		["`${string}a${string}b${string}`", "`${string}b${string}a${string}`"],
		"each order",
	);
	assert.deepEqual(met("^a$", "a"), ['"a"'], "text within any text");
	assert.deepEqual(
		met("a", "a"),
		["`${string}a${string}`"],
		"the ways another includes are left out",
	);
	assert.deepEqual(met("ab", "b"), ["`${string}ab${string}`"]);
	assert.deepEqual(met("x", "^x-"), ["`x-${string}`"], "and those it includes");
	assert.deepEqual(
		met("b", "ab"),
		["`${string}ab${string}`"],
		"and those a later one includes",
	);
	assert.deepEqual(
		met("^[0-9]{4}$", "^[0-9]{4}"),
		[`\`\${${DIGITS}}\${${DIGITS}}\${${DIGITS}}\${${DIGITS}}\``],
		"as many strings of fixed length as kanagata writes",
	);
	assert.equal(
		met(`a${"[\\s\\S]*a".repeat(6)}`, `b${"[\\s\\S]*b".repeat(6)}`),
		undefined,
		"too many ways to line them up",
	);
	assert.equal(
		met("^[0-9]{3}", "[0-9]{3}$"),
		"many",
		"more strings of fixed length than kanagata writes",
	);
});

test("whether a pattern that is a regular expression matches all strings of a template", () => {
	assert.equal(matchesAll("^[a-z-]+$", one("^x-[ab]$")), true);
	assert.equal(matchesAll("^[a-z-]+$", one("^x-")), false, "some");
	assert.equal(matchesAll("^[0-9]+$", one("^x-")), false, "none");
	assert.equal(matchesAll("^x-.+", one("^x-a")), true, "anything after it");
	assert.equal(
		matchesAll("^x-.+$", one("^x-a")),
		false,
		". is not a line break",
	);
	assert.equal(matchesAll("^x-[\\s\\S]+", one("^x-a")), true);
	assert.equal(matchesAll("^(?:x-|y-)", one("^y-")), true, "a group");
	assert.equal(matchesAll("^(?<p>x)-", one("^x-")), true, "a named group");
	assert.equal(matchesAll("^x-a?b*c{0,2}d{0,}", one("^x-")), true);
	assert.equal(matchesAll("^x-a{2}", one("^x-aa")), true);
	assert.equal(matchesAll("^x{1,2}$", one("^xx$")), true);
	assert.equal(matchesAll("^x{1,2}$", one("^x$")), true, "short of the bound");
	assert.equal(matchesAll("^x{1,2}$", one("^xxx$")), false, "past the bound");
	assert.equal(
		matchesAll("^(?:[a-z]*,?)*$", one("^a,b$")),
		true,
		"a repetition of what may be empty",
	);
	assert.equal(
		matchesAll("^x-[^a-zx]", one("^x-y")),
		false,
		"a negated class of a range and a character in it",
	);
	assert.equal(matchesAll("^x-[^a-zx]", one("^x-!")), true);
	assert.equal(matchesAll("^\\w+$", one("^a_b$")), true);
	assert.equal(matchesAll("^x-[^a]", one("^x-b")), true, "a negated class");
	assert.equal(matchesAll("^x-[^a]", one("^x-a")), false);
	assert.equal(
		matchesAll("^[^\\u{10FFFE}]", one("^\\u{10FFFF}")),
		true,
		"a negated class has the last code point",
	);
	assert.equal(matchesAll("^x-\\D", one("^x-a")), true);
	assert.equal(
		matchesAll("^x-[^\\S\\r\\n]", one("^x- ")),
		true,
		"a negated class of a negated class escape: white space but line breaks",
	);
	assert.equal(matchesAll("^x-[^\\S\\r\\n]", one("^x-a")), false);
	assert.equal(matchesAll("^x-[\\d\\-]", one("^x-1")), true);
	assert.equal(matchesAll("^x-[0-9]", one("^x-1")), true);
	assert.equal(matchesAll("^x\\.y$", one("^x\\.y$")), true, "an escape");
	assert.equal(matchesAll("x$", one("^ax$")), true, "anywhere");
	assert.equal(matchesAll("x$", one("^ax")), false);
	assert.equal(matchesAll("^a|b$", one("^a")), true);
	assert.equal(matchesAll("^(?=x)", one("^x")), false, "a lookahead");
	assert.equal(matchesAll("\\bx", one("^x")), false, "a word boundary");
	assert.equal(matchesAll("^(a$)", one("^a")), false, "$ in a group");
	assert.equal(matchesAll("a$b", one("^a")), false, "$ before the end");
	assert.equal(matchesAll("a^", one("^a")), false, "^ after the start");
	assert.equal(matchesAll("^(a", one("^a")), false, "not a pattern");
	assert.equal(
		matchesAll("^[a-z]{1,6000}$", one("^a")),
		false,
		"more states than read",
	);
	assert.equal(
		matchesAll("^a|^b{5000}", one("^a")),
		false,
		"more states than read, though it matches them all",
	);
	assert.equal(
		matchesAll("^x|a[\\s\\S]{13}", one("^x$")),
		true,
		"the pairs read are those of the template's strings, however many the pattern's are",
	);
	assert.equal(
		matchesAll("^(?:[\\s\\S]*a[\\s\\S]{13}|x)", one("^x")),
		false,
		"more pairs of states than read, though it matches them all",
	);
});

test("a template type admits the literals next to it by its own segments, one meet gives too", () => {
	const [, xy] = meet(one("^x-"), one("-y$")) as Template[];
	const t = (xy as Template).key;
	assert.equal((t as { text: string }).text, "`x-${string}-y`");
	assert.deepEqual(inter([t, lit('"x-a-y"')]), lit('"x-a-y"'));
	assert.equal(inter([t, lit('"x-a"')]), NEVER, "x-a is no string of it");
	assert.equal(inter([lit('"x-y"'), t]), NEVER, "nor x-y");
});

test("template types keep their segments", () => {
	assert.deepEqual(patternType("^a"), {
		kind: "template",
		text: "`a${string}`",
		seq: [{ set: ["a"] }, { any: true }],
	});
});
