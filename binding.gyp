{
  "targets": [
    {
      "target_name": "syslog",
      "sources": ["src/syslog.c"],
      "cflags": ["-Wall", "-Wextra", "-pthread"],
      "ldflags": ["-pthread"],
      "xcode_settings": {
        "OTHER_CFLAGS": ["-Wall", "-Wextra"]
      }
    }
  ]
}
