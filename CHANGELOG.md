# Changelog

All notable changes to kanagata are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- `kanagata/client`: a multipart response that ends before its closing boundary is a TypeError, as documented; one cut at a delimiter looped until the process ran out of memory, and one without any delimiter was read as no parts. A part whose headers do not end in a blank line is a TypeError too, where it was read as a wrong value. A client copied by `kanagata init` has the fix once it is copied again. ([#161](https://github.com/koji-1009/kanagata/pull/161))

## [1.0.0] - 2026-12-14

Initial release.

[Unreleased]: https://github.com/koji-1009/kanagata/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/koji-1009/kanagata/releases/tag/v1.0.0
