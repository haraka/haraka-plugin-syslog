# haraka-plugin-syslog

[![Test][ci-img]][ci-url] [![Cover][cov-img]][cov-url] [![Qlty][qlty-img]][qlty-url]

Adds syslog support to Haraka. Most log levels in haraka already map to valid
levels in syslog. Additional log levels in haraka fall under the DEBUG syslog
level.

# Install

The `local` transport logs through the platform's syslog(3), using a small native addon. The package ships it prebuilt for Linux (x64 and arm64 with glibc, x64 with musl), so Linux needs no compiler.

Elsewhere, macOS included, the addon compiles when the plugin installs, with node-gyp and a C toolchain. npm 12 and newer skip install scripts until the project approves them. In the directory of your Haraka install's package.json:

```sh
npm install haraka-plugin-syslog
npm install-scripts approve haraka-plugin-syslog
npm rebuild haraka-plugin-syslog
```

`approve` adds the installed version to `allowScripts` in package.json, so later installs of that version build it.

macOS has no prebuilt addon because `log show` displays the lines a downloaded addon logs as `<compose failure>`, while it reads those from an addon compiled on the Mac.

Where the addon can't be built (Windows, or no compiler), set `transport=udp` or `tcp` to send to a syslog server instead.

# Enable

add syslog to config/plugins, near the top of the file.

## Configuration

`config/syslog.ini` is the configuration file for the syslog plugin.
In it you can find ways to customize the syslog service name, set the
logging facility, and set any syslog options you wish. For example:

```
[general]
name=SomeOtherName
```

Sane defaults are chosen for you.

- syslog.general.name (default: haraka)

  The service name to show up in the logs.

- syslog.general.facility (default: MAIL)

  The syslog logging facility to use. MAIL makes the most sense, but some
  default syslog configs may try to do something special with this log level.
  FreeBSD and OSX, for example, does not log all messages sent to this log
  level to the same file.
  Valid options are the platform's syslog facilities, such as:
  MAIL
  KERN
  USER
  DAEMON
  AUTH
  AUTHPRIV
  CRON
  FTP
  SYSLOG
  LPR
  NEWS
  UUCP
  LOCAL0 ... LOCAL7

  An unknown facility logs an error and uses MAIL.

- syslog.general.transport (default: local)

  - local: the platform's syslog(3), via the native addon. A writer thread
    makes the calls, so a stalled syslog daemon can't block Haraka; it
    holds up to 10000 lines, then drops new ones.
  - udp: send to the syslog server in `[network]` (RFC 5426)
  - tcp: send to the syslog server in `[network]`, framed by octet count
    (RFC 6587). It reconnects with backoff, and drops lines while the
    server isn't reading.

  udp and tcp hold up to 1000 lines until the server's address resolves
  or a connection is up. A udp datagram is cut to 8192 bytes. udp resolves
  the host once, and again only when a setting above changes.

- syslog.network.host (default: 127.0.0.1)
- syslog.network.port (default: 514)
- syslog.network.format (default: rfc5424)

  The message format for udp and tcp: `rfc5424` or the older BSD `rfc3164`.

- syslog.general.pid (default: 1)

  Option to put the PID in the log message.

The odelay, ndelay, cons and nowait options apply to the local transport.

- syslog.general.odelay (default: 1)

  Option to open the connection on the first log message.

- syslog.general.ndelay (default: 0)

  Option to open the connection immediately.

- syslog.general.cons (default: 0)

  Option to write directly to system console if there is an error
  while sending to system logger.

- syslog.general.nowait (default: 0)

  Don't wait for child processes that may have been created while
  logging the message.

- syslog.general.always_ok (default: false)

  If false, then this plugin will return with just next() allowing other
  plugins that have registered for the log hook to run. To speed things up,
  if no other log hooks need to run (daemon), then one can make this true.
  This will case the plugin to always call next(OK).

<!-- leave these buried at the bottom of the document -->

[ci-img]: https://github.com/haraka/haraka-plugin-syslog/actions/workflows/ci.yml/badge.svg
[ci-url]: https://github.com/haraka/haraka-plugin-syslog/actions/workflows/ci.yml
[cov-img]: https://codecov.io/github/haraka/haraka-plugin-syslog/coverage.svg
[cov-url]: https://codecov.io/github/haraka/haraka-plugin-syslog
[qlty-img]: https://qlty.sh/gh/haraka/projects/haraka-plugin-syslog/maintainability.svg
[qlty-url]: https://qlty.sh/gh/haraka/projects/haraka-plugin-syslog
