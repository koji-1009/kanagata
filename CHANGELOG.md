# Changelog

## [Unreleased]

### Fixed

- Client: throw a TypeError for a truncated multipart response instead of looping until out of memory ([#161](https://github.com/koji-1009/kanagata/pull/161))
- Client: throw a TypeError for a multipart part without a blank line after its headers instead of returning a wrong value ([#161](https://github.com/koji-1009/kanagata/pull/161))

## [1.0.0] - 2026-12-14

Initial release.

[Unreleased]: https://github.com/koji-1009/kanagata/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/koji-1009/kanagata/releases/tag/v1.0.0
