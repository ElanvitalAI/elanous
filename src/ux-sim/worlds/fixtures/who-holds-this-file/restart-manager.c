/* Simulated Windows Restart Manager; no shutdown entry point exists. */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
struct unique_process { int pid; uint32_t low, high; };
struct process_info { struct unique_process process; uint16_t name[256]; uint16_t service[64]; int type; uint32_t status, session; int restartable; };
int RmStartSession(uint32_t *session, int flags, void *key) { *session = 1; return 0; }
int RmRegisterResources(uint32_t session, uint32_t n, void *files, uint32_t apps, void *processes, uint32_t services, void *names) { return 0; }
int RmGetList(uint32_t session, uint32_t *needed, uint32_t *count, struct process_info *info, uint32_t *reasons) {
  if (getenv("SIM_NO_HOLDER")) { *needed = 0; *count = 0; return 0; }
  *needed = 1;
  if (!info) return 234;
  *count = 1; memset(info, 0, sizeof *info);
  const char *name = "Excel";
  for (unsigned i = 0; name[i]; ++i) info->name[i] = name[i];
  info->type = 1;
  /* Windows FILETIME for 2024-01-01 09:12 UTC, the scene's fake clock. */
  uint64_t time = 133485739200000000ULL;
  info->process.low = (uint32_t)time; info->process.high = (uint32_t)(time >> 32);
  return 0;
}
int RmEndSession(uint32_t session) { return 0; }
