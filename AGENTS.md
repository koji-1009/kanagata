# AGENTS.md

How to change kanagata without breaking README.md and `docs/`, which are the user-facing contract.

## Scope

kanagata makes two things from an OpenAPI 3.0 / 3.1 / 3.2 document, and only these:

- `kanagata generate`: one `.d.ts` of TypeScript types.
- `kanagata/client` (`src/client.ts`, through `src/client-entry.ts`): one function over `fetch`, typed by those types; `kanagata init` copies it into a project.

Do not add what README lists under "Not supported"; point to it when asked.
The only runtime dependency is `yaml`, used only by the CLI. `src/client.ts` imports nothing, so an app bundles only the client (`tests/package.test.ts`).
The exports of `src/index.ts` and `src/client-entry.ts` (`kanagata/client`) are public API under semver; `src/client.ts` also exports, marked `@internal`, what the generator shares with it.

## Layout

- `src/` is the whole library, compiled one to one into `dist/` by `tsconfig.build.json`; every `bin` and `exports` entry is a file there. The package ships `dist/` and `src/client.ts` (for `init`).
- `tests/`, `scripts/` and `docs/` are never published; README links to `docs/`, which npm resolves to the repository.
- `dist/` and `.real-specs/` are generated and ignored by git.

| Config                             | Checks                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `tsconfig.json`                    | `src/` and tests as Node runs them; needs no build, so `pnpm test` works on a clean clone                        |
| `tsconfig.build.json`              | compiles `src/` into `dist/`                                                                                     |
| `tests/ts/tsconfig.json`           | the client and expected declarations, as a strict browser library, with and without `exactOptionalPropertyTypes` |
| `scripts/real-specs.tsconfig.json` | the `test:real` output, and a call through the built `kanagata/client`                                           |
| `vitest.config.ts`                 | the tests, at 100% coverage of `src/` (lines, functions, and both sides of every branch)                         |

## Commands

```sh
pnpm install    # Node from .node-version (26; engines and CI also cover 24); pnpm from packageManager
pnpm test       # typecheck, Biome, tests at 100% coverage, client type tests
pnpm format     # Biome format and safe fixes
pnpm test:real  # GitHub, Stripe, OpenAI, Discord, Petstore at pinned commits: generate (JSON = YAML), tsc, built client
pnpm build      # dist/
```

`pnpm test` must pass before a change is done. When the generator changes, also run `pnpm test:real` and `diff -r` `.real-specs/out` against a copy from before: GitHub, Stripe, OpenAI and Discord output stays byte-identical unless the change means to alter it.

## Map

| Path                                         | Role                                                                                                                                                                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                               | `generate`: parse, convert both views, name, render                                                                                                                                             |
| `src/converted.ts`                           | the components once converted: cycles TypeScript rejects, references' kinds, keys a JSON object must have (`presentKeys`), views that differ                                                    |
| `src/json.ts`                                | JSON parser keeping key order and number notation, rejecting repeated keys; JSON Pointer helpers                                                                                                |
| `src/yaml.ts`                                | YAML 1.2 → the same values (via `yaml`)                                                                                                                                                         |
| `src/ctx.ts`                                 | `Ctx`: the parts below, options, conversion state (view, position), the schemas in a schema converted (`schema`, `membersIn`, given schema.ts's `schema`); `Reader`: Ctx less state and `diags` |
| `src/version.ts`                             | `Version`: what the OpenAPI version says a schema is                                                                                                                                            |
| `src/schema-object.ts`                       | `SchemaObjects`: Schema Objects as the version defines them (3.0 without the keywords it does not define)                                                                                       |
| `src/documents.ts`                           | `Documents`: the documents read, their `$id`s and anchors; what a `$ref` reaches from a base URI                                                                                                |
| `src/ids.ts`                                 | the schema resources (`$id`) and anchors of a document, by absolute URI                                                                                                                         |
| `src/uri.ts`                                 | URI references: whether a string is one, percent-encoding, a document's base URI (`$self`)                                                                                                      |
| `src/resolver.ts`                            | `Resolver`: base URI and dynamic scope; `$ref` / `$dynamicRef` look-through from there                                                                                                          |
| `src/components.ts`                          | `Components`: component keys, aliases (a component that is only a `$ref`), schemas hoisted from other files; the schema a key names                                                             |
| `src/diag.ts`                                | `DiagError`; `Diagnostics`: the warnings and notes a conversion raises                                                                                                                          |
| `src/vocab.ts`                               | the schema keywords kanagata reads, each classified once; the lists readers ask for derive from it                                                                                              |
| `src/schema.ts`                              | JSON Schema → `Ty`: the entry point; the modules below convert the schemas in a schema through `Ctx`, and none imports it                                                                       |
| `src/parts.ts`                               | the parts of a schema, one for each group of keywords, intersected                                                                                                                              |
| `src/own.ts`                                 | the type a schema's own type keywords give: `type`, or the kinds its other keywords are of                                                                                                      |
| `src/reference.ts`                           | `$ref` / `$dynamicRef` → `Ty`: a named type, or the target written out                                                                                                                          |
| `src/unconverted.ts`                         | the `$ref`s of schemas read but not converted, resolved                                                                                                                                         |
| `src/lazy.ts`                                | values read when first asked for (`once`), and where they are read now (`later`)                                                                                                                |
| `src/array.ts`                               | array types: items, counts, `contains`; the arrays of components where arrays meet                                                                                                              |
| `src/rejected.ts`                            | the literals a schema's keywords reject and its `not: { enum }` leaves out, taken out of its type                                                                                               |
| `src/binary.ts`                              | where a schema says bytes: a binary string as a body or a part                                                                                                                                  |
| `src/jsdoc.ts`                               | JSDoc text from `description` and `deprecated`; properties with their JSDoc                                                                                                                     |
| `src/kinds.ts`                               | which kinds of value a schema is, the values of a kind its keywords say                                                                                                                         |
| `src/passing.ts`                             | how values of other kinds pass a member that constrains some kinds only                                                                                                                         |
| `src/object.ts`                              | object types: properties, index signatures, the object keyed by `propertyNames`                                                                                                                 |
| `src/object-draft.ts`                        | `Draft`: an object type being built, its properties so far, the value of a key without a property schema                                                                                        |
| `src/signatures.ts`                          | index signatures: `patternProperties` patterns sorted by what says their keys, the type of each signature                                                                                       |
| `src/keyed-object.ts`                        | the object type `propertyNames` keys by the strings it admits                                                                                                                                   |
| `src/counted.ts`                             | `minProperties` / `maxProperties`: the properties of a closed object counted                                                                                                                    |
| `src/property-names.ts`                      | `propertyNames`: the keys it admits, as a type of keys; what else it says that TypeScript can                                                                                                   |
| `src/key-types.ts`                           | types of keys: their members, the keys they name, whether a key is admitted; the keys a `propertyNames` leaves out                                                                              |
| `src/keys.ts`                                | the keys schemas name, require or close; the keys a view leaves out (readOnly / writeOnly)                                                                                                      |
| `src/not.ts`                                 | `not` and `if`: the values a schema leaves out, where TypeScript can say them                                                                                                                   |
| `src/accepts.ts`                             | whether a schema admits a JSON value, where its keywords decide; the values a schema lists                                                                                                      |
| `src/oneof.ts`                               | `oneOf`: what each member leaves out of what another admits                                                                                                                                     |
| `src/evaluated.ts`                           | what the schemas beside `unevaluated*` evaluate, and the cases of what evaluates the items; what a schema's conversion reads (`Reading`)                                                        |
| `src/unevaluated.ts`                         | `unevaluatedProperties` / `unevaluatedItems`: their types, from what evaluated.ts reads                                                                                                         |
| `src/contained.ts`                           | the items a `contains` matches beside `unevaluatedItems: false`, and how many                                                                                                                   |
| `src/number.ts`                              | numbers read exactly: bounds, `multipleOf`, count keywords; literals against a schema's own keywords                                                                                            |
| `src/operation.ts`                           | paths, webhooks and operations → `Ty`                                                                                                                                                           |
| `src/media.ts`                               | `content` of bodies and responses, parameter and header types, response headers → `Ty`                                                                                                          |
| `src/style.ts`                               | the styles parameters and form fields are serialized in; multipart fields' and parts' content types                                                                                             |
| `src/fields.ts`                              | OpenAPI fields read as their kind or a located error                                                                                                                                            |
| `src/ty.ts`                                  | the type IR: its forms, the kinds of value (`ValueKind`), the types every stage builds, size limits, what a type's structure says                                                               |
| `src/algebra.ts`                             | `union` and `inter`, normalized: an intersection's sets of values narrowed by kinds, its unions by the other members' kinds                                                                     |
| `src/distinct.ts`                            | the distinct members of a union or intersection: types TypeScript reads as one are one                                                                                                          |
| `src/value-kinds.ts`                         | the kinds of JSON value a type admits                                                                                                                                                           |
| `src/literal.ts`                             | JSON values as types: a value's exact type, keys equal for equal values                                                                                                                         |
| `src/ref-kinds.ts`                           | references with the kinds of their components, and the intersections around them built again                                                                                                    |
| `src/template.ts`                            | `pattern` → template literal types, where they say its strings exactly; template intersections                                                                                                  |
| `src/regex.ts`                               | `pattern` read: its characters, sequences, alternatives and repetitions; patterns compiled once                                                                                                 |
| `src/chars.ts`                               | sets of characters as a pattern reads them: ranges, class escapes, `.`                                                                                                                          |
| `src/lang.ts`                                | the strings a pattern read matches, as sequences of segments: exactly, or with more                                                                                                             |
| `src/machine.ts`                             | machines over characters: whether a pattern matches every string of a template                                                                                                                  |
| `src/emit.ts`, `src/ident.ts`                | printing TypeScript; names and quoting                                                                                                                                                          |
| `src/spell.ts`                               | short spellings the printer writes: integer ranges, rows of equal items, lengths; the helper types                                                                                              |
| `src/eager.ts`                               | what TypeScript resolves as it resolves a declared type: references outside object types, the types they reach                                                                                  |
| `src/cli.ts`, `src/node-io.ts`, `src/bin.ts` | CLI over an injected `Io`; the real `Io`; exit codes                                                                                                                                            |
| `src/error.ts`                               | `GenerateError`, the one error generation throws: its `kind` (`json`, `yaml`, `input`) and located message                                                                                      |
| `src/client.ts`                              | the runtime client; the generator imports its media type rules and `METHODS` so types and runtime agree                                                                                         |
| `src/client-entry.ts`                        | `kanagata/client`: the client's exports but the internal ones                                                                                                                                   |
| `tests/spec/<name>/`                         | the specification: hand-written `input.json` / `input.yaml` → `expected.d.ts`, `expected.warn`                                                                                                  |
| `tests/errors/<name>/`                       | inputs the CLI rejects: `expected.err`, `expected.code`                                                                                                                                         |
| `tests/unit/imports.test.ts`                 | the modules of `src/` import one another one way: no import cycle, types included                                                                                                               |
| `tests/unit/`                                | what spec cases cannot show: `generate`, `ty`, patterns, JSON syntax errors                                                                                                                     |
| `tests/ts/`                                  | client: `runtime.test.ts`, `types.test.ts` (checked by `tsc -p tests/ts`)                                                                                                                       |
| `tests/package.test.ts`                      | what is published: build mapping, entry points, files, the client's imports                                                                                                                     |
| `scripts/`                                   | real-spec checks                                                                                                                                                                                |

## Rules

1. **Test first.** Reproduce with a failing spec case, error case or unit test before touching `src/`.
2. **Expectations are written by hand.** Check every line of `expected.d.ts` against JSON Schema semantics; when output and expectation differ, either may be wrong.
3. **Types follow what the schema accepts**, as closely as TypeScript allows, never what another generator prints.
4. **100% coverage with behaviour tests.** Remove a branch no input reaches instead of testing it artificially.
5. **Real documents only.** Write code for documents as APIs publish them, not for pathological inputs. Show a pattern in a real document before calling it a defect. Unsupported or malformed input that real documents have is a located error (exit code 2) or a warning.
6. **README and `docs/` are the contract.** A user-observable change (output, warnings, CLI, client) updates them in the same change: the full rules in `docs/cli.md`, `docs/client.md` or `docs/types.md`, and README where its summary changes.
7. **Biome** formats and lints (`pnpm format`); a `biome-ignore` needs a reason that holds.
8. **Plain, not clever.** No guessing, no rescuing malformed schemas, no warnings for authors' mistakes. The specification's letter is the default; where documents broadly mean something else (`nullable` in 3.0), an option reads them that way and `docs/` states the convention.

## Commits

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/): `type(scope): description`, imperative, lower case, no period. Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`; scopes: `client`, `cli`, `yaml`, `ref`. A behaviour change goes in one commit with its tests and docs; a breaking change uses `!` and a `BREAKING CHANGE:` footer.
