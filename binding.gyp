{
  "targets": [
    {
      "target_name": "syslog",
      "sources": ["src/syslog.c"],
      "cflags": ["-Wall", "-Wextra"],
      "xcode_settings": {
        "OTHER_CFLAGS": ["-Wall", "-Wextra"]
      }
    }
  ]
}
