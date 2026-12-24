/*
 * sim_profiler.c — Ultra-low-overhead live telemetry daemon for iOS Simulator.
 *
 * Uses macOS kernel libproc + Mach APIs directly (zero subprocess spawning,
 * <0.5ms per tick, ~0.2% CPU) to stream real-time CPU, Physical Footprint
 * (exact Xcode Memory Gauge), Disk I/O, Energy Wakeups, and Live Thread
 * breakdowns (including React Native / Hermes JS threads) for any booted
 * iOS Simulator.
 *
 * Usage:
 *   sim-profiler --udid <SIM_UDID> [--pid <TARGET_PID>] [--interval <MS>]
 *
 * Live stdin commands:
 *   PID=<pid>   (0 = auto-focus user app)
 */

#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <mach/mach.h>
#include <mach/mach_host.h>
#include <mach/mach_time.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc_info.h>
#include <sys/resource.h>
#include <sys/sysctl.h>
#include <sys/time.h>
#include <unistd.h>

#define MAX_TRACKED_PROCS 512
#define MAX_TRACKED_THREADS 256

typedef struct {
  pid_t pid;
  uint64_t cpu_ns;
  uint64_t disk_read;
  uint64_t disk_write;
  uint64_t wakeups;
  uint64_t ts_ns;
} ProcPrev;

typedef struct {
  uint64_t tid;
  uint64_t cpu_ns;
} ThreadPrev;

static volatile sig_atomic_t g_stop = 0;
static mach_timebase_info_data_t g_tb = {1, 1};

static ProcPrev g_proc_prev[MAX_TRACKED_PROCS];
static int g_proc_prev_count = 0;

static ThreadPrev g_thr_prev[MAX_TRACKED_THREADS];
static int g_thr_prev_count = 0;
static pid_t g_thr_prev_pid = 0;

static void on_sig(int sig) {
  (void)sig;
  g_stop = 1;
}

static uint64_t now_monotonic_ns(void) {
  uint64_t t = mach_absolute_time();
  return (uint64_t)(((__uint128_t)t * g_tb.numer) / g_tb.denom);
}

static uint64_t mach_ticks_to_ns(uint64_t ticks) {
  return (uint64_t)(((__uint128_t)ticks * g_tb.numer) / g_tb.denom);
}

static uint64_t now_epoch_ms(void) {
  struct timeval tv;
  gettimeofday(&tv, NULL);
  return (uint64_t)tv.tv_sec * 1000ULL + (uint64_t)(tv.tv_usec / 1000);
}

static void json_escape_print(const char *s) {
  putchar('"');
  if (s) {
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
      switch (*p) {
        case '"': fputs("\\\"", stdout); break;
        case '\\': fputs("\\\\", stdout); break;
        case '\n': fputs("\\n", stdout); break;
        case '\r': fputs("\\r", stdout); break;
        case '\t': fputs("\\t", stdout); break;
        default:
          if (*p < 0x20) {
            printf("\\u%04x", *p);
          } else {
            putchar(*p);
          }
      }
    }
  }
  putchar('"');
}

static bool pid_args_contain(pid_t pid, const char *needle) {
  int mib[3] = {CTL_KERN, KERN_PROCARGS2, pid};
  char buf[8192];
  size_t len = sizeof(buf);
  if (sysctl(mib, 3, buf, &len, NULL, 0) != 0 || len < sizeof(int)) {
    return false;
  }
  size_t nlen = strlen(needle);
  if (nlen == 0 || len < nlen) return false;
  for (size_t i = sizeof(int); i + nlen <= len; i++) {
    if (memcmp(buf + i, needle, nlen) == 0) return true;
  }
  return false;
}

static pid_t find_launchd_sim(const char *udid) {
  int bytes = proc_listpids(PROC_ALL_PIDS, 0, NULL, 0);
  if (bytes <= 0) return -1;
  int cap = (bytes / (int)sizeof(pid_t)) + 64;
  pid_t *pids = (pid_t *)malloc((size_t)cap * sizeof(pid_t));
  if (!pids) return -1;
  int got = proc_listpids(PROC_ALL_PIDS, 0, pids, cap * (int)sizeof(pid_t));
  int count = got / (int)sizeof(pid_t);

  pid_t found = -1;
  char pathbuf[PROC_PIDPATHINFO_MAXSIZE];
  for (int i = 0; i < count; i++) {
    pid_t p = pids[i];
    if (p <= 1) continue;
    pathbuf[0] = '\0';
    if (proc_pidpath(p, pathbuf, sizeof(pathbuf)) <= 0) continue;
    const char *base = strrchr(pathbuf, '/');
    base = base ? base + 1 : pathbuf;
    if (strcmp(base, "launchd_sim") == 0) {
      if (pid_args_contain(p, udid)) {
        found = p;
        break;
      }
    }
  }
  free(pids);
  return found;
}

static ProcPrev *find_proc_prev(pid_t pid) {
  for (int i = 0; i < g_proc_prev_count; i++) {
    if (g_proc_prev[i].pid == pid) return &g_proc_prev[i];
  }
  return NULL;
}

static uint64_t find_thr_prev(uint64_t tid, bool *found) {
  for (int i = 0; i < g_thr_prev_count; i++) {
    if (g_thr_prev[i].tid == tid) {
      *found = true;
      return g_thr_prev[i].cpu_ns;
    }
  }
  *found = false;
  return 0;
}

static void get_host_mem(uint64_t *total_mb, uint64_t *used_mb) {
  *total_mb = 0;
  *used_mb = 0;
  uint64_t memsize = 0;
  size_t sz = sizeof(memsize);
  if (sysctlbyname("hw.memsize", &memsize, &sz, NULL, 0) == 0) {
    *total_mb = memsize / (1024ULL * 1024ULL);
  }
  vm_size_t page_size = 0;
  host_page_size(mach_host_self(), &page_size);
  vm_statistics64_data_t vmstat;
  mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
  if (host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)&vmstat, &count) == KERN_SUCCESS) {
    uint64_t used_pages =
        (uint64_t)vmstat.active_count + (uint64_t)vmstat.wire_count + (uint64_t)vmstat.compressor_page_count;
    *used_mb = (used_pages * (uint64_t)page_size) / (1024ULL * 1024ULL);
  }
}

static void poll_stdin_commands(pid_t *requested_pid) {
  static char linebuf[256];
  static size_t linelen = 0;
  char tmp[128];
  ssize_t n;
  while ((n = read(STDIN_FILENO, tmp, sizeof(tmp))) > 0) {
    for (ssize_t i = 0; i < n; i++) {
      if (tmp[i] == '\n' || linelen >= sizeof(linebuf) - 1) {
        linebuf[linelen] = '\0';
        if (strncmp(linebuf, "PID=", 4) == 0) {
          *requested_pid = (pid_t)atoi(linebuf + 4);
        }
        linelen = 0;
      } else if (tmp[i] != '\r') {
        linebuf[linelen++] = tmp[i];
      }
    }
  }
}

typedef struct {
  pid_t pid;
  char name[128];
  char exec_path[PROC_PIDPATHINFO_MAXSIZE];
  bool is_user_app;
  double cpu_pct;
  double footprint_mb;
  double rss_mb;
  double disk_read_kbps;
  double disk_write_kbps;
  double wakeups_per_sec;
  int threads;
  uint64_t pageins;
} ProcSample;

static int cmp_proc_sample(const void *a, const void *b) {
  const ProcSample *pa = (const ProcSample *)a;
  const ProcSample *pb = (const ProcSample *)b;
  if (pa->is_user_app != pb->is_user_app) return pa->is_user_app ? -1 : 1;
  if (pb->cpu_pct > pa->cpu_pct + 0.05) return 1;
  if (pa->cpu_pct > pb->cpu_pct + 0.05) return -1;
  if (pb->footprint_mb > pa->footprint_mb) return 1;
  if (pa->footprint_mb > pb->footprint_mb) return -1;
  return 0;
}

typedef struct {
  uint64_t tid;
  char name[64];
  char state[4];
  double cpu_pct;
} ThreadSample;

static int cmp_thread_sample(const void *a, const void *b) {
  const ThreadSample *ta = (const ThreadSample *)a;
  const ThreadSample *tb = (const ThreadSample *)b;
  if (tb->cpu_pct > ta->cpu_pct + 0.01) return 1;
  if (ta->cpu_pct > tb->cpu_pct + 0.01) return -1;
  return (ta->tid < tb->tid) ? -1 : (ta->tid > tb->tid ? 1 : 0);
}

int main(int argc, char **argv) {
  const char *udid = NULL;
  pid_t requested_pid = 0;
  int interval_ms = 1000;

  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--udid") == 0 && i + 1 < argc) {
      udid = argv[++i];
    } else if (strcmp(argv[i], "--pid") == 0 && i + 1 < argc) {
      requested_pid = (pid_t)atoi(argv[++i]);
    } else if (strcmp(argv[i], "--interval") == 0 && i + 1 < argc) {
      interval_ms = atoi(argv[++i]);
      if (interval_ms < 250) interval_ms = 250;
      if (interval_ms > 5000) interval_ms = 5000;
    }
  }

  if ((!udid || !*udid) && requested_pid <= 0) {
    fprintf(stderr, "Usage: sim-profiler --udid <SIM_UDID> [--pid <PID>] [--interval <MS>]\n");
    return 1;
  }

  mach_timebase_info(&g_tb);
  signal(SIGINT, on_sig);
  signal(SIGTERM, on_sig);
  signal(SIGPIPE, SIG_IGN);

  int fl = fcntl(STDIN_FILENO, F_GETFL, 0);
  if (fl >= 0) fcntl(STDIN_FILENO, F_SETFL, fl | O_NONBLOCK);

  int ncpu = (int)sysconf(_SC_NPROCESSORS_ONLN);
  if (ncpu < 1) ncpu = 1;

  pid_t launchd_pid = -1;
  ProcSample samples[MAX_TRACKED_PROCS];
  ProcPrev next_prev[MAX_TRACKED_PROCS];

  while (!g_stop) {
    poll_stdin_commands(&requested_pid);

    if (udid && *udid) {
      if (launchd_pid <= 1 || kill(launchd_pid, 0) != 0) {
        launchd_pid = find_launchd_sim(udid);
      }
    }

    uint64_t now_ns = now_monotonic_ns();
    uint64_t epoch_ms = now_epoch_ms();
    uint64_t host_total_mb = 0, host_used_mb = 0;
    get_host_mem(&host_total_mb, &host_used_mb);

    int scount = 0;
    int next_prev_count = 0;
    double sim_total_cpu = 0.0;
    double sim_total_footprint_mb = 0.0;
    double sim_total_disk_r = 0.0;
    double sim_total_disk_w = 0.0;
    double sim_total_wakeups = 0.0;

    pid_t children[MAX_TRACKED_PROCS];
    int ccount = 0;
    if (udid && *udid) {
      if (launchd_pid > 1) {
        int cbytes = proc_listchildpids(launchd_pid, children, sizeof(children));
        ccount = cbytes > 0 ? cbytes / (int)sizeof(pid_t) : 0;
        if (ccount > MAX_TRACKED_PROCS) ccount = MAX_TRACKED_PROCS;
      }
    } else if (requested_pid > 0) {
      children[0] = requested_pid;
      ccount = 1;
    }

    if (ccount > 0) {
      for (int i = 0; i < ccount; i++) {
        pid_t pid = children[i];
        if (pid <= 1) continue;

        struct proc_taskinfo ti;
        if (proc_pidinfo(pid, PROC_PIDTASKINFO, 0, &ti, sizeof(ti)) <= 0) continue;

        rusage_info_current ru;
        memset(&ru, 0, sizeof(ru));
        bool has_ru = (proc_pid_rusage(pid, RUSAGE_INFO_CURRENT, (rusage_info_t *)&ru) == 0);

        uint64_t cpu_ns = has_ru
            ? mach_ticks_to_ns(ru.ri_user_time + ru.ri_system_time)
            : mach_ticks_to_ns(ti.pti_total_user + ti.pti_total_system);
        uint64_t disk_r = has_ru ? ru.ri_diskio_bytesread : 0;
        uint64_t disk_w = has_ru ? ru.ri_diskio_byteswritten : 0;
        uint64_t wakes = has_ru ? (ru.ri_pkg_idle_wkups + ru.ri_interrupt_wkups) : 0;

        double cpu_pct = 0.0;
        double dr_kbps = 0.0;
        double dw_kbps = 0.0;
        double wake_ps = 0.0;

        ProcPrev *prev = find_proc_prev(pid);
        if (prev && now_ns > prev->ts_ns) {
          double dt_sec = (double)(now_ns - prev->ts_ns) / 1e9;
          if (dt_sec >= 0.05) {
            if (cpu_ns >= prev->cpu_ns) {
              cpu_pct = ((double)(cpu_ns - prev->cpu_ns) / (dt_sec * 1e9)) * 100.0;
            }
            if (disk_r >= prev->disk_read) {
              dr_kbps = ((double)(disk_r - prev->disk_read) / 1024.0) / dt_sec;
            }
            if (disk_w >= prev->disk_write) {
              dw_kbps = ((double)(disk_w - prev->disk_write) / 1024.0) / dt_sec;
            }
            if (wakes >= prev->wakeups) {
              wake_ps = (double)(wakes - prev->wakeups) / dt_sec;
            }
          }
        }

        if (next_prev_count < MAX_TRACKED_PROCS) {
          next_prev[next_prev_count++] = (ProcPrev){
              .pid = pid,
              .cpu_ns = cpu_ns,
              .disk_read = disk_r,
              .disk_write = disk_w,
              .wakeups = wakes,
              .ts_ns = now_ns,
          };
        }

        ProcSample *s = &samples[scount];
        memset(s, 0, sizeof(*s));
        s->pid = pid;
        if (proc_pidpath(pid, s->exec_path, sizeof(s->exec_path)) <= 0) {
          s->exec_path[0] = '\0';
        }
        const char *base = strrchr(s->exec_path, '/');
        base = base ? base + 1 : s->exec_path;
        if (*base) {
          snprintf(s->name, sizeof(s->name), "%s", base);
        } else {
          proc_name(pid, s->name, sizeof(s->name));
        }
        s->is_user_app = (strstr(s->exec_path, "/Containers/Bundle/Application/") != NULL);
        s->cpu_pct = cpu_pct;
        s->footprint_mb = has_ru ? (double)ru.ri_phys_footprint / (1024.0 * 1024.0)
                                 : (double)ti.pti_resident_size / (1024.0 * 1024.0);
        s->rss_mb = (double)ti.pti_resident_size / (1024.0 * 1024.0);
        s->disk_read_kbps = dr_kbps;
        s->disk_write_kbps = dw_kbps;
        s->wakeups_per_sec = wake_ps;
        s->threads = ti.pti_threadnum;
        s->pageins = (uint64_t)ti.pti_pageins;

        sim_total_cpu += cpu_pct;
        sim_total_footprint_mb += s->footprint_mb;
        sim_total_disk_r += dr_kbps;
        sim_total_disk_w += dw_kbps;
        sim_total_wakeups += wake_ps;
        scount++;
      }
    }

    memcpy(g_proc_prev, next_prev, (size_t)next_prev_count * sizeof(ProcPrev));
    g_proc_prev_count = next_prev_count;

    if (scount > 1) {
      qsort(samples, (size_t)scount, sizeof(ProcSample), cmp_proc_sample);
    }

    // Resolve target process (explicit PID > user app > SpringBoard > top process)
    const ProcSample *target = NULL;
    if (requested_pid > 0) {
      for (int i = 0; i < scount; i++) {
        if (samples[i].pid == requested_pid) {
          target = &samples[i];
          break;
        }
      }
    }
    if (!target) {
      for (int i = 0; i < scount; i++) {
        if (samples[i].is_user_app) {
          target = &samples[i];
          break;
        }
      }
    }
    if (!target) {
      for (int i = 0; i < scount; i++) {
        if (strcmp(samples[i].name, "SpringBoard") == 0) {
          target = &samples[i];
          break;
        }
      }
    }
    if (!target && scount > 0) {
      target = &samples[0];
    }

    // Enumerate live threads for focused target process
    ThreadSample tsamples[MAX_TRACKED_THREADS];
    int tcount = 0;
    if (target) {
      if (g_thr_prev_pid != target->pid) {
        g_thr_prev_count = 0;
        g_thr_prev_pid = target->pid;
      }
      uint64_t tids[MAX_TRACKED_THREADS];
      int tbytes = proc_pidinfo(target->pid, PROC_PIDLISTTHREADS, 0, tids, sizeof(tids));
      int ntid = tbytes > 0 ? tbytes / (int)sizeof(uint64_t) : 0;
      if (ntid > MAX_TRACKED_THREADS) ntid = MAX_TRACKED_THREADS;

      ThreadPrev next_thr[MAX_TRACKED_THREADS];
      int next_thr_count = 0;
      double dt_sec = (double)interval_ms / 1000.0;

      for (int i = 0; i < ntid; i++) {
        struct proc_threadinfo pti;
        if (proc_pidinfo(target->pid, PROC_PIDTHREADINFO, tids[i], &pti, sizeof(pti)) <= 0) continue;
        uint64_t t_cpu_ns = pti.pth_user_time + pti.pth_system_time;
        bool had = false;
        uint64_t prev_ns = find_thr_prev(tids[i], &had);
        double t_pct = 0.0;
        if (had && t_cpu_ns >= prev_ns && dt_sec > 0.05) {
          t_pct = ((double)(t_cpu_ns - prev_ns) / (dt_sec * 1e9)) * 100.0;
          if (t_pct > 100.0) t_pct = 100.0;
        }
        if (next_thr_count < MAX_TRACKED_THREADS) {
          next_thr[next_thr_count++] = (ThreadPrev){.tid = tids[i], .cpu_ns = t_cpu_ns};
        }
        ThreadSample *ts = &tsamples[tcount++];
        ts->tid = tids[i];
        if (pti.pth_name[0]) {
          snprintf(ts->name, sizeof(ts->name), "%s", pti.pth_name);
        } else if (i == 0) {
          snprintf(ts->name, sizeof(ts->name), "main-thread");
        } else {
          snprintf(ts->name, sizeof(ts->name), "thread-%llu", (unsigned long long)(tids[i] & 0xffff));
        }
        switch (pti.pth_run_state) {
          case TH_STATE_RUNNING: strcpy(ts->state, "R"); break;
          case TH_STATE_UNINTERRUPTIBLE: strcpy(ts->state, "D"); break;
          case TH_STATE_WAITING: strcpy(ts->state, "S"); break;
          case TH_STATE_STOPPED: strcpy(ts->state, "T"); break;
          default: strcpy(ts->state, "S"); break;
        }
        ts->cpu_pct = t_pct;
      }
      memcpy(g_thr_prev, next_thr, (size_t)next_thr_count * sizeof(ThreadPrev));
      g_thr_prev_count = next_thr_count;
      if (tcount > 1) {
        qsort(tsamples, (size_t)tcount, sizeof(ThreadSample), cmp_thread_sample);
      }
    }

    // Emit compact NDJSON line
    printf("{\"ts\":%llu,\"launchdPid\":%d,\"ncpu\":%d,\"hostMemTotalMB\":%llu,\"hostMemUsedMB\":%llu,",
           (unsigned long long)epoch_ms, (int)launchd_pid, ncpu,
           (unsigned long long)host_total_mb, (unsigned long long)host_used_mb);
    printf("\"simCpuPct\":%.1f,\"simFootprintMB\":%.1f,\"simDiskReadKBps\":%.1f,\"simDiskWriteKBps\":%.1f,\"simWakeupsPerSec\":%.1f,",
           sim_total_cpu, sim_total_footprint_mb, sim_total_disk_r, sim_total_disk_w, sim_total_wakeups);

    if (target) {
      printf("\"target\":{\"pid\":%d,\"name\":", (int)target->pid);
      json_escape_print(target->name);
      printf(",\"path\":");
      json_escape_print(target->exec_path);
      printf(",\"isUserApp\":%s,\"cpuPct\":%.1f,\"footprintMB\":%.1f,\"rssMB\":%.1f,\"diskReadKBps\":%.1f,\"diskWriteKBps\":%.1f,\"wakeupsPerSec\":%.1f,\"threads\":%d,\"pageins\":%llu},",
             target->is_user_app ? "true" : "false", target->cpu_pct, target->footprint_mb, target->rss_mb,
             target->disk_read_kbps, target->disk_write_kbps, target->wakeups_per_sec, target->threads,
             (unsigned long long)target->pageins);
    } else {
      fputs("\"target\":null,", stdout);
    }

    // Top 30 processes
    fputs("\"processes\":[", stdout);
    int maxp = scount < 30 ? scount : 30;
    for (int i = 0; i < maxp; i++) {
      if (i > 0) putchar(',');
      printf("{\"pid\":%d,\"name\":", (int)samples[i].pid);
      json_escape_print(samples[i].name);
      printf(",\"isUserApp\":%s,\"cpuPct\":%.1f,\"footprintMB\":%.1f,\"threads\":%d}",
             samples[i].is_user_app ? "true" : "false", samples[i].cpu_pct, samples[i].footprint_mb, samples[i].threads);
    }
    fputs("],\"threads\":[", stdout);
    int maxt = tcount < 24 ? tcount : 24;
    for (int i = 0; i < maxt; i++) {
      if (i > 0) putchar(',');
      printf("{\"tid\":%llu,\"name\":", (unsigned long long)tsamples[i].tid);
      json_escape_print(tsamples[i].name);
      printf(",\"state\":\"%s\",\"cpuPct\":%.1f}", tsamples[i].state, tsamples[i].cpu_pct);
    }
    fputs("]}\n", stdout);
    fflush(stdout);

    // Sleep in small slices so stdin commands & SIGTERM respond fast
    int remaining = interval_ms;
    while (remaining > 0 && !g_stop) {
      int step = remaining > 100 ? 100 : remaining;
      usleep((useconds_t)step * 1000);
      remaining -= step;
      poll_stdin_commands(&requested_pid);
    }
  }

  return 0;
}
