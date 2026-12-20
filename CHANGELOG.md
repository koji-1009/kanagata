# Changelog

All notable changes to kanagata are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Client: throw a TypeError for a truncated multipart response instead of looping until out of memory ([#161](https://github.com/koji-1009/kanagata/pull/161))
- Client: throw a TypeError for a multipart part without a blank line after its headers instead of returning a wrong value ([#161](https://github.com/koji-1009/kanagata/pull/161))

## [1.0.0] - 2026-12-14

Initial release.

[Unreleased]: https://github.com/koji-1009/kanagata/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/koji-1009/kanagata/releases/tag/v1.0.0
