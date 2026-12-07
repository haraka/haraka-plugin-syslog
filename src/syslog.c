#define NAPI_VERSION 8
#include <node_api.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <syslog.h>

#define CHECK(env, call)                                                       \
  do {                                                                         \
    if ((call) != napi_ok) {                                                   \
      napi_throw_error((env), NULL, #call " failed");                          \
      return NULL;                                                             \
    }                                                                          \
  } while (0)

/*
 * syslog(3) blocks when the daemon's socket buffer is full, so a writer
 * thread makes the calls. openlog and closelog share its queue: that keeps
 * every call in order, and only the writer touches the ident openlog(3)
 * keeps a pointer to.
 */
enum op { OP_OPEN, OP_LOG, OP_CLOSE };

struct entry {
  struct entry *next;
  enum op op;
  int a; /* OPEN: option, LOG: priority */
  int b; /* OPEN: facility */
  char *text; /* OPEN: ident, LOG: message */
};

/* lines held while the daemon is stalled; newer ones are dropped */
#define MAX_QUEUED 10000

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t ready = PTHREAD_COND_INITIALIZER;
static struct entry *head = NULL, *tail = NULL;
static size_t queued = 0;
static int writer_started = 0;

static void *writer(void *arg) {
  (void)arg;
  char *ident = NULL;
  for (;;) {
    pthread_mutex_lock(&lock);
    while (!head) pthread_cond_wait(&ready, &lock);
    struct entry *e = head;
    head = e->next;
    if (!head) tail = NULL;
    queued--;
    pthread_mutex_unlock(&lock);

    switch (e->op) {
      case OP_OPEN:
        closelog();
        free(ident);
        ident = e->text;
        openlog(ident, e->a, e->b);
        break;
      case OP_LOG:
        syslog(e->a, "%s", e->text);
        free(e->text);
        break;
      case OP_CLOSE:
        closelog();
        free(ident);
        ident = NULL;
        break;
    }
    free(e);
  }
  return NULL;
}

/* At exit, write what the writer thread hasn't reached yet. */
static void drain(void) {
  pthread_mutex_lock(&lock);
  struct entry *e = head;
  head = tail = NULL;
  queued = 0;
  pthread_mutex_unlock(&lock);
  while (e) {
    struct entry *next = e->next;
    /* the process is exiting, so an ident handed to openlog(3) stays */
    if (e->op == OP_OPEN) openlog(e->text, e->a, e->b);
    if (e->op == OP_LOG) syslog(e->a, "%s", e->text);
    if (e->op == OP_CLOSE) closelog();
    e = next;
  }
}

/* Takes ownership of text. Returns 0 and throws on failure. */
static int enqueue(napi_env env, enum op op, int a, int b, char *text) {
  struct entry *e = malloc(sizeof(*e));
  if (!e) {
    free(text);
    napi_throw_error(env, NULL, "out of memory");
    return 0;
  }
  e->next = NULL;
  e->op = op;
  e->a = a;
  e->b = b;
  e->text = text;

  pthread_mutex_lock(&lock);
  if (!writer_started) {
    pthread_t thread;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    if (pthread_create(&thread, &attr, writer, NULL) != 0) {
      pthread_attr_destroy(&attr);
      pthread_mutex_unlock(&lock);
      free(text);
      free(e);
      napi_throw_error(env, NULL, "could not start the syslog writer");
      return 0;
    }
    pthread_attr_destroy(&attr);
    atexit(drain);
    writer_started = 1;
  }
  /* control entries always queue, so a reopen is never lost */
  if (op == OP_LOG && queued >= MAX_QUEUED) {
    pthread_mutex_unlock(&lock);
    free(text);
    free(e);
    return 1;
  }
  if (tail) {
    tail->next = e;
  } else {
    head = e;
  }
  tail = e;
  queued++;
  pthread_cond_signal(&ready);
  pthread_mutex_unlock(&lock);
  return 1;
}

/* The caller frees the returned string. */
static char *get_string(napi_env env, napi_value value) {
  size_t length;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok) {
    napi_throw_type_error(env, NULL, "expected a string");
    return NULL;
  }
  char *str = malloc(length + 1);
  if (!str) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  napi_get_value_string_utf8(env, value, str, length + 1, &length);
  return str;
}

static int get_args(napi_env env, napi_callback_info info, size_t want,
                    napi_value *argv) {
  size_t argc = want;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) {
    return 0;
  }
  if (argc < want) {
    napi_throw_type_error(env, NULL, "missing arguments");
    return 0;
  }
  return 1;
}

static int get_int(napi_env env, napi_value value, int32_t *out) {
  if (napi_get_value_int32(env, value, out) != napi_ok) {
    napi_throw_type_error(env, NULL, "expected a number");
    return 0;
  }
  return 1;
}

static napi_value js_openlog(napi_env env, napi_callback_info info) {
  napi_value argv[3];
  int32_t option, facility;
  if (!get_args(env, info, 3, argv)) return NULL;
  if (!get_int(env, argv[1], &option)) return NULL;
  if (!get_int(env, argv[2], &facility)) return NULL;
  char *ident = get_string(env, argv[0]);
  if (!ident) return NULL;
  enqueue(env, OP_OPEN, option, facility, ident);
  return NULL;
}

static napi_value js_syslog(napi_env env, napi_callback_info info) {
  napi_value argv[2];
  int32_t priority;
  if (!get_args(env, info, 2, argv)) return NULL;
  if (!get_int(env, argv[0], &priority)) return NULL;
  char *message = get_string(env, argv[1]);
  if (!message) return NULL;
  enqueue(env, OP_LOG, priority, 0, message);
  return NULL;
}

static napi_value js_closelog(napi_env env, napi_callback_info info) {
  (void)info;
  enqueue(env, OP_CLOSE, 0, 0, NULL);
  return NULL;
}

static int set_int(napi_env env, napi_value obj, const char *name, int value) {
  napi_value v;
  return napi_create_int32(env, value, &v) == napi_ok &&
         napi_set_named_property(env, obj, name, v) == napi_ok;
}

#define SET(obj, N)                                                            \
  if (!set_int(env, obj, #N, N)) {                                             \
    napi_throw_error(env, NULL, "set " #N " failed");                          \
    return NULL;                                                               \
  }

static napi_value facilities(napi_env env) {
  napi_value obj;
  CHECK(env, napi_create_object(env, &obj));
  SET(obj, LOG_KERN)
  SET(obj, LOG_USER)
  SET(obj, LOG_MAIL)
  SET(obj, LOG_DAEMON)
  SET(obj, LOG_AUTH)
  SET(obj, LOG_SYSLOG)
  SET(obj, LOG_LPR)
  SET(obj, LOG_NEWS)
  SET(obj, LOG_UUCP)
  SET(obj, LOG_CRON)
#ifdef LOG_AUTHPRIV
  SET(obj, LOG_AUTHPRIV)
#endif
#ifdef LOG_FTP
  SET(obj, LOG_FTP)
#endif
  SET(obj, LOG_LOCAL0)
  SET(obj, LOG_LOCAL1)
  SET(obj, LOG_LOCAL2)
  SET(obj, LOG_LOCAL3)
  SET(obj, LOG_LOCAL4)
  SET(obj, LOG_LOCAL5)
  SET(obj, LOG_LOCAL6)
  SET(obj, LOG_LOCAL7)
  return obj;
}

static napi_value options(napi_env env) {
  napi_value obj;
  CHECK(env, napi_create_object(env, &obj));
  SET(obj, LOG_PID)
  SET(obj, LOG_CONS)
  SET(obj, LOG_ODELAY)
  SET(obj, LOG_NDELAY)
  SET(obj, LOG_NOWAIT)
  return obj;
}

static napi_value levels(napi_env env) {
  napi_value obj;
  CHECK(env, napi_create_object(env, &obj));
  SET(obj, LOG_EMERG)
  SET(obj, LOG_ALERT)
  SET(obj, LOG_CRIT)
  SET(obj, LOG_ERR)
  SET(obj, LOG_WARNING)
  SET(obj, LOG_NOTICE)
  SET(obj, LOG_INFO)
  SET(obj, LOG_DEBUG)
  return obj;
}

static int set_fn(napi_env env, napi_value exports, const char *name,
                  napi_callback cb) {
  napi_value fn;
  return napi_create_function(env, name, NAPI_AUTO_LENGTH, cb, NULL, &fn) ==
             napi_ok &&
         napi_set_named_property(env, exports, name, fn) == napi_ok;
}

NAPI_MODULE_INIT() {
  napi_value obj;
  if (!set_fn(env, exports, "openlog", js_openlog) ||
      !set_fn(env, exports, "syslog", js_syslog) ||
      !set_fn(env, exports, "closelog", js_closelog)) {
    napi_throw_error(env, NULL, "export failed");
    return NULL;
  }
  if (!(obj = facilities(env))) return NULL;
  CHECK(env, napi_set_named_property(env, exports, "facility", obj));
  if (!(obj = options(env))) return NULL;
  CHECK(env, napi_set_named_property(env, exports, "option", obj));
  if (!(obj = levels(env))) return NULL;
  CHECK(env, napi_set_named_property(env, exports, "level", obj));
  return exports;
}
