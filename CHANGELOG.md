# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/).

### Unreleased

### [2.1.1] - 2026-12-06

- fix: no macOS prebuilds; log show can't read them

### [2.1.0] - 2026-12-06

- feat: udp and tcp transports
- feat: prebuilt addon for Linux and macOS
- change: own Node-API addon replaces modern-syslog
- change: syslog(3) runs on a writer thread
- fix: reopen with a shorter name kept the old tail
- doc(README): install and transport settings
- ci: test on Windows

### [2.0.0] - 2026-12-06

- change: ESM, requires Node 24; .d.ts from JSDoc
- fix: an unknown facility logs an error and uses MAIL
- fix: a numeric facility no longer stops the plugin loading
- fix: a log entry without a level logs at DEBUG
- doc(README): list AUTHPRIV, CRON and FTP facilities
- doc(README): approving modern-syslog's build under npm 12
- dep: @haraka/constants 2, @haraka/utils 3, nan 2.30
- ci: pass secrets to the prettier workflow

### [1.1.2] - 2026-06-04

- refactor: use `haraka-utils` sanitize()
- test: refactored against test-fixtures 1.7.0 (#32)

### [1.1.1] - 2026-05-20

- fix: sanitize log entries to prevent log injection
- fix: init syslog anew after syslog.ini change

### [1.1.0] - 2026-05-15

- dep(nan): added, permits modern-syslog to compile
- test: runner is now node:test
- test: remove unnecessary done callbacks #29

### [1.0.7] - 2025-01-30

- style(prettier)
- doc(CONTRIBUTORS): added
- deps: bump versions to latest
- dep(eslint): upgraded to v9
- doc: mv Changes.md -> CHANGELOG.md

### [1.0.6] - 2023-12-12

- ci(publish): only when package.json modified

### [1.0.5] - 2022-06-05

- ci: replace appveyor & travis with GitHub actions
- ci: add GHA shared workflows
- lint: prefer-template
- test: replace nodeunit with mocha

### [1.0.4] - 2017-09-05

- drop node 4.x testing.

### 1.0.3 - 2017-08-06

- corrected config path to always_ok setting

### 1.0.2 - 2017-07-30

- declare booleans in config.get
- simplify a bunch of the follow-on code
- refactor away 5x redundancy
- remove Mooney-isms from nodeunit and use npm version

### 1.0.1 - 2017-06-13

- Require higher haraka-constants so constants.OK is set properly

### 1.0.0 - 2016-11-09

- import from haraka/Haraka

[1.0.3]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v1.0.3
[1.0.4]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v1.0.4
[1.0.5]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/1.0.5
[1.0.6]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v1.0.6
[1.0.7]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v1.0.7
[1.1.0]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v1.1.0
[1.1.1]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v1.1.1
[1.1.2]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v1.1.2
[2.0.0]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v2.0.0
[2.1.0]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v2.1.0
[2.1.1]: https://github.com/haraka/haraka-plugin-syslog/releases/tag/v2.1.1
